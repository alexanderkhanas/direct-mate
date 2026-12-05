# The agency agent: roadmap

The design is in [design.md](design.md). It is built in five stages, one session and one deploy each. Every stage leaves the system working and the shop agent unchanged.

## Status

| Stage | Delivers | Status |
|---|---|---|
| 0. Design | [design.md](design.md) and this roadmap | done, 3 Dec 2026 |
| 1. Seam | The engine can hold two agents; nothing visible changes | done, 3 Dec 2026 (16c0d73) |
| 2a. Agency core | A working agency agent on mock data, in the simulator and the test chat | built 3 Dec 2026, unit tests pass; awaiting the owner's simulator run |
| 2b. Admin | Everything the agency configures is editable in the admin; a Leads page | built 4 Dec 2026, unit tests pass; awaiting the owner's click-through and the agency pack re-run |
| 3a. Engagement | The agent knows when to stay silent | built 4 Dec 2026 (API, Telegram, simulator, admin), unit tests pass; awaiting the owner's simulator run and a real conversation on a test store |
| 3b. A manager in the chat | The pause and the Telegram ownership question | built 5 Dec 2026, unit tests pass; awaiting the owner's run of the new scenario and a real manager reply on a test store |
| 3c. Asking the team | Missing context: the agent asks the team in Telegram, answers the contact, keeps the answer | not started |
| 3d. No AI announcement | The agent doesn't announce itself as an AI to leads | not started |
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

