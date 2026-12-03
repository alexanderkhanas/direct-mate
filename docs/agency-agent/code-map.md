# The agency agent: map of the code it touches

What the shop agent's code looks like where the agency agent plugs in. Read on 3 December 2026 at commit `3a21814`; line numbers drift, names don't. Paths are under `apps/api/src/` unless they start with `apps/admin`. The design is in [design.md](design.md).

**Today nothing is chosen per store.** The prompt, the tool set, the guards and what is loaded at the start of a turn are all the shop's. The one per-store branch in tool assembly is `get_size_help`, left out when sizing is `consult`.

## Agent core (`modules/agent/`)

**`agent.service.ts`, `runTurn(input: AgentTurnInput): Promise<AgentTurnResult>`** (line ~94; never throws, an error becomes handoff `agent_error`):
1. `storeSettings.load(tenantId)`, `models.resolve(...)` (113-115).
2. Loaded every turn, unconditionally (122-126): `catalogIndex.get`, `drafts.getCurrentDraft(scope, settings.checkoutFields)`, `loadPhotos(history)`.
3. `new ToolLoopAgent({ model, instructions: buildSystemPrompt(settings, catalogFor(index, …)), tools: buildAgentTools(this.toolDeps, scope, settings), stopWhen: [isStepCount(maxSteps), repliedAfterHandoff], allowSystemInMessages: true, providerOptions, temperature? })` (128-136). `toolDeps = { catalog, search, sizeCharts, drafts }` is fixed in the constructor (91).
4. `buildTurnContext({ now, timezone, draft, notes })` is appended as a final `system` message (138-147).
5. `check(text)` (157-176): `collectTurnFacts(steps, [draftFacts])`, `placingNow` (a `place_order` effect staged), `draftUpdated` (an `update_order_draft` result with `ok: true`), `checkGrounding(text, facts, { customerText, knowledgeDoc, catalogTitles: index.titles, orderPlaced, draftUpdated })`, moderation only when grounding is clean, `checkStyle(text, { disallowedPhrases })`.
6. `generate()` with the photo-rejection retry (178-191); attempt 1, then one regeneration with `correctionMessage(attempts[0])` (193-203).
7. `evaluate` (212-240): a handoff keeps the text only if grounded; **empty text becomes handoff `empty_reply` or `step_limit`** (the model cannot choose silence); clean → send; second attempt with grounding problems → handoff `ungrounded_reply`; style problems alone are sent.
- `repliedAfterHandoff` (39-46): after a `handoff` tool call the model gets one more step to write the reply.
- `correctionMessage` (391-436) names shop tools and says "about the shop only".

**Types (`agent.types.ts`):** `AgentTurnInput { tenantId, conversationId, customerId, history, notes?, modelOverride?, catalogPrompt?, now? }`; `AgentTurnResult { reply, effects, handoff, attempts, steps, model, usage, images?, durationMs, error? }`; `StagedEffect` (40-46): `show_products`, `send_size_chart`, `place_order`, `send_payment_details`, `content_pick`; `HandoffReason` (48-59): model-chosen `customer_asked_for_human | lost_context | payment_check | complaint_or_return | order_change`, agent-set `ungrounded_reply | step_limit | empty_reply | agent_error`; `GroundingViolation.kind` (74): `price|size|color|order|draft|promise|leak|unsafe`.

**Prompt (`prompt/system-prompt.ts`):** `buildSystemPrompt(settings, catalog)`. Sections in order: static `RULES` (75-127, "You are the manager of the Instagram shop «{shop}»…", How you work, Handing off, Safety, Photos, Voice messages, Stories/posts/reels) → `styleSection` (168-182) → shop voice → manager examples → store notes → `sizesSection` (130-166) → checkout fields → working hours → catalog. `PROMPT_CANARY` (9) is also read by the grounding guard. `prompt/turn-context.ts` always prints the order draft line.

**Tools (`tools/`):** `buildAgentTools(deps, scope, settings)` in `index.ts` (59-74) is one object literal: `search_products`, `browse_category`, `get_product`, `get_size_help` (conditional), `send_size_chart`, `show_products`, `get_order_draft`, `update_order_draft`, `place_order`, `send_payment_details`, `handoff`. The four order tools run through `inOrder(…, serialQueue())`. A tool returns `{ ok, staged?: StagedEffect, … }`. `turn-facts.ts`: `collectEffects(steps)` (84-104) rebuilds staged effects and the handoff from tool results; `collectTurnFacts` (73-78) collects allowed facts **by output key name** (`PRICE_KEYS`, `SIZE_KEYS`, `COLOR_KEYS`, `TITLE_KEYS`, 29-32). `handoff.tool.ts`: `MODEL_HANDOFF_REASONS` (8-14), `AFTER_HANDOFF_NOTE` (17-19).

**Settings (`store-settings.service.ts`):** `AgentStoreSettings` (13-35) has no profile field. `flow_config` is read through `flowSchema` (77-81: `sizeChart`, `sizing`, `conversationIdleHours`); zod strips unknown keys and a malformed value falls back to the default. `load()` (128-169) runs four queries in parallel.

**Guards (`guards/`):** `checkGrounding(reply, facts, allow)` (`grounding.guard.ts:111-123`): order and draft claims (39-43, 129-132), UAH prices only (44, 134-144), sizes incl. a bare capital S/M/L (148-152), colours (154-166), promise families and percentages (46-53, 203-231), canary leak (169). Numbers in the store notes and the customer's words count as allowed prices. `checkStyle(text, { disallowedPhrases })` (`style.guard.ts:11`): `MAX_REPLY_CHARS = 900` is a constant (4); `RUSSISMS` and `BANNED_PHRASES` («дякуємо за звернення», «чим можу допомогти») are in `style-guide.uk.ts:26-44`. Moderation: `ReplyModeration.flaggedCategories`, fails open.

