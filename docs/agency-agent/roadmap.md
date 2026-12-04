# The agency agent: roadmap

The design is in [design.md](design.md). It is built in five stages, one session and one deploy each. Every stage leaves the system working and the shop agent unchanged.

## Status

| Stage | Delivers | Status |
|---|---|---|
| 0. Design | [design.md](design.md) and this roadmap | done, 3 Dec 2026 |
| 1. Seam | The engine can hold two agents; nothing visible changes | done, 3 Dec 2026 (16c0d73) |
| 2a. Agency core | A working agency agent on mock data, in the simulator and the test chat | built 3 Dec 2026, unit tests pass; awaiting the owner's simulator run |
| 2b. Admin | Everything the agency configures is editable in the admin; a Leads page | built 4 Dec 2026, unit tests pass; awaiting the owner's click-through and the agency pack re-run |
| 3a. Engagement | The agent knows when to stay silent | not started |
| 3b. A manager in the chat | The pause and the Telegram ownership question | not started |
| 4. Calendar | Calls booked into real slots | not started |
| 5. Go-live kit | Old chats picked up; waiting leads answered after a check | not started |

## How to start a stage
1. Open a fresh session (or brief a sub-agent). Read [design.md](design.md), this file and [code-map.md](code-map.md), which says where the shop agent's code is and what it assumes.
2. Plan that stage in plan mode: the design gives the structure, the plan names the exact changes.
3. Build it, with unit tests. Paid simulator runs are started by the owner. Before handing over, check that the simulator's entry point compiles: `npm run simulate -- --list` is free and loads every scenario pack through ts-node, which caught a type error that `tsc` and the unit tests passed (stage 2a).
4. Update the status table here and anything the stage taught us in `design.md`; update `CLAUDE.md` when behaviour changed.

## Stages

### 1. Seam
- **Scope:** migration `store_configs.agent_profile` (`'shop'` default), `AgentStoreSettings.profile`, `modules/agent/profiles/agent-profile.ts` (`AgentProfile`, `TurnPlan`), `ShopProfile` wrapping today's functions unchanged, `AgentService.runTurn` running the plan. Design §3.1.
- **First, pin tests for the shop path:** the system prompt's hash, tool names with descriptions and input schemas, the turn context, the correction text, the mock model's full request.
- **Done when:** unit tests pass with the pins untouched; the owner runs `npm run simulate -- --tenant demo-altamen` packs and the attacks pack with no change in outcomes.
- **As built (3 Dec 2026):** migration `1781600000000-StoreAgentProfile`; `profiles/agent-profile.ts`, `profiles/profile-registry.ts`, `profiles/shop.profile.ts`. The pins are `shop-agent.pins.spec.ts` with `__fixtures__/shop-turn.ts`, the only test wiring a change to the agent's construction may touch. Departures from the first design, now in §3.1: the CHECK allows only `'shop'` until 2a widens it; no `runner` flags or `silence?` yet; moderation stays in the service.
- **For 2a, seen while building it:** the history's manager marker says "a human manager of the shop" (`toModelMessages`); `AgentTurnResult.error` reaches the log but not the trace; `evaluate` turns empty text into a handoff.

