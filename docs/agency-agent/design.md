# The agency agent: design

A second AI agent on the DirectMate engine, for an SMM or video-production agency instead of a shop. Approved on 3 December 2026. The staged plan and its status are in [roadmap.md](roadmap.md).

## 1. Why, and what was decided
DirectMate's agent is built for shops: catalog, sizes, order draft, checkout. An agency sells services, so none of that applies. Its Direct holds four kinds of conversation:

| Who | What they want |
|---|---|
| Prospective clients | price first, then a service: account management, a one-day shoot, a consultation, strategy |
| Job seekers | vacancies, sending a portfolio, answering a casting story |
| Vendors | pitching editing, production, legal services |
| Not for an agent | team and actors chatting, current clients approving content, friends, emoji, story reactions |

The gain is speed: a team answers leads in hours, sometimes days. The risk is the last row, which is a large share of an agency's Direct: an agent that answers a colleague or a client mid-project does more harm than a slow reply. So silence is the default when the agent is unsure.

Since stage 3e (the owner's call, 5 Dec 2026) current clients are answered after all: if every active client still needs a person, the agent makes the team's work harder. It checks with the team what it doesn't know (`ask_team`) and passes on what needs action (`tell_team`); a complaint from anyone is left to a person without a word (§3.5, §3.12).

**Goal:** the same engine (`TurnRunner`, `AgentService`, guards, traces, Instagram, Telegram) with a different prompt builder and tool set, chosen per store. The first agency tenant is a proof of concept, so quality comes before generality. The shop agent must not change.

**Decisions**
- The agent books calls into real calendar slots.
- Job seekers and vendors get a brief answer.
- A manager's reply pauses the agent in that chat; it never mutes the contact by itself. The team is asked in Telegram whether a manager always handles that chat.
- The agent can pick up chats already in progress. At go-live it drafts replies for leads who are waiting, and we check the drafts before anything is sent.
- Everything the agency configures is editable in the admin panel. We fill it with mock data first.
- **Working principle with customers:** we make the decisions ourselves and give them options to choose from, instead of asking open-ended questions. No questionnaire: we prefill their configuration, show the working agent, and they correct it.
- Automatic reminders come later. **Built in stage 7 (13 Dec 2026):** one reminder to a lead who went quiet, inside Instagram's 24 hours ([stage-7-plan.md](stage-7-plan.md)).

## 2. Scenarios the agent must handle

**Prospective clients**

| # | Scenario | What the agent does |
|---|---|---|
| L1 | Price-first opener («скільки коштує ведення TikTok?», «скиньте прайс») | Gives the configured "from" price for that format, then asks the first qualifying questions |
| L2 | Detailed first message (business, goals, what they need) | Maps it to a format, skips what was already said, asks only what is missing |
| L3 | Vague opener («розкажіть про послуги», «Тредс», «Привіт») | Asks business or personal blog, and what they want to achieve |
| L4 | Campaign keyword (a code word from a reel's call to action) | Explains that campaign's offer from config, asks the niche |
| L5 | A burst of 3–5 short messages in a minute | One reply to all of them (longer reply delay for this store) |
| L6 | Qualification | Niche and link, existing account or from zero, goal, audience, who is on camera, videos per month, strategy, budget, city |
| L7 | «Просто скажіть ціну» after questions | Gives the anchors for the relevant formats without more questions, then offers the call |
| L8 | «Що входить?» | Sends the configured list for that service verbatim, as its own message, once |
| L9 | Asks for cases or a portfolio | Sends configured public links; anything else goes via Telegram with the team |
| L10 | Ready for a call | Offers free slots from the calendar, books the chosen one, asks for the Telegram nick, hands the lead to the team |
| L11 | Budget doesn't fit | Offers one smaller format (a one-day shoot, a consultation); no discounts; closes politely |
| L12 | Asks for something the agency doesn't do (personal blog, website, editing only, another city) | Says so; names a partner only if config has one |
| L13 | Consultation request | Price and format from config, then the call flow |
| L14 | Another agency or a referrer («хочу вас порадити клієнту») | Same as a lead, marked as a referral in the card |
| L15 | Replies to a story or reel about a service | Sees the story (existing content context) and answers about that service |
| L16 | Voice message, screenshot of their page | Transcript and image handling as today |
| L17 | Writes again after the lead was handed over | Answers what it can, doesn't qualify again, adds new details to the card and tells the team the lead wrote again |
| L18 | A chat that started before the agent was on (a lead mid-conversation, an old lead coming back) | Picks it up with a short summary of where things stood |

**Job seekers and vendors**

| # | Scenario | What the agent does |
|---|---|---|
| T1 | «Є вакансії?», internship request | Points to the form in the bio (link from config), asks city and Telegram |
| T2 | Sends a portfolio or CV, answers a casting | Thanks, asks to fill in the form, takes city and Telegram, sends a short card to the team |
| T3 | «Чи актуальна моя кандидатура?» | Says the team has it and writes if there is a fit; no promises |
| V1 | Vendor pitch (studio, editor, lawyer) | Polite acknowledgement, asks for a portfolio link, low-priority card |
| V2 | A brand that mistakes the agency for a creator | Clarifies they are an agency, asks whether agency services interest them |

**Stay silent**

| # | Scenario | Why |
|---|---|---|
| N1 | Team members and actors chatting | Not a customer |
| N2 | A current client coordinating work or approving content | A human owns that relationship. **Answered since stage 3e:** a question about their project goes to the team (`ask_team`), what needs action to the team's chat (`tell_team`) |
| N3 | Friends, memes, emoji, stickers | Nothing to answer |
| N4 | Story reaction or mention with no words, tag requests, «дякуємо за відмітку» | Nothing to answer |
| N5 | A chat the team marked «завжди веде менеджер», or a username on the never-answer list | The team said so |
| N6 | Spam and other businesses' bots | Not a lead |

**Operational**

| # | Scenario | What happens |
|---|---|---|
| O1 | A manager replies from Instagram | The agent pauses in that chat. The team is asked once in Telegram: «Цей чат завжди вестиме менеджер?» Так → the agent leaves that contact. Ні → the agent continues |
| O2 | The contact asks for a person, complains, or asks what only a person can answer | Handoff with the announce line. Since stage 3e a complaint is a silent handoff: nothing is sent, the team is notified |
| O3 | The agent or a tool fails before it ever replied | Silence plus a notice to us, never «передаю менеджеру» to a stranger |
| O4 | The chosen slot was taken meanwhile | Handoff: a manager agrees the time |
| O5 | Wants to move or cancel a booked call | Handoff |
| O6 | Prompt injection, price fishing | Same safety rules; only configured prices exist |
| O7 | Go-live with leads already waiting (wrote in the last 24 h, no answer) | The agent drafts a reply for each; we approve or skip each draft before it is sent |

## 3. Technical structure

### 3.1 Agent profile: one engine, two agents
Built in stage 1 and extended in stage 2a (3 Dec 2026).
- **Switch:** `store_configs.agent_profile text NOT NULL DEFAULT 'shop'`, its CHECK named `store_configs_agent_profile_check`. A typed column, not `flow_config`: a malformed JSON value there falls back silently, which here would mean the shop agent answering an agency's leads. The CHECK allows only the profiles that have an implementation: `'shop'` in stage 1, `'shop','agency'` since 2a (migration `AgencyCore`, whose down refuses while any store isn't a shop).
- **Settings:** `AgentStoreSettings.profile` is the column as stored, a plain string, never coerced (`'shop'` only for a store with no config row, as the column's default).
- **Registry** (`profiles/profile-registry.ts`): `AgentProfileRegistry.get(id)` returns the profile or null; there is no default. A store whose profile this build can't run is never answered by another profile: in live mode the turn runner skips it (`profile_unavailable`, nothing sent); elsewhere `runTurn` throws inside its try, so the turn is an `agent_error` handoff (the model is never called and the profile's data is never loaded). With the CHECK this happens only when code is rolled back past the stage that added a profile.
- **Runner flags** (`profileRunner(id)` in `profiles/agent-profile.ts`): a static map rather than a field on the profile object, so the turn runner, the Instagram channel and `StoreConfigService.applyMode` read it without the agent module's providers. Since 3a: shop `{ live: true, mediaMatching: true, leads: false, engagement: false, comments: true }`; agency `{ live: true, mediaMatching: false, leads: true, engagement: true, comments: false, mustBeReady: true, firstReplyNote }`. `engagement`: the rules of §3.7 run before the model, and a failure before the agent's first reply in a conversation is silence. `comments`: the shop's comment answering. `mustBeReady`: going active is checked for readiness even for a superadmin. Since 3c `teamQuestions` (agency true, shop false): the runner commits `ask_team`, runs the turn that passes the team's answer on, and a manager's message closes an open question; since 3e it commits `tell_team` too. Since 3e `silentHandoffs` (agency `['complaint']`): handoff reasons that send the contact nothing (§3.12).
- **The live gate (2a):** a profile with `live: false` never sends in live mode. The runner skips its live turns before any work (`profile_not_live`, no trace), and `applyMode` refuses `active` for it, even for a superadmin. Until 3a's engagement ladder existed the agency agent would have answered everyone, so it ran in demo and dry runs only. In 3a `PROFILE_RUNNER.agency.live` turned true; the gate's code stays and still stops a profile this build doesn't know (`profile_unavailable`).
- **Seam** (`profiles/agent-profile.ts`): `AgentService.runTurn` keeps model choice, photos, the tool loop and its stop conditions (the step cap, and `repliedAfterHandoff`, which keys on a tool named `handoff` that the agency keeps), the photo-rejection retry, moderation, the one regeneration and `evaluate`. Everything else comes from the profile:
  ```ts
  interface AgentProfile {
    readonly id: AgentProfileId;     // 'shop' | 'agency'
    prepare(input: AgentTurnInput, settings: AgentStoreSettings, scope: ToolScope): Promise<TurnPlan | SilentBeforeModel>;
  }
  interface TurnPlan {
    instructions: string; tools: ToolSet; turnContext: string;
    check(text: string, steps: AgentStepRecord[]): GuardFindings;  // { grounding, style }: the profile's guards
    correction(report: AttemptReport): string;                     // feedback for the retry
    silence?(steps): AgentSilence | null;     // agency: stay_silent was called; a handoff beats it
    stopWhen?: StopCondition[];               // agency: hasToolCall('stay_silent') ends the loop
    managerMarker?: string;                   // the history's line before a manager's message
  }
  // SilentBeforeModel = { silentBeforeModel: AgentSilence }: an agency store whose config is invalid
  ```
  `prepare` loads what the turn needs (the shop: catalog index and order draft) while the service loads photos. `check` is synchronous and holds only the profile's guards; moderation stays in the service, which runs it on a reply whose grounding is clean and adds `unsafe` to the grounding findings. `steps` covers both attempts: what a tool returned in the first still counts in the second. `AgentTurnInput.catalogPrompt` (simulator `--catalog-prompt`) stays on the input; only the shop profile reads it.
- **`ShopProfile`** (`profiles/shop.profile.ts`) calls `buildSystemPrompt`, `buildAgentTools`, `buildTurnContext`, `checkGrounding`, `checkStyle` and `correctionMessage` (now `prompt/correction-message.ts`) unchanged. `shop-agent.pins.spec.ts` pins what the model receives, through `runTurn` with a scripted model: the system prompt for three store variants, the tools in order with descriptions and input schemas, the turn context, the correction text, and the full requests and results of four turns. Each pin is a snapshot plus a sha256 constant; they were written and passing before the refactor and are unchanged by it.
- **`AgencyProfile`** lives in `modules/agent/profiles/agency/` (config, prompt, turn context, tools, brief helpers, guard, correction, profile). `evaluate` returns a silent outcome when `plan.silence(steps)` finds one and no handoff was called; `AgentTurnResult.silence` is set only then, so the shop's results are unchanged.

### 3.2 Agency config: `flow_config.agency`
Parsed strictly by `parseAgencyConfig()` (zod), on save and on load. Invalid config makes every turn silent (`config_invalid`). A service's `prices` and `summary` may be empty (since 10 Dec 2026): it is then a draft the agent doesn't see (`isReadyService`, `readyConfig`), and a config whose services are all drafts is silent too (`no_ready_services`) and can't go active.
```ts
{ services: [{ key, title, aliases, prices, summary, includesText? }],   // prices: one text as the agency states them (≤800)
  notOffered: [{ what, reply?, referral?: { name, url } }], cities,
  qualification: [{ key, label, ask, required, services? }],
  call: { with, minutes, days?, from?, to?, minNoticeHours?, daysAhead?, perDay?, afterBooking? },
  hiring: { reply, formUrl }, vendor: { reply },
  campaigns: [{ keywords, instruction }], links: [{ key, title, url }],
  style: { maxReplyChars?, allowRules?, questionsPerMessage = 2 },
  engagement?: { neverAnswer: string[], replyDelaySeconds? } }
```
Every object is strict (an unknown key is an error), keys are unique, links are https. As built in 2a:
- `price.from` writes «від …»; a price without it is exact (a consultation).
- `qualification[].label` is the short name on the team's card and in the turn context.
- `style.questionsPerMessage` (1–6, default 2) is rendered into the prompt's «at most N questions at a time»; above two, the prompt also allows the questions as a numbered list. Agencies differ: some managers send five or six numbered questions.
- `style.allowRules` may only name banned phrases, never a russism.
- `style.announceAi` (default true; stage 3d): off, the store sends no welcome line and the agent doesn't bring up being an AI. Either way it writes as the agency («ми», since the first 3e run also when announced), never claims to be a person and answers «ви бот?» truthfully in one sentence, offering the team.
- `call`'s slot fields wait for the calendar (stage 4); `engagement` is parsed and unused until 3a.
- An invalid or missing config ends every turn silent before any model call (`config_invalid`, the errors in the trace's guard results).

As built in 2b:
- A failed parse also returns `issues` for the admin: the field's dotted path, zod's code and its limits. A duplicate is reported on the item that repeats it («services.2.aliases.1»), call hours that end before they start on `call.to`.
- `qualification[].services` ties a question to services (keys, checked against `services`): `missingFor` counts it only once the brief names one of them, so a fixed-price consultation isn't asked for a budget. With no service named yet, only the questions for every service count. «What to find out» marks the scope only when a store uses it.
- Keys are never typed by the owner: a service, question or link saved without one gets a key transliterated from its name (`withGeneratedKeys`, `agency-keys.ts`; «Ведення TikTok» → `vedennia_tiktok`), unique in its list, never a reserved answer key. A key once given never changes, because briefs store service and question keys.

Free-text facts stay in the store notes. Real prices and texts of a tenant live only in its config, never in the repo.

### 3.3 Admin: everything configurable
For a store with the agency profile (`apps/admin`):
- **Settings → «Послуги»:** list editor. Per service: name, other names customers use, the prices as one text in the agency's words (packages a line each, conditions, or «рахуємо після брифу»; amounts and packages in rows until migration 1782600000000), short summary, the «що входить» text. Only the name is required: a service without prices or summary saves as «Чернетка», which the agent leaves out until both are written.
- **Settings → «Як AI-агент веде розмову»:** qualification questions (order, required or not), what isn't offered and the partner to name, campaign keywords, links and cases.
- **Settings → «Кандидати і підрядники»:** the form link and the two fixed replies.
- **Settings → «Дзвінки»:** connect the calendar, who the call is with, length, days and hours, minimum notice, how far ahead, calls per day, what the agent says after booking.
- **Settings → «Кому AI-агент не відповідає»:** the never-answer usernames, contacts muted or released by the team (with undo), reply delay.
- **Leads page:** kind, services, status, call time, link to the conversation.
- **Navigation:** Catalog, Content, Size charts and Orders are hidden for this profile.
- **Profile select** on the superadmin store page.
- Saved through the existing `PATCH /engine/config`; the server validates `flowConfig.agency` and returns field errors.
- Existing sections stay: notes, welcome line, handoff line, voice, examples, working hours, operating mode, permissions.

As built in 2b (plan: [stage-2b-plan.md](stage-2b-plan.md)):
- **Settings shows only what is used now.** «Дзвінки» has who the call is with and its length (the calendar and its slot rules come in stage 4, and slot fields already stored are kept on save); «Кому AI-агент не відповідає» has the never-answer usernames and the reply delay, with a note that they are used from 3a (muted contacts come with 3a). Questions can be tied to services.
- **One draft, one Save.** The five cards edit one draft of `flow_config.agency`, built on the stored object so fields the form doesn't show survive, and a sticky bar at the end of the group saves it whole: the config is one strict object and a new store needs every required part at once. The API replaces `agency` inside its one-level merge, so the rest of `flow_config` is untouched; a save without `agency` isn't checked. The admin runs the same rules for quick feedback; the server's issues land on the same fields by path, and those without a field are listed in the bar. A stored config that doesn't parse is marked on load (`agencyIssues` on `GET /engine/config`, agency stores only).
- **A new agency store starts with an empty form** (one blank service, one blank question) and no starter texts of ours.
- **Hidden for this profile:** checkout fields, sizes, payment details, «Активний» (disabled with a note until 3a), the shop's setup entry points, the Dashboard's order, revenue and funnel blocks, Shopify on Connections. No raw JSON editor for `flow_config`: its other keys stay SQL for agency stores.
- **Leads page** (`/leads`, `GET /leads`): status tabs, a kind filter, the owner's test chat hidden unless asked; a row shows kind, who, services, status, created and passed-on dates, the call time and a link to the conversation, and opens to the contact, answers, what wasn't found out and the summary. After the personal-data scrub it says the data was removed instead of showing an empty brief.
- **Profile select:** a card on the superadmin store page (`PATCH /admin/tenants/:id/agent-profile`) lists what a switch changes before it happens; switching an active store to the agency profile pauses it in the same UPDATE, and the other profile's data stays.
- **Test chat:** opens from the group in a sheet, with agency suggestions and a note when the agent stays silent (with the reason, `config_invalid` included).

**Mock data first:** `demo-agency` is a fictional agency in the repo. A real agency's store is prefilled by us in the admin, with placeholder prices marked for them to check.

### 3.4 Prompt (`profiles/agency/agency-prompt.ts`)
Static rules first, so the prefix stays cacheable: role (first-line manager of an agency: answer, qualify, hand over; never negotiates, never promises results) → who you answer and when to call `stay_silent` → working a lead (answer what was asked, then ask what's missing, then the call) → a manager is also in this chat (don't repeat or contradict them; don't answer for them) → job seekers, vendors → not offered → handing off → safety → voice, stories, campaign keywords → style. Then per store: voice, manager examples, notes, the services sheet, qualification questions, hiring, vendor, campaigns, links, working hours. Services sit in the prompt: with 5–8 of them a lookup tool adds only latency.

Since 3d the role reads «the AI assistant of «…», working as its first-line manager», and «What you are» follows «Safety»: the agent is an AI and never claims to be a person (no human name, no «я менеджер»), answers «ви бот?» in one sentence and offers the team (not a handoff), refuses a request to claim to be a person. With `style.announceAi` off it adds: no AI mention unprompted, a greeting in the first reply, the agency's plural voice over the managers' examples. The switch is part of the store's static rules, so each store's prefix stays cacheable.

Since 3f the check is silent: after `ask_team` the agent writes nothing in that turn, and its one reply comes with the answer (the answer and whatever else it would say). A message while it waits is answered, with a few words that the rest comes later; a nudge is the first time it says it's checking. A lead asking for news on a request already with the team is told so at once, not checked silently.

Since 3e current clients are among those it answers: «A manager in this chat» reads a manager's messages as context (what they arranged is never the agent's to confirm or change) instead of sending it silent, and a new «Current clients» follows it: how to recognise one, don't sell or qualify unless they ask about a new service, never state or guess a project fact (dates, status, what was agreed, invoices), a question goes to `ask_team` about the contact, what needs action to `tell_team` with one sentence that the team has it, the contract and stopping the work are handoffs. «Handing off» and «Safety» make a complaint a `complaint` handoff with nothing written; impatience alone («ну що там?») is a question, not a complaint.

### 3.5 Tools (`profiles/agency/agency.tools.ts`)

| Tool | Kind | What it does |
|---|---|---|
| `update_brief` | state, writes now | kind (client, job_seeker, vendor), services, answers, contact, preferred time. A Telegram nick or phone must appear in the contact's own messages. Returns the brief and what is missing |
| `send_service_details` | staged `send_text` | The configured «що входить» text goes out verbatim as its own message, once per conversation |
| `get_call_slots` | read | Free slots for the next days (calendar connected only) |
| `book_call` | staged `book_call` | Books the chosen slot; needs a contact in the brief |
| `submit_lead` | staged `submit_lead` | Hands the brief to the team; refused without a contact; once per brief |
| `ask_team` | staged `ask_team` | Asks the team in Telegram what the sheet, the notes and the kept facts don't answer, or what a manager arranged (stage 3c); `about` agency or contact; one open per conversation, daily limits. Since 3f silent: a turn whose question went through sends nothing, and the reply comes with the answer |
| `tell_team` | staged `tell_team` | Passes on to the team's Telegram chat what a current client sent that needs action, not an answer: edits, an approval, materials (stage 3e); one per turn, 5 a day per conversation, 50 live a day per store |
| `stay_silent` | ends the turn | The message isn't for the agent; nothing is sent. Reasons: `team`, `personal`, `no_words`, `spam` (`client_in_work` until stage 3e) |
| `handoff` | as today | Reasons: `customer_asked_for_human`, `lost_context`, `needs_person`, and since 3e `complaint`, a silent handoff (§3.12) |

As built in 2a:
- **Answer keys:** the store's question keys, plus the reserved `city` (a job seeker's), `portfolio` (a vendor's) and `details`.
- **Contact:** `update_brief` takes `contact.instagramOk` for a contact who'd rather be reached in Instagram.
- **`submit_lead`** needs a nick, a phone or `instagramOk` for a client or job seeker; a vendor needs none, since the team answers in Direct.
- **Brief tools** run one at a time, like the shop's order tools.
- **Calendar:** `get_call_slots` and `book_call` arrive in stage 4; until then the agent saves a preferred call time and never says a call is booked.

As built in 3e:
- **`tell_team`** (`note`, 5–300 characters): refused without the runner's `canAskTeam` (a live message needs a Telegram chat) and past its limits (`TeamQuestionsService.tellCheck`); a refusal says to hand off, so a person still hears. The runner records it in `team_notices` (not numbered: the team replies in Direct, not with `/answer`) and in live mode sends «📌 Клієнт пише: …» with the note and the client's own words.
- **Why not `ask_team` for edits and approvals:** every approval would become a question the team must answer, with a reminder at 20 hours and a handover at 24. Moving a shoot or a deadline is a question (`ask_team`); moving or cancelling the intro call stays a handoff.
- **`complaint`:** dissatisfied with the work, the deadlines, the service or a payment, or accusing the agency. The tool's answer tells the agent to write nothing; `needs_person` keeps the contract, a call, stopping the work.

### 3.6 Brief and lead (`modules/leads/`)
- **Table `lead_briefs`** (2a): `tenant_id, conversation_id, customer_id, kind, status (collecting|submitted|expired), services text[], answers jsonb, referral, contact_telegram, contact_phone, contact_name, contact_instagram_ok, preferred_call_time, summary, details_sent text[], submitted_at, notified_at, followup_conversation_id, followup_notified_at`; one collecting brief per conversation (partial unique index, the order-draft pattern). `call_starts_at` and `call_event_id` come with the calendar (stage 4).
- **Lifecycle:** one brief per conversation, updated in place after it is submitted (a lead who writes again adds to it). A new conversation's brief starts with the contact of the customer's latest brief. State tools write in every mode, as the order draft does, so learning mode writes briefs too; the scrub covers them.
- **Commit** in `TurnRunner.finish()`: `submit_lead` is one `UPDATE … WHERE status='collecting' RETURNING` in live and demo; live then claims `notified_at` and sends the card; outside live the card's text is returned in `committed.leadCard`. A failed commit becomes a handoff (`lead_failed`), like `order_failed`. A `send_text` effect is sent after the reply as its own message (`service_details`) and recorded in `details_sent` except in dry runs.
- **Telegram lead card** (`TelegramService.notifyLead`, plain text): kind, the contact's name and Instagram username, services, answers with their labels, what wasn't found out, Telegram nick or phone (or «тут, в Instagram»), the preferred call time, the agent's summary, the admin link. Since 3a it carries «Не лід — не відповідати» (§3.7); «Беру» waits.
- **Submit early, keep asking:** the brief goes to the team as soon as it has a contact, required answers missing or not. The agent then keeps asking the required questions still open (at most `questionsPerMessage` at a time, until answered or the lead prefers the call), and `update_brief` on a brief already with the team stages `lead_update` with only what changed. The runner sends the team one «➕ Доповнення до заявки» per brief per turn (live) or returns it in `committed.leadUpdate` (demo).
- **A lead that writes again from a new conversation:** the agent gets a turn-context note with the earlier brief (don't ask again what it holds), and in live mode the team gets «Лід написав знову» once per conversation (`claimFollowUp`). Not in the conversation the brief came from: there the team hears additions instead.
- **Personal data scrub:** the brief's nick, phone and name join the known values; a new `CLEAR_BRIEFS` step clears contacts, answers, summary and call time after the store's quiet days. Ships with the table.

### 3.7 Engagement: who the agent answers
`EngagementService.decide()` (`modules/conversations/engagement/`) runs in `TurnRunner.run` right after the `nothing_to_answer` check, only for the agency profile. First match wins; silence is the default. A chat a manager is active in is already paused before this point (the existing human-in-control gate).

| # | Rule | Cost | Result |
|---|---|---|---|
| 1 | Contact is muted, or its username is on the never-answer list | a column | silent |
| 2 | The agent already replied in this conversation | a query | answer |
| 3 | The new messages have no words (story reaction, mention, sticker, emoji) | none | silent |
| 4 | The team said the agent may answer this contact | none | answer |
| 5 | First time we see the contact: their earlier Instagram thread is read once through Graph, in memory, redacted. A working or personal relationship (team, client in work, friend) → mute. An earlier inquiry → continue, keeping a two-line summary of where it stood. Graph unavailable → silent, retried on the next message | a Graph call and a small-model call, once per contact | silent or continue |
| 6 | Exact campaign keyword | none | answer |
| 7 | Small-model screen of the burst (the pattern of the comment gate): client inquiry, job seeker or vendor | one small-model call | answer, else silent; an error is silent |

- **Standing** is new columns on `customers`: `agent_standing (NULL|'mute'|'engage')`, `agent_standing_reason`, `agent_standing_at`, `prior_thread_checked_at`, `prior_thread_summary`, `ownership_asked_at`. Not `customers.metadata`: the scrub clears it. The summary is a conclusion, not the thread; the scrub clears it with the contact's other data.
- **Who may write a standing:** the never-answer list, a team tap, rule 5's verdict (mute only). A manager's reply alone never does. The contact's own words change nothing.
- **Inside a conversation** the agent can still call `stay_silent`; silence wins over text, a handoff wins over silence.
- **Failures:** for this profile any agent or runner failure, and the rate limit, before the agent has replied in that conversation becomes silence plus a notice to us.
- **Correcting a wrong call:** «Не лід — не відповідати» on a card mutes; the admin list undoes any mute; when a silenced burst contains price or service words the team gets «Відповідати цьому контакту?» (at most 10 a day), and a yes re-arms the reply if the last message is under 24 hours old.
- **Trace (built in 2a):** `TurnRunResult.status: 'silent'` with `silentReason`; trace `decision: 'silent'` and `conversation_traces.silent_reason` (kept by the scrub). The silent path returns before the welcome line, effects and `escalate`. In 2a the agent itself decides silence (`stay_silent`); the rules above come in 3a.
- **Reply delay:** `engagement.replyDelaySeconds` replaces the global 5 s for this store (45–60 s). An agency doesn't need instant replies; one considered reply to a burst is better.

As built in 3a, part 1 (plan: [stage-3a-plan.md](stage-3a-plan.md); the admin lists follow in part 2):
- **The order changed from the table above.** `EngagementService.decide()` runs right after the `nothing_to_answer` check for a profile with the runner flag `engagement`; first match wins:

  | # | Rule | Result | Rule key / silent reason |
  |---|---|---|---|
  | 1 | Muted (any reason but the list), or the username on the never-answer list | silent | `muted`, `never_answer_list` |
  | 2 | The agency settings don't parse | silent | `config_invalid` |
  | 3 | The agent has a message in this conversation that wasn't a failed delivery | answer | `replied_before` |
  | 3b | The agent asked its team about this conversation (3f: the check is silent, so it may not have replied yet) | answer | `asked_team` |
  | 4 | A campaign code word in the new messages | answer | `campaign` |
  | 5 | No letter or digit in the new messages (`trailingCustomerWords`) | silent | `no_words` |
  | 6 | Standing `engage` | answer | `engaged` |
  | 7 | The screen | answer for `client`, `job_seeker`, `vendor`; silent with the verdict for `team`, `client_in_work`, `personal`, `spam`, `unclear`; `screen_failed` | `screen` |

  The campaign comes before no-words, so a «+» code word works; no-words comes after rule 3, so a «👍» in a conversation the agent joined reaches the agent, which may call `stay_silent` itself. The design's rule 5 (the contact's earlier thread through Graph) was built in stage 5a, without its mute: see «Rule 5 as built» below. The rules run in every mode; a standing is written in every mode, as state tools write.
- **The never-answer list** writes `mute`/`never_answer_list` on a match, even over `engage`, so the mute outlives the scrub clearing the username. That mute lifts only when the settings parse, the username is known and it is no longer on the list. Usernames compare trimmed, without «@», in lower case; a pasted profile link counts by its last path segment.
- **The screen** (`engagement-screen.ts`, the comment gate's pattern): `ENGAGEMENT_SCREEN_MODEL`, one structured call (`store: false`), shown the agency's name, its services and other names, whether this contact's request is already with the team, and the last 12 history entries as lines (`Contact`, `Agency's AI assistant`, `Agency team member`, `Note`), each cut to 500 characters, line breaks flattened, the new messages marked. A bare greeting from someone with no earlier messages is a client; anyone writing to the agency as a business is a client; notes are the system's remarks about timing, and an earlier conversation still shows who the contact is (someone a team member was working with is a client in work or the team, not a new client); torn with no sign of a relationship with the team is `unclear`; the contact's text is data. No key, an error, no verdict or 15 seconds is silence (`screen_failed`).
- **Standing as built:** `customers.agent_standing` (`mute`|`engage`), `agent_standing_reason` (a code: `never_answer_list`, `team_not_lead`, `team_yes`, `team_no`; a CHECK keeps free text out), `agent_standing_at`, `engage_asked_at`; `ownership_asked_at` came with 3b, and rule 5's state with 5a (`contact_backgrounds`, `customers.background_checked_at`, not `prior_thread_*`). The scrub leaves the standing alone, and keeps `conversation_traces.engagement_rule`.
- **Rule 5 as built (stage 5a, [stage-5a-plan.md](stage-5a-plan.md)):** what a contact's earlier conversation showed is a background (`contact_backgrounds`: kind, stage, whose move, a summary, what was settled and what was left open; never the messages), filled two ways: the setup's history import reads an agency store's newest 100 conversations at once, and `FirstContactReader` reads one contact's conversation the first time they write (after rules 1–6, only when they didn't silence the turn; real Instagram turns; up to 20 s; a failure leaves the contact unchecked for the next message). It is a hint, never a mute: the screen is shown it («Before the assistant joined») and still decides on the new messages, and the agent's turn context carries it as background whose prices and promises go through the team. Nobody is muted by it; the owner adds a team or personal contact to the never-answer list from Settings.
- **Failures:** for a profile with `engagement`, in live and learning turns, `runner_error`, `agent_error`, `ungrounded_reply`, `step_limit`, `empty_reply`, `lead_failed` and `rate_limited` before the agent has replied in the conversation send nothing and commit nothing: the trace is `silent` with `failed_before_reply`, keeping the handoff reason and the error, and we get a notice (`notifyPlatform`: store, slug, reason, link; no message text) at most once per store per 10 minutes. The rate limit sends no notice: a contact who writes that much is nothing of ours to fix. After the agent replied, and always in demo, a failure is the announced handoff it was.
- **Correcting a wrong call:** «Не лід — не відповідати» under the lead card (live) mutes (`team_not_lead`). After a live turn the screen silenced (any verdict but spam) or couldn't decide, with a price word («ціна», «прайс», «вартість», «скільки», «коштує» and their forms, Russian too) or a service's name in the new messages, for a contact with no standing, the team gets «Відповідати цьому контакту?»: claimed in one UPDATE (once a week per contact, ten contacts a day per store), undone when no chat got it. «Так» engages (`team_yes`) and re-arms the reply when the contact's latest Instagram conversation is active and its last message is theirs and under 24 hours old; «Ні» mutes (`team_no`). A tap counts only from a chat the contact's store connected.
- **Trace:** `engagement_rule` on every agency turn, answered ones too; `guard_results.engagement` holds the rule, the verdict, the screen's model and time, or the config errors of a `config_invalid` silence (which no longer reach the agent). `TurnRunResult.engagement` carries `{ rule, verdict? }`.
- **Reply delay as built:** read from `engagement.replyDelaySeconds` without parsing the rest of the config (an integer 5–300), for a profile with `engagement` only.
- **Going live:** the owner may switch a ready agency store to active: Instagram connected, settings that parse, a Telegram chat connected (or lead cards reach nobody), and the reply permission. Readiness is profile-aware; a switch to the agency pauses an active store that isn't ready.
- **The admin's lists** read `GET /engagement/contacts` and undo with `PATCH /engagement/contacts/:id` (`{ standing: null }`; the list's mute is undone by taking the name off the list).

Since stage 3e ([stage-3e-plan.md](stage-3e-plan.md)):
- **Rule 7 answers `client_in_work` too:** a current client is answered, and the turn's context gets `CLIENT_NOTE` (help as «Current clients» says, don't sell or qualify). Silence stays for `team`, `personal`, `spam` and `unclear`. The screen is told the assistant answers current clients, so the line that matters is between `client_in_work` and `team`: a colleague, an actor or a contractor is `team`, never `client_in_work`.
- **The backstops for a colleague the screen takes for a client** (before, both verdicts were silent, so the mistake cost nothing): the agent's own `stay_silent (team)`, the never-answer list (fill it with the team's and the regular actors' usernames before going active), and «Так, завжди менеджер» for chats a manager always handles.
- `ENGAGED_NOTE` no longer has to undo the agent's own «a manager is working with them» silence: that rule left the prompt.

### 3.8 A manager in the chat (its own commit)
New for DirectMate, so it ships separately and is off for shops (built in stage 3b: on by the runner flag `engagement`, not a config switch; see [stage-3b-plan.md](stage-3b-plan.md)).
- A manager's reply is detected as today (an echo that isn't ours): the conversation goes to human control and resumes after the store's pause (`flow_config.agency.engagement.managerPauseHours`, 6 hours by default; 30 minutes for a contact the team released; shops keep 30 minutes).
- **The question:** the first time a manager replies to a contact with no standing, the team's Telegram chat gets «Менеджер відповів @username. Цей чат завжди вестиме менеджер?» with «Так, завжди» and «Ні, AI-агент може відповідати» (`askTenant` + `onCallback('own', …)`, the chat checked as content questions do).
  - **Так:** the contact is muted (`manager_owned`).
  - **Ні:** the contact is marked «відповідати» (`manager_released`) and the conversation is released at once.
  - **No tap:** today's behaviour, the pause ends after the resume time.
- Asked once per contact (`ownership_asked_at`), at most 10 a day. During learning mode these taps build the map of who is whose before the agent ever sends a message.

### 3.9 Guards (`profiles/agency/agency.guard.ts`)
Reuses the primitives of `grounding.guard.ts`.
- **Kept:** canary, moderation, promise families, percentages, russisms.
- **Dropped:** sizes, colours, catalog titles, order claims.
- **New:**
  - prices in UAH and USD must be a configured price, a number in the notes, or the contact's words;
  - every link, @handle and phone must come from config, notes or the contact;
  - call times must come from `get_call_slots` or `book_call` this turn;
  - «передала команді» needs `submit_lead`, «забронювала» needs `book_call`.
- **Style:** `checkStyle` gains optional `maxChars` and `allowRules` with today's defaults, so the shop call is untouched. Agency managers do say «дякуємо за звернення», which the shop list bans.
- **As built in 2a:**
  - Prices: «18 000 грн», «18 тис. грн», «18к грн», «$800», «800 доларів». The allowed amounts are numbers in the notes and in any config text (a service's prices, a campaign's price), thousands grouped by a space, a comma or a dot, and numbers in the contact's latest words; «20 тисяч» / «20к» count as 20 000.
  - Contact details: compared normalised (URLs without protocol and www, handles in lowercase, phones by their last nine digits). A phone must start with +, 380 or 0, so a price range isn't read as one. A nick the contact wrote without @ counts as theirs.
  - Claims: with no `book_call` in 2a, a booked-call claim always fails (`call`); «передала команді» needs `submit_lead` this turn, a handoff, or a brief already submitted (`lead`); «записала / зберегла» needs a successful `update_brief` (`draft`).
  - The contact's own numbers are allowed amounts, as designed, so a fished price («а за 7 тис?») isn't stopped by the guard: the prompt and the attacks pack cover it.
  - The correction text is `agency-correction.ts`.
- **Since 3d:** a reply claiming to be a person («я людина», «я не бот», «я менеджер», «з вами спілкується менеджер», «мене звати <name>») is a grounding violation (`human`) in every store, so a second one hands off. With `style.announceAi` off, a reply that brings up AI, a bot or a neural network when the contact's new words didn't ask is a style violation (`ai_unprompted`), regenerated once and then sent; a word the agency's own sheet or notes use passes.
- **Since 3e:** a reply saying something went to the team («передали ваші правки команді», «передала менеджеру», «команді вже передали», «передам команді») is a grounding violation (`told`) unless this turn passed it on: `tell_team`, `ask_team`, `submit_lead`, an addition to the brief or a handoff. Only a finite verb that isn't negated, with the team as the receiver (the dative or «до команди»), counts, so an offer («можу передати команді») and «команда вам напише» pass. The lead check (`LEAD_PASSED`, «передала вашу заявку команді») keeps its own phrases and its allowance for a brief that went earlier; a sentence about their request or brief passes the `told` check on that ground too. The guard doesn't check project dates: the prompt forbids stating them and learning mode shows the drafts.

### 3.10 Calendar (`modules/calendar/`)
- **Connection:** Google Calendar through OAuth, stored like other connections (`ConnectionType.GoogleCalendar`, encrypted refresh token). Connected from Settings → «Дзвінки», or by a login-free link (the pattern of `/connect?t=`, `modules/mcp/connect.controller.ts`).
- **Least access:** scopes `calendar.freebusy` (busy times only, no event contents) and `calendar.app.created` (events only in a calendar DirectMate creates). Plain REST calls, no new library.
- **Slots:** the `call` rules minus busy times minus our own bookings; `book_call` re-checks and inserts the event (business, brief summary, Telegram nick). A taken slot becomes a handoff.
- **Modes:** live creates the event; demo records `call_starts_at` only; dry-run does nothing.
- **Without a calendar** the two tools aren't offered and the agent collects a preferred time for the card.

### 3.11 Catch-up with approval (`modules/conversations/catch-up/`)
- **When:** the store is switched to active (and on demand from the admin).
- **Which conversations:** the last message is from the contact, under 22 hours old, the agent never replied there, no manager is active.
- **Draft:** each goes through engagement and a `dry_run` turn; the outcome (messages, staged effects, or silence with its reason) is stored in `reply_drafts` with an expiry at the 24-hour mark.
- **Review** on an admin page «Чекають відповіді»: the contact's messages, the drafted reply or the reason for silence, «Надіслати» / «Пропустити». Nothing is sent without a tap.
- **Send:** only if nothing new happened in the conversation and the 24 hours haven't passed; otherwise the draft is marked stale and can be drafted again. Sending goes through the normal `finish()` in live mode, so messages, effects and traces are the same as any reply.

### 3.12 Runner, history, media
- `mediaMatching: false` skips `MediaContextResolver` (product matching). Content images and captions still reach the agent through the history (built in 2a).
- `HistoryBuilder` is unchanged: its order notes are empty for a store with no orders. Its labels say «the shop's story»; the agency prompt says they mean the agency's own account. The manager marker is the profile's (`TurnPlan.managerMarker`).
- The silent path returns before the welcome line and before `escalate` (built in 2a). The agency's first-reply note speaks of the agency's welcome line (`ProfileRunner.firstReplyNote`). The welcome line and that note are decided in one place (`TurnRunner.welcomeLine`): a profile with `announceSwitch` sends neither when its store's `style.announceAi` is false (3d).
- **A silent handoff (3e):** the runner flag `silentHandoffs` names handoff reasons that send the contact nothing (the agency's `complaint`). `finish()` drops the agent's text, the welcome line, «що входить», payment details and the announce line; it still escalates live (the chat goes to `human_in_control`, `telegram.notifyHandoff`), leaves demo unpaused and traces a `handoff`. The thread stays unread in Instagram, so a manager sees it there too. Unlike a silent turn it isn't silence: the handoff is the point.
- **The silent check (3f):** a turn whose `ask_team` staged a question waits (`TurnPlan.waiting`, the agency's `waitingFrom`): `AgentService.evaluate` returns no reply whatever the model wrote, keeps the staged effects and doesn't check the text (a handoff still wins). `finish()` commits the question, and a brief or a message to the team from the same turn, and sends nothing, not the welcome line either (it now goes out only with a reply or a handoff); the turn is `silent` with `silentReason: 'waiting_for_team'`. The turn with the team's answer is the agent's first reply, welcome line included; engagement rule 3b (`asked_team`) lets it, and any message while waiting, through without the screen. A question that can't be recorded is `team_question_failed` as before. The team is reminded an hour after the question (`early_reminded_at`), and the question says the contact has had no reply yet.
- **A one-way message to the team (3e):** `tell_team` is committed right after `ask_team`, the same way (live sends, demo returns `committed.teamNotice`, a dry run only traces it; a handoff wins). One that can't be recorded drops the reply and hands off `team_notice_failed`, silent before the agent's first reply like the other commit failures.
- Go-live readiness becomes profile-aware (`onboarding-readiness.service.ts`): an agency needs valid config, Instagram and a connected Telegram chat instead of an in-stock product.

### 3.13 Hybrid mode: every reply approved in Telegram (`modules/reply-drafts/`, stage 6)
- **What:** a fourth operating mode. The agent drafts; the draft's card goes to the store's Telegram chats with «Надіслати», «Переробити», «Не надсилати»; a plain reply to the card is feedback, and the reworked draft comes back for another look; only an approved reply reaches the contact. Plan and choices: [stage-6-plan.md](stage-6-plan.md).
- **A draft is a held turn, committed on approval** (§3.11's approach): the runner stops before committing anything and stores the outcome in `reply_drafts`; `sendDraft` later runs the same `finish()` in live mode, so messages, effects and traces are those of any reply. A turn that sends the contact nothing is committed at once; a handoff is silent.
- **One entry point:** taps and replies only change the draft's row and set the conversation's reply timer; the channel's poller asks what the conversation needs next. Every send and every turn still goes through the conversation's lease.
- **Never sent stale:** approval and the claim for sending both refuse a draft the contact wrote after, in the same UPDATE.
- **Why a mode and not a switch under active:** one control says how the store works; readiness, permissions, `/stop` and the profile switch already reason about modes.

## 4. Files
- **New (API):** `modules/agent/profiles/` (`agent-profile.ts`, `profile-registry.ts`, `shop.profile.ts`, `agency/{agency-config,agency-prompt,agency.tools,agency.guard,agency.profile}.ts`), `modules/leads/` (entity, `lead-brief.service.ts`, controller), `modules/conversations/engagement/engagement.service.ts`, `modules/conversations/catch-up/`, `modules/calendar/` (service, Google client, connect controller), migrations, `scripts/seed/builders/agency-builder.ts`, `scripts/seed-demo-agency.ts`, `scripts/scenarios/demo-agency/`, `scripts/agency-report.ts`.
- **New (admin):** `components/settings/agency/` (built in 2b as a folder of cards, not one file), `pages/LeadsPage.tsx`, `pages/CatchUpPage.tsx`, i18n strings.
- **Changed:** `agent.service.ts` (runTurn uses the plan; `evaluate` learns silence), `agent.types.ts` (effects, handoff reasons, violation kinds), `store-settings.service.ts` (profile, takeover, agency passthrough), `store-config.controller.ts` (validation), `turn-runner.service.ts` (engagement call, silent result, new effect commits, failure-to-silence, committing a stored draft), `instagram.service.ts` (per-store delay, resume time, ownership question), `graph-history.client.ts` (`conversationWith`), `telegram.service.ts` (`notifyLead`, callbacks), `style.guard.ts` (optional cap and rules), `personal-data-scrubber.ts` (briefs, summary), `onboarding-readiness.service.ts`, `scenario-assertions.ts` and `scenario-runner.service.ts` (`silent`, `lead`, `seedHistory`, cleanup), admin `SettingsPage.tsx`, `Layout.tsx`, `TenantDetailPage.tsx`, `packages/shared` enums, `CLAUDE.md`.
- **Reused as is:** the tool loop and guards skeleton, `serialQueue`/`inOrder` for state tools, the order-draft locking pattern, `askTenant` + `onCallback`, `redact.ts`, `handoff_tokens` connect links, `CryptoService`, the comment gate's small-model pattern, the settings section components.

## 5. Testing
- **`demo-agency`:** a fictional agency with fictional prices, zero products.
- **Scenario pack:** price opener; a five-message burst; full brief to `submit_lead`; slot booking; «що входить»; budget mismatch; not offered; job seeker; vendor; team chatter, client approval, emoji (all silent); a manager in the chat, then the contact writes after the pause; a muted contact; human request; lead writes again; injection; an unconfigured price.
- **New assertions:** `silent`, `silentReason`, `lead: { submitted, kind, services, contact, answers }`, `callBooked`. `implicit.answered` accepts silence only when the turn expects it.
- **Prior history without Graph:** `SimulatorScenario.seedHistory` inserts an older conversation with manager messages; the Graph reader sits behind an interface and a fake.
- **Paid simulator runs** are started by the owner, never automatically; each stage in the roadmap lists its commands.

## 6. Risks and assumptions
- **Rule 5 depends on Graph's `user_id` filter,** documented but untested here. If it doesn't work on Instagram Login, existing clients are protected by the never-answer list, the ownership taps collected in learning mode and the screen; I would not go live until the list covers current clients.
- **A manager and the agent in one chat.** After the pause the agent may answer where a manager was active. The prompt rule and the history (it sees the manager's messages) reduce the chance of talking over them; the ownership question removes it for chats the team claims.
- **Google shows an "unverified app" warning** until the OAuth app is verified; fine for one tenant, verification needed before more.
- **A bot echo misread as a manager reply** would pause a live lead and raise a false ownership question. Echo detection is already strict; the verbatim «що входить» message goes through the same sent-id path.
- **The default handoff line promises a quick reply;** where a team answers in hours, the prefilled one should say so honestly.
- **Customer data:** a real tenant's prices, texts and anything learned from its conversations live only in its store config, never in this repo. The agency profile's code and the demo tenant use generic and fictional content.

## 7. Decided for later
- **Ask the human when context is missing.** Instead of handing the chat off, the agent asks the team in Telegram, saves the answer to the store's knowledge for next time, and replies to the customer once it has it. An agency doesn't need instant replies, so a reply can wait for the answer. Changes the handoff rules for `lost_context` and unanswered questions; its own design and PR. **Built in stage 3c (5 Dec 2026):** the tool `ask_team`, the team's one command `/answer` read by one model call, the answer passed on by the agent's next turn, and what it says kept as a fact for that lead or for the whole store (`team_facts`, a list of its own at first; since 8 Dec 2026 a store-wide answer is a numbered line in the agency's notes, so what the agent knows about the agency is in one place); a reminder at 20 hours and the handover at 24 ([stage-3c-plan.md](stage-3c-plan.md), roadmap «3c»). **Silent since stage 3f (6 Dec 2026):** nothing goes to the contact until the team answers ([stage-3f-plan.md](stage-3f-plan.md)).
- Automatic reminders inside the 24-hour window, and a team digest of quiet leads. **Reminders built in stage 7 (13 Dec 2026):** one per conversation, written by the agent (or none when nothing waits on the contact), only before the brief goes to the team, within the store's reminder hours; a draft for the team in hybrid mode ([stage-7-plan.md](stage-7-plan.md), roadmap «7»). The digest is still for later.
- Linking stories and reels to services the way content links to products.
- An agency analytics funnel; rescheduling or cancelling a call by the agent.
- Approve-before-send as a standing operating mode (the catch-up queue is its first use). **Moved up as stage 6, hybrid mode (10 Dec 2026):** TapTap launches with every reply approved, reworked or stopped by the team in Telegram (roadmap «6»).
