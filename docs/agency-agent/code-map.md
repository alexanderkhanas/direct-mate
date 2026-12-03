# The agency agent: map of the code it touches

What the shop agent's code looks like where the agency agent plugs in. Read on 3 December 2026 at commit `3a21814`; the agent core and turn pipeline updated after stage 1 (the profile seam) and stage 2a (the agency core) the same day; line numbers drift, names don't. Paths are under `apps/api/src/` unless they start with `apps/admin`. The design is in [design.md](design.md).

**The agent is chosen per store: the shop's or, since stage 2a, the agency's.** `store_configs.agent_profile` (CHECK: `'shop'`, `'agency'`) picks a profile from `AgentProfileRegistry`; the shop profile supplies the shop's prompt, tool set, guards and what is loaded at the start of a turn, the agency profile its own. The one per-store branch inside the shop's tool assembly is `get_size_help`, left out when sizing is `consult`. **The agency agent can't send live yet** (the runner's live gate, below).

## Agent core (`modules/agent/`)

**`agent.service.ts`, `runTurn(input: AgentTurnInput): Promise<AgentTurnResult>`** (line ~92; never throws, an error becomes handoff `agent_error`):
1. `storeSettings.load(tenantId)`, then `profiles.get(settings.profile)`: no profile → throw → `agent_error`, never another profile (~112); `models.resolve(...)`.
2. `Promise.all([profile.prepare(input, settings, scope), loadPhotos(history)])`; a `{ silentBeforeModel }` result (the agency's invalid config) returns a silent result with no model call (~128).
3. `new ToolLoopAgent({ model, instructions: plan.instructions, tools: plan.tools, stopWhen: [isStepCount(maxSteps), repliedAfterHandoff, ...plan.stopWhen], allowSystemInMessages: true, providerOptions, temperature? })` (~137).
4. `toModelMessages(history, photos, plan.managerMarker)`, then `plan.turnContext` as a final `system` message (~145).
5. `check(text)` (~151): `plan.check(text, steps)`, then moderation only when grounding is clean, its finding added to grounding as `unsafe`.
6. `generate()` with the photo-rejection retry; attempt 1, then one regeneration with `plan.correction(attempts[0])` (~176).
7. `evaluate` (~195): first `plan.silence(steps)` with no handoff → a silent outcome (reply null, no effects; `AgentTurnResult.silence` set only then). Otherwise a handoff keeps the text only if grounded; empty text becomes handoff `empty_reply` or `step_limit`; clean → send; second attempt with grounding problems → handoff `ungrounded_reply`; style problems alone are sent.
- `repliedAfterHandoff` (~34): after a `handoff` tool call the model gets one more step to write the reply.
- `trailingCustomerText` / `trailingCustomerWords` live in `customer-text.ts`, re-exported from `agent.service.ts` for the turn runner.

**Profiles (`profiles/`):** `agent-profile.ts` (`AgentProfileId`, `AgentProfile`, `TurnPlan`, `GuardFindings`); `profile-registry.ts` (`AgentProfileRegistry`, no default); `shop.profile.ts`, `ShopProfile.prepare` (41-81): `catalogIndex.get` and `drafts.getCurrentDraft(scope, settings.checkoutFields)` in parallel, `trailingCustomerWords`, `draftForModel(draft)` as facts, then the plan: `buildSystemPrompt(settings, catalogFor(index, input.catalogPrompt))`, `buildAgentTools(toolDeps, scope, settings)` (`toolDeps = { catalog, search, sizeCharts, drafts }`, fixed in its constructor), `buildTurnContext({ now, timezone, draft, notes })`, and `check` = `collectTurnFacts(steps, [draftFacts])`, `placingNow` (a `place_order` effect staged), `draftUpdated` (an `update_order_draft` result with `ok: true`), `checkGrounding(text, facts, { customerText, knowledgeDoc, catalogTitles: index.titles, orderPlaced, draftUpdated })` and `checkStyle(text, { disallowedPhrases })`; `correction` = `correctionMessage` (`prompt/correction-message.ts`), which names shop tools and says "about the shop only". `catalogFor` (84-87) reads `input.catalogPrompt`, else `AGENT_CATALOG_PROMPT`.
- **Pins:** `shop-agent.pins.spec.ts` (with `__fixtures__/shop-turn.ts`) pins what the model receives for the shop profile; a change that moves its hashes changes the shop agent.
- **Runner flags:** `profileRunner(id)` in `agent-profile.ts`, a static map read by the turn runner and `applyMode`: shop `{ live, mediaMatching }`, agency `{ live: false, mediaMatching: false, leads: true, firstReplyNote }`.

**Agency profile (`profiles/agency/`, stage 2a):**
- `agency-config.ts`: `parseAgencyConfig` (strict zod), `findService`, `formatPrice`, `configTexts`, `configAmounts`, `campaignCodesIn`.
- `agency.profile.ts`: `AgencyProfile.prepare` (~32). An invalid config gives `silentBeforeModel: config_invalid`. Otherwise it loads the conversation's brief and the customer's earlier submitted one, then builds the plan: `buildAgencyPrompt`, `buildAgencyTools`, `buildAgencyTurnContext`; `check` = `checkAgencyGrounding` plus `checkStyle` with the config's `maxChars`/`allowRules`; `agencyCorrectionMessage`; `silence` = `silenceFrom`; `stopWhen` = `hasToolCall('stay_silent')`; `AGENCY_MANAGER_MARKER`.
- `agency-prompt.ts`: the static rules, then the per-store sections; `style.questionsPerMessage` is rendered by `questionsWord`.
- `agency.tools.ts`: `update_brief`, `send_service_details`, `submit_lead` (the three run in order), `stay_silent`, `handoff`.
- `agency-brief.ts`: `missingFor`, `briefForModel`, `describeBrief`, `nickInWords`/`phoneInWords`, `leadCardParams`.
- `agency.guard.ts`: prices, contact details, claims, promises, canary.
- **Leads (`modules/leads/`):** `LeadBrief` entity; `LeadBriefService`: `current`, `earlierSubmitted`, `update` (lock-or-create like the order draft), `submit`, `claimNotify`, `recordDetailsSent`, `claimFollowUp`, `byId`.

**Types (`agent.types.ts`):** `AgentTurnInput { tenantId, conversationId, customerId, history, notes?, modelOverride?, catalogPrompt?, now? }`; `AgentTurnResult { reply, effects, handoff, attempts, steps, model, usage, images?, silence?, durationMs, error? }`; `StagedEffect`: `show_products`, `send_size_chart`, `place_order`, `send_payment_details`, `content_pick`, and the agency's `send_text` (`service_details`) and `submit_lead`; `HandoffReason`: model-chosen `customer_asked_for_human | lost_context | payment_check | complaint_or_return | order_change | needs_person` (the last the agency's), agent-set `ungrounded_reply | step_limit | empty_reply | agent_error`; `GroundingViolation.kind`: `price|size|color|order|draft|promise|leak|unsafe`, plus the agency's `link|call|lead`; `AgentSilence { reason, detail? }`.