**Other shop assumptions:** `turn-products.ts` `productsInReply` (returns `[]` without product tools); `agent.module.ts` imports Orders, SizeCharts, Availability.

## Turn pipeline (`modules/conversations/turn-runner.service.ts`)

**`run(input: TurnRunInput)`** (152-287). `TurnRunInput`: `tenantId, conversationId, mode ('live'|'demo'|'dry_run'), source, mediaReference?, modelOverride?, catalogPrompt?, ignorePause?, supersede?, notes?`. In order:
1. Lease (157) → `busy`.
2. `loadConversation` (only `id, tenant_id, customer_id, status`) and `storeSettings.load` (167-168).
3. Gates, each `skipped(reason)` with **no trace**: `paused` (171), `no_permission` live/dry_run (174-175), `human_in_control` (176, not in dry_run), `subscription_inactive` (183, 185).
4. Rate limit (188-199): **not silent**, an announced handoff `rate_limited`.
5. Media prep, `history.buildTurn` (204-213); gate `nothing_to_answer` (214-215): the history is available from here.
6. `media.resolve(...)` (233): only its notes are used.
7. `agent.runTurn` (245-253).
8. Supersede (255-258): the only skip that writes a trace.
9. `finish()`; any exception → `finish()` with handoff `runner_error` (274-283).

**`finish()`** (290-414): effects per mode. `content_pick` (live). `place_order` (327-345): DB in live and demo; live also `announceOrder` (534-598: n8n sync, `telegram.notifyNewOrder`); failure → handoff `order_failed`. `send_payment_details` (347-355). `show_products`/`send_size_chart` → images. Messages composed in every mode: welcome line (if first reply), reply, payment details, handoff line. Saved unless `dry_run` (371-390; `rawPayload = { kind, imageUrls?, products? }`). Handoff in live → `escalate()` (509-531: status `human_in_control`, `telegram.notifyHandoff`). Trace via `writeTrace` (600-629), `decision`: `reply | handoff | create_draft_order | error`; `guardResults = { attempts, effects }`.

**`TurnRunResult`** (73-82): `status: 'replied'|'handed_off'|'skipped'|'busy'|'superseded'`, `skipReason?`, `messages`, `handoff`, `committed { orderId, paymentDetailsSent }`, `agent`, `traceId`.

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
`notifyHandoff(params)` (323-344), `notifyNewOrder` (346-379, shop format), `sendToTenant` (303), `askTenant({ text, imagePath?, buttons })` (250-274) with `onCallback(prefix, handler)` (215) and `handleCallback` (220-243); the only registered prefix is `cl` (`content-questions.service.ts:41`, which checks the chat belongs to the tenant). Chat ids come from `store_configs.handoff_config.telegramChatIds`. The service has no mode check: the runner calls it only in `live`.

## Config, seeds, simulator
- **`store_configs`** (`modules/engine/entities/store-config.entity.ts`): jsonb `brand_config`, `flow_config`, `checkout_config`, `handoff_config` (and three unused), `knowledge_doc`, `operating_mode`. Admin writes through `PATCH /engine/config` (`store-config.controller.ts:38-109`), merging each jsonb one level deep. `tenants.business_type` is free text with a few legacy readers; there is no vertical or profile field.
- **Order draft, the pattern for a brief** (`modules/orders/order-draft.service.ts`): one open `checkout_sessions` row per conversation (partial unique index), `lockOrCreateOpenSession` (311-337), `update` (162-205), `getCurrentDraft` (143-159), `placeOrder` (211-291, idempotent). Items must be real variants and customer keys are fixed, so it can't hold a brief. State tools write in every mode, dry-run included.
- **Simulator:** packs in `scripts/scenarios/<tenant>/`, registered in `scenarios/index.ts`; types in `scenarios/types.ts`; `modules/testing/scenario-runner.service.ts` runs every turn in `demo` mode (99-193), `cleanup` (196-223), `outcome` (278-304); `scenario-assertions.ts`: `TurnOutcome` (18-33), `evaluateExpect` (157-267), `implicitChecks` (274-296: `implicit.answered` fails a `skipped` turn; failure handoffs fail). `flowConfigOverride` is the only per-scenario config override.
- **Seeds:** `scripts/seed/builders/tenant-builder.ts` (`createTenant`, `createTenantSettings`, `createStoreConfig`, `seedCatalog`, …), a vertical builder such as `cosmetics-builder.ts`, entry `seed-demo-*.ts`, npm `seed:demo:<vertical>`. A tenant with zero products crashes nothing; `DemoService` loads `is_demo` tenants at boot.
- **Go-live readiness** (`modules/onboarding/onboarding-readiness.service.ts:27-31`) requires an in-stock product; `StoreConfigService.applyMode` (`store-config.service.ts:40-59`) enforces it except for a superadmin.
- **Learning mode:** `dry_run` turns write traces with the drafted reply; the manager-versus-draft pairing (`modules/screenshot-training/learning-observer.service.ts`) is in memory with a 10-minute window.
- **Personal-data scrub** (`modules/privacy/personal-data-scrubber.ts`): clears message text, trace contents, checkout details and customer name, username, phone and `metadata`. Anything new that stores a contact's details must be added to it.
- **Admin:** settings sections in `apps/admin/src/components/settings/StoreSettingsSections.tsx`, `pages/SettingsPage.tsx:136-146`, navigation in `components/Layout.tsx:17-28`, Orders, Dashboard funnel (`modules/analytics/analytics.service.ts:94-128` counts shop tool names).