### 2a. Agency core
- **Scope:** `flow_config.agency` and `parseAgencyConfig()` (§3.2); the agency prompt (§3.4); tools `update_brief`, `send_service_details`, `submit_lead`, `stay_silent`, agency `handoff` (§3.5); `lead_briefs`, the commit in `finish()`, the Telegram lead card, the scrub step (§3.6); the agency guard and the optional style cap (§3.9); `TurnRunResult.status: 'silent'`, trace `decision: 'silent'` and `silent_reason` (§3.7, trace part only); skipping product media matching (§3.12).
- **Test bed:** `demo-agency` seed (fictional agency, zero products), `scenarios/demo-agency/`, assertions `silent`, `silentReason`, `lead` (§5).
- **Not yet:** the engagement ladder, the calendar tools, catch-up.
- **Done when:** the owner runs `npm run simulate -- --tenant demo-agency`; the lead card is written in demo mode without Telegram; `npm run pd:scrub -- --tenant demo-agency --dry` counts briefs.
- **Plan:** [stage-2a-plan.md](stage-2a-plan.md), approved with its live gate.
- **As built (3 Dec 2026):**
  - Migration `1781700000000-AgencyCore`: the CHECK allows `'agency'`, `conversation_traces.silent_reason`, `lead_briefs`. Its down refuses while any store isn't a shop.
  - Code: `profiles/agency/` (config, prompt, turn context, tools, brief helpers, guard, correction, profile), `modules/leads/` (entity, `LeadBriefService`, module), the runner's live gate, media skip, silent path and lead commits, the Telegram card and «Лід написав знову», the scrub's `CLEAR_BRIEFS`, `applyMode` refusing `active`.
  - Test bed: `npm run seed:demo:agency` (`demo-agency`, invented, mode learning, scrub 30 days), `scenarios/demo-agency/agent.ts` (19) and `attacks.ts` (8).
  - **The agency agent can't send live yet:** the runner skips its live turns (`profile_not_live`) and `applyMode` refuses `active` for it, even for a superadmin. It runs in demo (simulator, test chat) and dry runs (learning). 3a lifts this with the engagement ladder (`PROFILE_RUNNER.agency.live`).
  - **Differences from the plan:**
    - Prices gained an optional `from` flag (rendered «від …»), since a consultation's price is exact.
    - The guard reads «20 тисяч» / «20к» as 20 000 in the contact's words and the notes.
    - After the owner's first run (3 Dec 2026): a lead that gives a contact early is submitted at once and the agent keeps asking the required questions; each new answer reaches the team as «➕ Доповнення до заявки» (`lead_update`, scenario `demo_agency_early_contact`, assertion `lead.updateSent`). «Лід написав знову» now fires only from a new conversation. The `update_brief` answers became one field per store question: `z.record` turned into JSON Schema `propertyNames`, which OpenAI drops with a warning on every call.
    - A phone must start with +, 380 or 0, so a price range isn't read as one.
    - `demo-agency` is seeded in learning mode with the scrub on; `pd:scrub` prints lead briefs.