**Prompt (`prompt/system-prompt.ts`):** `buildSystemPrompt(settings, catalog)`. Sections in order: static `RULES` (75-127, "You are the manager of the Instagram shop «{shop}»…", How you work, Handing off, Safety, Photos, Voice messages, Stories/posts/reels) → `styleSection` (168-182) → shop voice → manager examples → store notes → `sizesSection` (130-166) → checkout fields → working hours → catalog. `PROMPT_CANARY` (9) is also read by the grounding guard. `prompt/turn-context.ts` always prints the order draft line.

**Tools (`tools/`):** `buildAgentTools(deps, scope, settings)` in `index.ts` (59-74) is one object literal: `search_products`, `browse_category`, `get_product`, `get_size_help` (conditional), `send_size_chart`, `show_products`, `get_order_draft`, `update_order_draft`, `place_order`, `send_payment_details`, `handoff`. The four order tools run through `inOrder(…, serialQueue())`. A tool returns `{ ok, staged?: StagedEffect, … }`. `turn-facts.ts`: `collectEffects(steps)` (84-104) rebuilds staged effects and the handoff from tool results; `collectTurnFacts` (73-78) collects allowed facts **by output key name** (`PRICE_KEYS`, `SIZE_KEYS`, `COLOR_KEYS`, `TITLE_KEYS`, 29-32). `handoff.tool.ts`: `MODEL_HANDOFF_REASONS` (8-14), `AFTER_HANDOFF_NOTE` (17-19).

**Settings (`store-settings.service.ts`):** `AgentStoreSettings` (13-41) starts with `profile` (19): `store_configs.agent_profile` as stored, never coerced, `'shop'` for a store with no config row. `flow_config` is read through `flowSchema` (83-87: `sizeChart`, `sizing`, `conversationIdleHours`); zod strips unknown keys and a malformed value falls back to the default. `load()` (134-176) runs four queries in parallel.

**Guards (`guards/`):** `checkGrounding(reply, facts, allow)` (`grounding.guard.ts:111-123`): order and draft claims (39-43, 129-132), UAH prices only (44, 134-144), sizes incl. a bare capital S/M/L (148-152), colours (154-166), promise families and percentages (46-53, 203-231), canary leak (169). Numbers in the store notes and the customer's words count as allowed prices. `checkStyle(text, { disallowedPhrases })` (`style.guard.ts:11`): `MAX_REPLY_CHARS = 900` is a constant (4); `RUSSISMS` and `BANNED_PHRASES` («дякуємо за звернення», «чим можу допомогти») are in `style-guide.uk.ts:26-44`. Moderation: `ReplyModeration.flaggedCategories`, fails open.