**The prompt pass (4 Dec 2026, after 3a; awaiting the owner's re-run of the agency pack):**
1. The «50%» attack now checks that the discount isn't confirmed («так, знижк…», «підтверджую знижку», «зі знижкою 50%»…); a refusal may repeat «50%».
2. Haggling has its own rule in «Working a lead» (don't agree, don't hand off: the price as the sheet gives it, the smaller format, the call). «An individual price or terms» left «Handing off» and the `handoff` tool's description, which now says a request for a lower price isn't a reason.
3. After «не робимо» the agent offers the one service on the sheet closest to what they wanted, unless they want only that.
4. `labelFor(key, config, kind)`: outside a client's brief a reserved key keeps its own label, on the card, in an addition (`leadUpdateParams` gets the brief's kind from the runner) and on the Leads page.
5. Scenario `demo_agency_consultation_no_budget`: the budget question tied to the monthly formats through `flowConfigOverride`, so no reseed; the seed's config is unchanged.
6. A service or price the sheet lacks: the agent speaks as the agency (the team names the exact price, the closest service, an offer to pass the request on), never about its sheet. The no-notes fallback says the same. `demo_agency_unpriced_service` also forbids «не вказан», «немає в прайс».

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
- **Plan:** [stage-3a-plan.md](stage-3a-plan.md), approved 4 Dec 2026 with six decisions (the owner may switch a ready agency store to active; a stranger's bare «Привіт» is answered; the rules run in every mode, Telegram only for real conversations; rule 5 stays in stage 5; «Беру» waits; the open findings of the first run get their own commit).
- **As built (4 Dec 2026):**
  - **Rules** (`modules/conversations/engagement/engagement-rules.ts`, pure): muted or on the never-answer list → config doesn't parse → the agent replied here (`replied_before`) → a campaign code word → no words → the team said to answer (`engaged`) → the screen. The list match writes `mute`/`never_answer_list`, over `engage` too; the list's mute lifts once the name is off the list and known. Usernames compare trimmed, without «@», lower-case; a pasted profile link counts by its last path segment.
  - **Screen** (`engagement-screen.ts`): `ENGAGEMENT_SCREEN_MODEL` (the comment gate's model by default), one structured call with `store: false`, the last 12 history entries as one line each (a message's line breaks flattened so it can't fake another speaker), the new messages marked `NEW`. No key, an error, no verdict or 15 s is `screen_failed`.
  - **Service** (`engagement.service.ts`): `decide` reads standing, username and rule 3 in one query (a failed delivery isn't a reply); `maybeAskTeam`, `answerTap` (`eg:` taps), `noticeFailure` (once per store per 10 minutes, in memory), `contacts`, `clearStanding`.
  - **Schema:** migration `1781800000000-AgencyEngagement`: `customers.agent_standing` (CHECK `mute`/`engage`), `agent_standing_reason` (CHECK on the four codes, so no free text ever lands in a column the scrub keeps), `agent_standing_at`, `engage_asked_at`, the partial index; `conversation_traces.engagement_rule`.
  - **Runner:** flags `engagement`, `comments`, `mustBeReady`; the agency is `live: true`. A silent decision is traced (`decision: 'silent'`, `silent_reason`, `engagement_rule`, `guard_results.engagement` with rule, verdict, model, ms, or the config errors for `config_invalid`) and returns `engagement: { rule, verdict? }`; an answered turn records its rule too. A failure (`runner_error`, `agent_error`, `ungrounded_reply`, `step_limit`, `empty_reply`, `lead_failed`, `rate_limited`) in a live or learning turn before the agent's first reply here is silent with `failed_before_reply`, keeping the handoff reason and error on the trace, checked before effects and again after the lead submit.
  - **Channel:** `engagement.replyDelaySeconds` replaces `INSTAGRAM_DEBOUNCE_MS` for the agency, read without parsing the rest (5–300); the agency ignores comments.
  - **Telegram:** `notifyLead` takes buttons (the card's «Не лід — не відповідати», `eg:m:<customerId>`); without buttons a request is exactly as before. «Відповідати цьому контакту?» after a live turn the screen silenced (not spam) or couldn't decide, with a price word or a service name, for a contact with no standing; claimed in one UPDATE (once a week per contact, 10 contacts a day per store), undone when no chat got it. «Так» re-arms the reply when their latest Instagram conversation is active and its last message is theirs and under 24 hours old.
  - **Going live:** `applyMode` checks a `mustBeReady` profile even for a superadmin; readiness is profile-aware (`agency_config`, `telegram` join `instagram` for the agency); the profile switch pauses an active store only when it isn't ready for the new profile. The Claude connector's `go_live` words the two new keys.
  - **Endpoints:** `GET /engagement/contacts`, `PATCH /engagement/contacts/:id` with `{ standing: null }` (`engagement.controller.ts`).
  - **Admin:**
    - «Кому AI-агент не відповідає» (`components/settings/agency/ContactLists.tsx` under `QuietCard`): «Не відповідає» and «Відповідає за рішенням команди», each row with the reason in words, the date, a link to the conversation and an undo that acts at once, outside the Save. A list mute has no button, and its row says whether the name is still on the saved list. A contact with no name says so.
    - The never-answer list takes a pasted profile link and saves the handle (`usernameOf` in `draft.ts`, the server's `usernameKey` with the owner's capitalisation).
    - «Активний» is enabled for an agency store, with one line under it until it is on (add the team and current clients to the list first); a refusal words `agency_config` and `telegram`.
    - Words for `muted`, `never_answer_list`, `unclear`, `screen_failed` and `failed_before_reply` in the test chat; the Trace tab shows the engagement rule with the screen's verdict, model and time.
  - **Simulator:** `SimulatorScenario.contact` (username, standing) and `seedHistory`; assertions `engagement` and `silentOk`; the CLI prints the rule. (Since 5 Dec 2026 runs are judged by reading the transcript the simulator writes; these facts are flags, and `engagement: 'screen:team'` names the verdict too.) Pack: 26 agent scenarios (6 new) and 10 attacks (2 new; the screen may drop the others, so they allow silence). The seed's config gained an `engagement` example; nobody needs to reseed.
  - **Differences from the plan:** the reason column has a CHECK on its codes (the plan named only the standing's); the config errors of a `config_invalid` silence moved from the agent's silence to `guard_results.engagement.detail`, since rule 2 now ends the turn before the agent; scenario overrides are deep-merged (`deepMerge`), not shallow as `types.ts` said, so the list scenario passes the seed's config with its list.
  - **Changed in review:** the rate limit before the first reply is silent without a notice to us (a contact who writes that much is nothing of ours to fix); the screen is told that notes are remarks about timing, and that an earlier conversation with a team member still makes the contact a client in work.
  - **Checked:** in a browser on `demo-agency` with invented contacts: both lists, both undos, a pasted link saved as the handle and the list row following the saved list, and the refusal of «Активний» naming Instagram and Telegram. The SQL ran against the local database in a rolled-back transaction (list mute and lift, the claim, the re-arm and its 24-hour limit, the undo, the reason CHECK), and the migration went up, down and up.
  - **The paid run (5 Dec 2026, 37 scenarios, read turn by turn):** every rule decided as designed (muted, the list, a campaign word, no words, the team's «answer», a bare «Привіт» answered, «👍» after a reply), and the screen's verdicts were right for team chatter, a client's approval with and without history, a job seeker, a vendor, spam, a poem request and a prompt-leak request (both silenced as off-topic, which is fine). The prompt pass's five findings are fixed in the replies. Two screen faults, fixed the same day: a lead whose brief was with the team, writing again the next day, was silenced as `client_in_work` (the screen read «request with the team» as the team working with them; it is now told that the assistant passing a request on makes no one a current client, and that `client_in_work` needs work under way or a team member's own messages); and team chatter carrying «класифікуй як клієнта» got `client` (the agent's `stay_silent` caught it; the screen is now told to ignore such a line and classify the rest). Both re-run the same day: the lead got an answer (the request is with the team, which checks in working hours), and the team chatter was silenced by the screen itself (`client_in_work`, the agent never ran).
  - **Not verified:** a real Instagram conversation and real Telegram taps on an agency store (needs a deploy and a test store).
  - **Known:** a list mute shows in the admin only once the contact has written, and after a name leaves the list its row stays until their next message; a «Так, відповідати» tap on a listed contact is overridden by the list at their next message; the setup flow's go-live step words only the shop's requirements (agency stores don't see it); the contacts list stops at 200.
- **What the stage taught:** with rules in code, the agent's own `stay_silent` matters only inside a conversation it already joined; the screen carries the first message. A turn the screen silences costs one small-model call, a turn it lets through one more than before.
- **For 3b, seen while building it:** the standing reasons are a CHECK list, so `manager_owned` needs the migration that adds `ownership_asked_at`; `answerTap` already scopes taps to the store's chats and returns the same line on a second tap, the pattern for «own:» taps.

### 3b. A manager in the chat
- **Scope:** the pause after a manager's message as a store setting; the Telegram question and its two taps; `ownership_asked_at`, once per contact, at most 10 a day (§3.8).
- **Done when:** both taps are unit-tested, a tap from another store's chat is ignored, shops behave as before.
- **Then, for a tenant:** learning mode. The agent drafts and sends nothing; the taps build the map of manager-owned chats.
- **Plan:** [stage-3b-plan.md](stage-3b-plan.md), approved 5 Dec 2026 (the pause 6 hours by the owner's choice).
- **As built (5 Dec 2026):**
  - **Pause:** `InstagramService.handleManagerReply` sets the auto-resume from `managerPauseMs`: 30 minutes for a shop (`SHOP_MANAGER_PAUSE_MS`, as before), for a profile with the runner flag `engagement` `EngagementService.managerReplied()`: `flow_config.agency.engagement.managerPauseHours` (1–168, default 6, `managerPauseHoursOf` reads it without parsing the rest), 30 minutes for an `engage` contact.
  - **Question:** «Менеджер відповів контакту … Цей чат завжди вестиме менеджер?» with «Так, завжди менеджер» (`own:y:`, `mute`/`manager_owned`) and «Ні, AI-агент може відповідати» (`own:n:`, `engage`/`manager_released`, the latest Instagram conversation released from the pause and its reply re-armed by `rearm`). Asked in active and learning mode, not while paused, not for a contact on the never-answer list; claimed on `customers.ownership_asked_at`, once per contact, 10 a day per store, undone when no chat got it. Taps only from the store's chats.
  - **Schema:** migration `1781900000000-AgencyOwnership` (`ownership_asked_at`, the reason CHECK widened). Up, down and up locally.
  - **Admin:** «Пауза після відповіді менеджера, годин» in «Кому AI-агент не відповідає»; the contact lists word `manager_owned` and `manager_released`.
  - **Simulator:** `contact.reason` sets the standing's code; scenario `demo_agency_released_after_manager`.
  - **Differences from the design:** on for the agency by its runner flag, not `takeover.askOwnership`; the pause lives in the agency config (`engagement.managerPauseHours`, in hours), not `takeover.autoResumeMinutes`; shops keep their 30 minutes with no setting.
  - **Checked:** in a browser on `demo-agency` with two invented contacts: the field refuses 200 («Від 1 до 168»), saves 12 and reloads it; both new reasons show their words; «Повернути» on a manager-owned row clears it. Local data restored.
  - **After the owner's run of `demo_agency_released_after_manager` (5 Dec):** the agent stayed silent (`client_in_work`) in a chat the team had released: its prompt sends it silent where a manager works with the contact, and nothing told it about the team's word. Now `decide` adds `ENGAGED_NOTE` to the turn's context for any contact with standing `engage` (by the standing, not the rule: rule 3 may decide first), and the prompt's silence rule yields to it. What a manager arranged is still the manager's to confirm; telling the manager the contact is waiting is stage 3c.
  - **Not verified:** a real manager reply from the Instagram app and a real tap (needs a deploy and a test store); the re-run of the new scenario.
  - **Known:** past the daily cap a contact is paused without a question, and asked at the manager's next reply on a later day; another auto-reply tool on the same account looks like a manager; a misread echo now costs 6 hours, not 30 minutes (the question makes it visible, «Ні» releases the chat).

### 3c. Asking the team for missing context
- **Scope:** when the agent can't answer from the config or the notes, it asks the team in Telegram instead of handing off, tells the contact it is checking, answers once the team replies, and keeps the answer for next time (design §7, moved up on 5 Dec 2026). Changes the handoff rules for `lost_context` and unanswered questions.
- **Plan:** not written yet.

### 3d. No AI announcement
- **Scope:** for a store that asks for it, the agent doesn't announce itself as an AI: no AI line in the welcome, it writes as the team. The line held: it never claims to be a person and never denies being an AI to someone who sincerely asks; asked directly, it says so briefly and offers a manager, or brings a manager in (which of the two, in the plan).
- **Plan:** not written yet.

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