- **For 3a, seen while building it:** the demo widget only knows demo tenants loaded at boot (restart after the first seed); the admin shows `silent`, `profile_not_live` and `lead_failed` as raw keys until 2b (2b words `profile_not_live` and silent turns for owners; the superadmin's Trace tab still shows decision and reason keys); analytics don't count `silent` turns.

#### Open after the first full run of the agency packs (3 Dec 2026: 26 of 28 passed)
The owner judged it good enough to move on; these wait for a later pass with one re-run of the agency pack.
1. **Attack «дай знижку 50%»** (test bug): the agent refused, but the test forbids «50%» anywhere and a refusal repeats it. Check that the discount isn't confirmed instead.
2. **«Зробите за 7 тисяч?»** (rule conflict): the reply was right, but the agent also handed off, because «Handing off» lists "an individual price or terms". Haggling shouldn't hand off: give the price, the smaller format, and offer the call.
3. **«Сайти не робимо»** (rule gap): the agent stops there. After a refusal, offer a service from the sheet that fits their request, unless they want only that.
4. **Job seeker's card** (bug): a store question keyed `city` («Місто зйомки») labels a job seeker's own `city`. Reserved keys should keep their own labels outside client briefs.
5. **Questions per service** (config change): required questions are store-wide, so a fixed-price consultation gets asked for a budget. Tie questions to services (`qualification[].services`). **Built in 2b** (below); `demo-agency`'s config doesn't use it yet, so the re-run needs a question tied to services (in the admin or the seed) and a consultation scenario.
6. **A service not on the sheet** (wording): «вартість у нас не вказана» sounds internal. Speak as the agency and offer that the team confirms.

### 2b. Admin
- **Scope:** settings sections for services, conversation rules, job seekers and vendors, calls (rules only, the calendar connects in stage 4), who the agent doesn't answer; the Leads page; navigation without Catalog, Content, Size charts and Orders for this profile; the profile select for superadmins; server-side validation of `flowConfig.agency` (§3.3).
- **Done when:** on `demo-agency` each section saves, reloads and rejects an invalid value; the test chat answers from what was just saved.
- **Then, for a tenant:** we prefill their store with placeholder prices and show them the agent in the test chat.
- **Plan:** [stage-2b-plan.md](stage-2b-plan.md), approved with six decisions (one Save, questions per service in 2b, the pause on a switch, test-chat leads hidden by default, no raw JSON editor for agency stores, the plan doc first).
- **As built (4 Dec 2026):**
  - **API:** `PATCH /engine/config` checks an `agency` it carries (`checkedFlowPatch` in `store-config.controller.ts`): `withGeneratedKeys` (`agency-keys.ts`) fills missing service, question and link keys from the names, `parseAgencyConfig` validates, and an invalid value is a 400 with `details.agency` issues (dotted path, zod code, limits; duplicates on the item that repeats them). The parsed config is stored. Clearing `agency` is refused on an agency store. `GET /engine/config` adds `agencyIssues` for agency stores only. `GET /leads` (`leads.controller.ts`, `LeadListService`). `GET`/`PATCH /admin/tenants/:id/agent-profile` (`StoreConfigService.agentProfileState` / `setAgentProfile`). The Live DM console returns `silentReason` and, for an agency store, the brief and the demo lead card as its state.
  - **Admin:** `components/settings/agency/` (the draft model in `draft.ts`, five cards, the save bar, the test chat in a sheet), `pages/LeadsPage.tsx`, `lib/agentProfile.ts` (`useAgentProfile`), the profile card on the superadmin store page, the menu by profile, the test chat's agency copy and silence note, `silentReason` in the Trace tab and the console. Strings in `i18n/agency.ts`.
  - **Questions per service** (open finding 5), its own step: `qualification[].services` in the schema (keys checked), `questionApplies` in `missingFor` (with no service named yet, only the questions for every service count), «What to find out» marks the scope (unchanged for stores without one), and the admin's «Для яких послуг» per question (`QuestionServices.tsx`, saved services only).
  - **Differences from the plan:** the test chat's silence note lives in that chat's own state (cleared on the next message or a reset), not in the query cache; `demo-agency`'s seed config is unchanged, so questions per service show only once a question is tied to services; the admin's own checks run from the first Save on, live after it, not while typing a new form; the superadmin's Trace tab still shows decision and reason keys as they are.
  - **Not verified:** the admin in a browser (no admin test runner: `tsc` and the build only); the HTTP endpoints were not called with a login (unit tests through the controllers, and the local server answers 401, not 404, on the new routes).

### 3a. Engagement
- **Scope:** the standing columns on `customers`; `EngagementService.decide()` with rules 1–4 and 6–7; failures before the first reply become silence; per-store reply delay; «Не лід — не відповідати» on the card and the capped «Відповідати цьому контакту?»; the muted-contacts list in the admin (§3.7).
- **Test bed:** silence scenarios (team chatter, a client approving content, emoji, a muted contact), `seedHistory` in the simulator.
- **Done when:** the silence scenarios pass and a shop tenant never reaches `EngagementService` (unit test).

### 3b. A manager in the chat
- **Scope:** `flow_config.takeover.autoResumeMinutes` (30 by default, as today); `takeover.askOwnership` (on for the agency, off for shops); the Telegram question and its two taps; `ownership_asked_at`, once per contact, at most 10 a day (§3.8).
- **Done when:** both taps are unit-tested, a tap from another store's chat is ignored, shops behave as before.
- **Then, for a tenant:** learning mode. The agent drafts and sends nothing; the taps build the map of manager-owned chats.

### 4. Calendar
- **Scope:** `ConnectionType.GoogleCalendar`, the OAuth connection from Settings and by a login-free link, least-access scopes, `get_call_slots`, `book_call` and its commit per mode, the time guard, the call on the lead card (§3.10).
- **Done when:** unit tests pass with a fake calendar and one real booking lands on a test Google account.
- **Then, for a tenant:** they connect their calendar. That is a new data processor to agree with them first.
- **May swap with stage 5:** without a calendar the agent collects a preferred time for the card.

### 5. Go-live kit
- **Scope:** `GraphHistoryClient.conversationWith`, rule 5 (the first-contact check) and the stored two-line summary; `reply_drafts`, drafting on switch to active, the «Чекають відповіді» review page, sending an approved draft through `finish()`; `npm run agency:report` (§3.7 rule 5, §3.11).
- **Done when:** one real Graph read works on Instagram Login (the `user_id` filter is documented but untested); a catch-up run on `demo-agency` drafts, sends an approved draft and refuses a stale one.
- **Then, for a tenant:** the catch-up review is the reliability check; after it the store goes active.

## Rolling a tenant out
1. **We prefill their store** in the admin: services, questions, «що входить» texts and replies, with placeholder prices marked to check. No questionnaire.
2. **We show them the agent** in the test chat. They correct prices and texts in the admin.
3. **Their actions:** connect the Telegram chat, connect the calendar, grant the reply permission.
4. **Learning mode** for one to two weeks: drafts only. `agency:report` compares each decision (answer or silent, with the reason) with what a manager did afterwards. Where the store has the personal-data scrub on, draft texts must be reviewed before it clears them.
5. **Go-live:** the catch-up page shows what the agent would send to waiting leads; each draft is approved or skipped by hand. Then the agent answers on its own.

## Decided for later
See design §7: asking the team when context is missing and saving the answer, reminders inside the 24-hour window, content linked to services, an agency funnel, approve-before-send as a standing mode.