**Other shop assumptions:** `turn-products.ts` `productsInReply` (returns `[]` without product tools); `agent.module.ts` imports Orders, SizeCharts, Availability.

## Turn pipeline (`modules/conversations/turn-runner.service.ts`)

**`run(input: TurnRunInput)`** (~176). `TurnRunInput`: `tenantId, conversationId, mode ('live'|'demo'|'dry_run'), source, mediaReference?, modelOverride?, catalogPrompt?, ignorePause?, supersede?, notes?`. In order:
1. Lease (157) → `busy`.
2. `loadConversation` (only `id, tenant_id, customer_id, status`) and `storeSettings.load`; `runner = profileRunner(settings.profile)` (~194).
3. Gates, each `skipped(reason)` with **no trace**: the live gate first (live mode with `!runner?.live` → `profile_not_live`, or `profile_unavailable` for an unknown profile), then `paused`, `no_permission` live/dry_run, `human_in_control` (not in dry_run), `subscription_inactive`.
4. Rate limit (188-199): **not silent**, an announced handoff `rate_limited`.
5. Media prep, `history.buildTurn` (204-213); gate `nothing_to_answer` (214-215): the history is available from here.
6. `media.resolve(...)`: only its notes are used; skipped when `runner.mediaMatching === false` (the agency). The first-reply note is `runner.firstReplyNote` when the profile has one.
7. `agent.runTurn`.
8. Supersede: the only skip that writes a trace.
8b. `agentResult.silence` (~291) → trace `decision: 'silent'`, `silent_reason`; returns `status: 'silent'` with no messages, effects, welcome line or escalate.
9. `finish()`; any exception → `finish()` with handoff `runner_error` (274-283).

**`finish()`** (290-414): effects per mode. `content_pick` (live). `place_order` (327-345): DB in live and demo; live also `announceOrder` (534-598: n8n sync, `telegram.notifyNewOrder`); failure → handoff `order_failed`. `send_payment_details` (347-355). `show_products`/`send_size_chart` → images. Messages composed in every mode: welcome line (if first reply), reply, payment details, handoff line. Saved unless `dry_run` (371-390; `rawPayload = { kind, imageUrls?, products? }`). Handoff in live → `escalate()` (status `human_in_control`, `telegram.notifyHandoff`). Trace via `writeTrace`, `decision`: `reply | handoff | create_draft_order | error | silent` (with `silent_reason`); `guardResults = { attempts, effects, silence? }`.
- **Agency effects (2a):**
  - `submit_lead` (~403): live and demo run `leads.submit` (idempotent). Live claims `notified_at` and sends `telegram.notifyLead`; elsewhere it returns `committed.leadCard`. An error becomes handoff `lead_failed`.
  - `send_text`: a `service_details` message after the reply, recorded in `details_sent` except in dry runs.
  - Live with `runner.leads` (~473): `leadFollowUp` → `claimFollowUp` → «Лід написав знову».

**`TurnRunResult`**: `status: 'replied'|'handed_off'|'skipped'|'busy'|'superseded'|'silent'`, `skipReason?` (adds `profile_not_live`, `profile_unavailable`), `silentReason?`, `messages` (kinds add `service_details`), `handoff`, `committed { orderId, paymentDetailsSent, leadBriefId?, leadCard? }`, `agent`, `traceId`.

**`history.builder.ts` `buildTurn()`** (110-151) returns `{ history, newAttachments, focusMediaId, focus }`: the last 30 messages, gap notes, the previous conversation's last 6 messages (including a manager's), recent orders and unfinished-order notes (shop), attachment labels, `said` (typed text plus voice transcript). Manager messages are entries with role `manager`; nothing else flags a manager's earlier involvement.

**`media-context.resolver.ts`** is product matching throughout (photo → catalog, content → `content_products`).

## Instagram intake (`modules/channels/instagram/instagram.service.ts`)
- `ingest` (256-335): reactions and likes dropped (`IGNORED_ATTACHMENTS`, 93); no text and no attachments → nothing saved (284). **Saved and answered today:** a story reply without text, a story mention, a sticker (arrives as an image), emoji-only text.
- Reply timer (330-334): `reply_due_at = now + config 'instagram.debounceMs'` (global env `INSTAGRAM_DEBOUNCE_MS`, 5 s). Poller `answerDue` (456-476), `answer` (478-517): learning stores run `dry_run`, others `live`; then `deliver` (524-560).
- Echoes (601-632): ours if the id is in `instagram_sent_mids`, the `app_id` is ours, the text equals part of a recent bot message, or image-only after an album. Otherwise `handleManagerReply` (644-673): saved as role `manager`, `takeover` → `human_in_control`, `setAutoResumeDeadline` with a **hard-coded 30 minutes** (690). `autoResumeExpired` (675-688) releases.
- `conversations.service.ts`: `findOrCreateConversation` (56-117) closes a conversation idle longer than `flow_config.conversationIdleHours` (24) and opens a new one, which also ends human control. `takeover` (253), `release` (265), `escalate` (285).
- **No per-contact "never answer" flag exists.** `customers.metadata` is unused and the personal-data scrub nulls it.
- `modules/onboarding/history/graph-history.client.ts` pages a store's conversations and reads a conversation's messages; it has no lookup of one contact's thread.

## Telegram (`modules/notifications/telegram.service.ts`)
`notifyHandoff(params)`, `notifyNewOrder` (shop format), `notifyLead`/`leadCardMessage` (~371, the agency's card, plain text, no buttons yet) and `notifyLeadWroteAgain`/`leadWroteAgainMessage`, `sendToTenant` (303), `askTenant({ text, imagePath?, buttons })` (250-274) with `onCallback(prefix, handler)` (215) and `handleCallback` (220-243); the only registered prefix is `cl` (`content-questions.service.ts:41`, which checks the chat belongs to the tenant). Chat ids come from `store_configs.handoff_config.telegramChatIds`. The service has no mode check: the runner calls it only in `live`.

## Config, seeds, simulator
- **`store_configs`** (`modules/engine/entities/store-config.entity.ts`): jsonb `brand_config`, `flow_config`, `checkout_config`, `handoff_config` (and three unused), `knowledge_doc`, `operating_mode`. Admin writes through `PATCH /engine/config` (`store-config.controller.ts:38-109`), merging each jsonb one level deep. `tenants.business_type` is free text with a few legacy readers; there is no vertical or profile field.
- **Order draft, the pattern for a brief** (`modules/orders/order-draft.service.ts`): one open `checkout_sessions` row per conversation (partial unique index), `lockOrCreateOpenSession` (311-337), `update` (162-205), `getCurrentDraft` (143-159), `placeOrder` (211-291, idempotent). Items must be real variants and customer keys are fixed, so it can't hold a brief. State tools write in every mode, dry-run included.
- **Simulator:** packs in `scripts/scenarios/<tenant>/`, registered in `scenarios/index.ts`; types in `scenarios/types.ts`; `modules/testing/scenario-runner.service.ts` runs every turn in `demo` mode (99-193), `cleanup` (196-223), `outcome` (278-304); `scenario-assertions.ts`: `TurnOutcome` (18-33), `evaluateExpect` (157-267), `implicitChecks` (274-296: `implicit.answered` fails a `skipped` turn; failure handoffs fail). `flowConfigOverride` is the only per-scenario config override.
- **Seeds:** `scripts/seed/builders/tenant-builder.ts` (`createTenant`, `createTenantSettings`, `createStoreConfig`, `seedCatalog`, …), a vertical builder such as `cosmetics-builder.ts`, entry `seed-demo-*.ts`, npm `seed:demo:<vertical>`. A tenant with zero products crashes nothing; `DemoService` loads `is_demo` tenants at boot.
- **Go-live readiness** (`modules/onboarding/onboarding-readiness.service.ts:27-31`) requires an in-stock product; `StoreConfigService.applyMode` enforces it except for a superadmin, and first refuses `active` for a profile that can't answer live (`profile_not_live`, the agency until 3a), even for a superadmin.
- **Learning mode:** `dry_run` turns write traces with the drafted reply; the manager-versus-draft pairing (`modules/screenshot-training/learning-observer.service.ts`) is in memory with a 10-minute window.
- **Personal-data scrub** (`modules/privacy/personal-data-scrubber.ts`): clears message text, trace contents, checkout details, lead briefs' contact, answers, summary and call time (`CLEAR_BRIEFS`), and the customer's name, username, phone and `metadata`. A brief's nick, phone and name join the known values replaced in messages; `silent_reason` stays. Anything new that stores a contact's details must be added to it.
- **Agency test bed (2a):** `npm run seed:demo:agency` (`scripts/seed/builders/agency-builder.ts`, content in `seed/knowledge/demo-agency.ts`, invented); packs `scripts/scenarios/demo-agency/agent.ts` and `attacks.ts`; assertions `silent`, `silentReason`, `lead`; `implicit.answered` accepts silence only when the turn expects it; the scenario runner's cleanup deletes `lead_briefs`.
- **Admin:** settings sections in `apps/admin/src/components/settings/StoreSettingsSections.tsx`, `pages/SettingsPage.tsx:136-146`, navigation in `components/Layout.tsx:17-28`, Orders, Dashboard funnel (`modules/analytics/analytics.service.ts:94-128` counts shop tool names).
