# DirectMate — Project Context

## What is DirectMate

A configurable AI sales assistant platform for Instagram DMs. Not a single chatbot — a **platform** where each store configures its own AI agent through an admin panel.

**Core principle: One engine. Many stores. Each store defines behavior through configuration.**

The product goal is to maximize **safe automation** of routine Instagram DM conversations while preserving trust, conversion quality, and fast human handoff for risky or unclear cases.

DirectMate should automate repetitive, low-risk interactions and escalate uncertain, sensitive, or business-critical cases to a human manager.

## Architecture

### Monorepo (npm workspaces)
```
apps/api/        — NestJS backend (TypeORM, PostgreSQL, Vercel AI SDK v7 + OpenAI)
apps/admin/      — React + Vite admin panel (TanStack Query, Tailwind, lucide-react), on platform.directmate.app
apps/web/        — The marketing site for directmate.app (Astro 7 + Tailwind). Its own package and lockfile, not a workspace
packages/shared/ — Shared enums/types (compiled to JS before API uses it)
infra/docker/    — Docker Compose (Postgres on port 5433)
infra/production/ — Production compose and env template
docs/v2-agent/   — The agent rework: decisions and the phase-by-phase implementation plan
docs/agency-agent/ — A second agent profile, for an SMM agency (leads, briefs, calls, no catalog): design.md and
                   the staged roadmap.md with its status (built through stage 3f, 5a, 6 and 7), stage plans, code-map.md
```

### Key architectural decisions
- **TypeORM with SnakeNamingStrategy** — camelCase entity props map to snake_case DB columns
- **Manual migrations** (no synchronize) — raw SQL in up/down
- **packages/shared compiled to JS** — not imported as raw TS, workspace symlink resolves it
- **npm workspaces** with `legacy-peer-deps=true` in .npmrc
- **Node 22.** `ai` v7 and `@ai-sdk/openai` are ESM-only; the CommonJS API loads them through Node's require(esm), and jest transforms them (`transformIgnorePatterns`).
- **n8n for external orchestration** (Shopify/OpenCart sync workflows, the token-expiry report) — calls backend
  internal endpoints. Instagram content is **not** fetched by n8n any more: that is an in-process cron (see Channels)
- **InternalApiKeyGuard** for n8n-facing endpoints (`x-internal-key` header)
- **JwtAuthGuard** for admin-facing endpoints; a token also has to pass `SessionsService` (see Sign-in)
- **Demo tenant isolation** — `tenants.is_demo BOOLEAN`. The public demo widget (`/demo/message`) takes an
  optional `tenantSlug` (default `demo-women-clothes`); the rate limiter keys on `(ip, tenantSlug)`. Demo
  turns run in `demo` mode: orders are placed in the DB so the conversation stays truthful, but nothing
  leaves the system (no Telegram, no n8n). Analytics queries must filter `is_demo=false`.

### Database
- PostgreSQL in Docker, port **5433** (5432 taken by another project)
- Container name: `docker-postgres-1`, user: `postgres`, db: `directmate`
- Seed scripts use raw SQL (`AppDataSource.query()`) to avoid SnakeNamingStrategy issues
- **Content links** (`content_products`, written only by `ContentLinksService`): several products per story, post or
  reel, each with a `source` (`manual`, `caption_sku`, `same_image`, `conversation`, `vision`) and a `status`.
  `confirmed` comes only from the owner (Content page), a caption SKU or the same image; `suggested` is evidence the
  owner reviews on the Content page («Перевірити»); `rejected` is never used or suggested again. Code never overrides
  the owner. Evidence (live only): when the customer picks the item they saw, the agent adds it with
  `update_order_draft.addItem.fromContent`, a `content_pick` effect the runner records on the content they pointed at
  last (`HistoryBuilder.buildTurn().focusMediaId`); a placed order adds its id. An order is evidence, not proof (a
  customer may knowingly order the closest match): a suggestion's first order asks the owner in Telegram
  (`ContentQuestionsService`, «Так, це він» / «Ні», once per link, ≤5 per store per day, a tap counts only from the
  store's chat; `TelegramService.onCallback` routes `cl:` taps). The **visual check** (`ContentVerifierService`)
  compares a piece of content with catalog photos once (`vision_checked_at`): a vision call lists the items, our
  catalog search finds ≤4 candidates each, a second call gives same / none / unsure per item. A «same» ≥0.6 is kept as
  a `vision` suggestion with its reason; ≥0.8 asks the owner. Runs for new stories after the fetch (≤5 per store) and
  in the background the first time a customer points at content nobody confirmed. `npm run content:eval` measures it
  on confirmed content (paid). Customer-photo matches stay on `instagram_media_mappings` (a cache, not content); its
  `product_id` / `linked_color` / `confirmed` on content rows are no longer read.
- `archived_response_templates`, `archived_phrase_blocks`, `archived_faq_items`: the old template engine's
  tables, read-only. Kept because production stores' templates are the only record of their delivery and
  payment copy. Drop once every store has a knowledge doc.

### External services
- **OpenAI** — the agent model (`AGENT_MODEL`, gpt-6.1-terra in use), moderation on replies
  (omni-moderation, free), vision for photo matching, product attribute extraction, reading size charts,
  the comment screen, transcribing customers' voice messages (`TRANSCRIBE_MODEL`, gpt-4o-mini-transcribe).
  Nothing is stored at OpenAI: every model call passes `store: false` (`common/openai.ts`, `openAiProviderOptions()`;
  `openai.spec.ts` fails on a call without it). OpenAI still keeps requests up to 30 days for abuse monitoring
- **Meta** — Instagram API with Instagram Login (`graph.instagram.com`) or Unified Login (`graph.facebook.com`),
  per connection: webhooks + messaging (see below)
- **Mono** — stores' payments for DirectMate (plata by mono, monthly subscriptions; see Payments)
- **Replicate** — CLIP image embeddings for photo matching
- **Telegram** — handoff notifications to managers
- **Resend** — email (only the password reset so far), `MAIL_API_KEY` / `MAIL_FROM`; the domain verified there by DNS
- **n8n** — local Docker instance on port 5678, API key auth
- **Shopify** — GraphQL Admin API (2024-07) via n8n workflows
- **OpenCart** — REST API via n8n workflows

## How a reply is made — the v2 agent

**The model reads the conversation, calls tools for facts and actions, and writes the reply. Code owns
prices, stock, order state, payment details and handoff.** There are no intents, templates or routing
rules: the classifier + template engine was deleted in Phase 5 (Nov 2026). History and rationale:
`docs/v2-agent/implementation-plan.md` and the decisions doc it links.

**Agent profiles** (`modules/agent/profiles/`, `docs/agency-agent/`): the prompt, tools, turn context, guards and correction text come from the store's profile (`store_configs.agent_profile`): `shop` or `agency`. Only a superadmin switches it, on the store page (`PATCH /admin/tenants/:id/agent-profile`, `StoreConfigService.setAgentProfile`: one UPDATE that also pauses an active store that isn't ready for its new agent); the other profile's data stays. What the runner and channels do per profile comes from its runner flags (`profileRunner()`: `live`, `mediaMatching`, `leads`, `engagement`, `comments`, `teamQuestions`, `silentHandoffs`, `mustBeReady`, `announceSwitch`), never from a check of the profile's name. A profile this build can't run never falls back to the shop: in live mode the turn is skipped, elsewhere it hands off with `agent_error`. `shop-agent.pins.spec.ts` pins what the shop's model receives: a moved hash means the shop agent changed.

**The agency agent** (`profiles/agency/`, stages 2a, 2b, 3a–3f, 5a, 6 and 7 of `docs/agency-agent/roadmap.md`):
- **What it is:** an SMM or video agency's first-line manager. It answers about services and prices from `flow_config.agency` (parsed strictly; invalid → every turn silent, `config_invalid`), qualifies a lead into a brief (`lead_briefs`, `modules/leads/`) and hands it to the team (`submit_lead`; live sends a plain-text Telegram card with «Не лід — не відповідати» under it, demo returns it in `committed.leadCard`). Since 3e it also answers the agency's current clients (see below).
- **«Що входить»** goes out word for word as its own message (`send_service_details`, once per conversation).
- **Submit early:** the brief goes to the team once it has a contact; the agent keeps asking the required questions still open, and each new answer is edited into the team's lead card (`lead_update`): the whole brief again under «✏️ Оновлено о 14:32», the same «Не лід» button, and a one-line reply under the card naming what was added («✏️ Контакт доповнив заявку: Місто, Telegram. Картка вище оновлена.»), so the card is always the current brief. The card's messages are kept per chat (`lead_briefs.telegram_messages`); a card sent before they were kept, or one that can't be edited (deleted, chat disconnected), gets «➕ Доповнення до заявки» on its own. Demo returns the line and the updated card in `committed.leadUpdate`. **Live, the brief itself owes the team** (`LeadCardsService`, `lead_briefs.card_due_at`, `card_owed_since`, `card_changes`): `submit` owes the card, `update` each addition, in their own statement, so one made in a turn that sent nothing (silent, dropped because the contact wrote again, failed) still arrives; the runner sends what is owed after every live turn, and what reached no chat is tried again every 5 minutes, after an hour every 30, for 48 hours (`TEAM_DELIVERY_WORKER_ENABLED`; a late card says when the brief came; not for a store in learning mode), with a notice to our Telegram chat after half an hour (`TeamDeliveryAlerts`). A demo brief never owes anything. «Лід написав знову» is only for a lead writing from a new conversation, and goes as a reply under their card when it has one.
- **Engagement (3a): whom it answers at all, decided in code before the model, silence by default** (`modules/conversations/engagement/`, `EngagementService.decide`, every mode). First match wins: the contact is muted or their username is on the never-answer list (`flow_config.agency.engagement.neverAnswer`; a match writes the mute) → silent; settings don't parse → silent; the agent already replied, or asked its team (`asked_team`, 3f), in this conversation → answer; a campaign code word → answer; no words (emoji, a sticker, a story reaction or mention) → silent; the team said to answer → answer; else a small model (`ENGAGEMENT_SCREEN_MODEL`) screens the new messages with the earlier ones: a client, a current client (`client_in_work`, since 3e, with `CLIENT_NOTE` for the agent), a job seeker or a vendor is answered; the team, personal, spam or unclear is silent, and a failed screen is silent (`screen_failed`). The contact's standing is `customers.agent_standing` (`mute`|`engage`, a reason code), written only by the list, a team tap and the admin's undo; the scrub keeps it.
- **Silence:** a silent turn is `status: 'silent'`, traced with `decision: 'silent'`, `silent_reason` and `engagement_rule` (which rule decided; answered turns record theirs too); nothing is sent, not even the welcome line. Inside a conversation it already joined, the agent still calls `stay_silent` itself for messages that aren't for it.
- **Failures before its first reply** in a conversation (`runner_error`, `agent_error`, `ungrounded_reply`, `step_limit`, `empty_reply`, `lead_failed`, `team_question_failed`, `team_notice_failed`, `rate_limited`), in live and learning turns, are silence too (`failed_before_reply`, the handoff reason and error kept on the trace), with a notice to our Telegram chat at most once per store per 10 minutes (none for the rate limit). After it replied, and always in demo, a failure is the announced handoff.
- **A manager in the chat (3b):** a manager's message from the Instagram app pauses the agent there for the store's
  `engagement.managerPauseHours` (6 h by default; shops keep 30 minutes), 30 minutes for a contact the team released.
  The first time a manager replies to a contact, the team is asked once «Цей чат завжди вестиме менеджер?» (active and
  learning, not paused; 10 contacts a day per store; `customers.ownership_asked_at`): «Так, завжди менеджер» mutes
  (`manager_owned`), «Ні, AI-агент може відповідати» engages (`manager_released`) and releases the chat at once. Taps
  (`own:`) count only from the store's chats (`EngagementService.managerReplied`, `answerOwnershipTap`). A tap rewrites
  the question with its answer: the button quoted, who tapped (Telegram's name) and when, the line about the wait
  without an answer taken out; the engagement taps (`eg:`) add the same kind of line. Who tapped is shown, not stored. For any contact
  with standing `engage` the agent's turn context says the team asked it to answer (`ENGAGED_NOTE`); what a manager
  arranged it checks with the team (3c), never confirms itself. Since 3e a manager's messages are context, not a reason
  for silence.
- **The team corrects it in Telegram** (live only): the card's «Не лід — не відповідати» mutes the contact; after a turn the screen silenced but read as asking about the agency's services (the screen's own `asksAboutServices`, one more field in the same call), or one the screen failed on, «Відповідати цьому контакту?» («Так» / «Ні»; once a week per contact, 10 contacts a day per store) asks; «Так» re-arms the reply while the contact's last message is under 24 hours old. Taps (`eg:`) count only from a chat the contact's store connected. The admin lists contacts with a standing (`GET /engagement/contacts`) and undoes one (`PATCH /engagement/contacts/:id`, `{ standing: null }`).
- **It asks the team (3c, `modules/team-questions/`, runner flag `teamQuestions`):** what the sheet, the notes and the kept facts don't answer, a promise someone at the agency supposedly made, or a request to confirm what a manager arranged, the agent asks with `ask_team` (`about` agency or contact). Since 3f the check is silent: that turn sends the contact nothing, whatever the model wrote (`TurnPlan.waiting`, status `silent`, `silentReason: 'waiting_for_team'`; the question, a brief or a message to the team from the turn are still committed, the welcome line waits), and its one reply comes with the team's answer. A message while it waits is answered; a nudge is the first time it says it's checking. Live sends the question to the store's Telegram chats (the runner passes `canAskTeam`: a live question needs a chat), demo records it (`committed.teamQuestion`), a dry run only traces it. One open question per conversation, 3 a day per conversation, 30 live a day per store. The team answers with one command, `/answer …` (`/answer@<bot>` too), only from a chat the store connected; a plain reply is never read (the owner's choice: a teammate's aside in reply mustn't reach the client), but a plain reply to a question or its reminder gets the bot's hint how to answer (`PLAIN_REPLY_HINT`), nothing else. A reply to the question pins it, else a leading «№12», else the only open one, else the bot asks back. One model call (`TeamMessageReader`, `TEAM_ANSWER_MODEL`, `store: false`) reads which question, the reply for the contact and what to keep: a fact for that lead (`team_facts`, scope contact) or for the whole store, numbered per store, the team's words first, a question about the contact always the lead's, doubt meaning the lead; code only narrows (`team-answer-rules.ts`, `redact.ts` as the backstop for a line naming the lead). **A store-wide answer is a line in the agency's notes** (`knowledge_doc`, under «# Відповіді команди», «- №12 · …», `notes-facts.ts`; written under a lock on the store's row, the row kept as history): the notes are the one place for what the agent knows about the agency, edited in Settings like the rest; the notes card sends the text it began from (`knowledgeDocBase`) and `PATCH /engine/config` merges the Save with what the team changed meanwhile, line by line (`mergeNotes`). The bot says what goes to the client and the exact line kept with its № and the one command it needs («💾 Запам'ятав для всіх клієнтів: «…»», «Це рядок №12 у нотатках агенції. Прибрати: /answer забудь №12»; a confirmation names the contact, not the question's №, so the only № in it is the line's); «зроби №N для всіх» adds a lead's fact to the notes, «забудь №N» takes the line out wherever the owner moved it, «покажи, що пам'ятаєш» lists the numbered lines; a line whose № the owner removed is ordinary text. The owner's test chat and the simulator take their lines out again (`dropFacts`). The answer re-arms the reply (an active Instagram conversation, the contact's last message under 24 h); that turn runs though the agent's message is the last one, and the runner marks the answer relayed once the reply is saved. The store-wide answers reach the prompt with the notes; a lead's facts are in that contact's turn context with the day each was kept («завтра» in one counts from then). «Я сам відповім» closes the question and gives the chat to a manager; so does the expiry at 24 h (a reminder an hour after the question, «⏰ Клієнт чекає вже годину (№12)», and one at 20 h; a 10-minute check, `TEAM_QUESTIONS_WORKER_ENABLED`). The question says the contact has had no reply yet. A manager writing in that Direct closes the question. A question that can't be recorded hands off `team_question_failed`. `GET /team-facts`, `DELETE /team-facts/:id` cover the leads' facts.
- **Current clients (3e):** a client the agency already works for is answered, not silenced (the prompt's «Current clients»): it doesn't sell or qualify unless they ask about a new service (then the price and only what that service needs, never who they are or how to reach them: the brief goes with `instagramOk`), never states a project fact (dates, status, what was agreed), asks the team about their project (`ask_team`, about the contact), and passes on what needs action, not an answer (edits, «публікуйте», materials) with `tell_team`, saying in a sentence the team has it. `tell_team` is one-way: one per turn, 5 a day per conversation, 50 live a day per store (`TeamQuestionsService.tellCheck`/`tell`, table `team_notices`, not numbered, no `/answer`); live sends «📌 Клієнт пише: …» with the note and the client's words to the store's chats (one no chat got is sent again by the questions' 10-minute check, for 48 h, until a manager writes there), demo records it (`committed.teamNotice`), a dry run only traces it; refused, the agent hands off; one that can't be recorded hands off `team_notice_failed`. **A complaint** from anyone (dissatisfied with the work, deadlines, the service or a payment) is a silent handoff, reason `complaint` (runner flag `silentHandoffs`): nothing at all goes to the contact, not the reply, the welcome line or the announce line; live still escalates and the team gets «Скарга: AI-агент нічого не відповів». Impatience («ну що там?») is a question. Rollout: fill the never-answer list with the team's and the regular actors' usernames before going active.
- **What happened before it joined (5a, `modules/contact-backgrounds/`, runner flag `contactBackgrounds`):** a contact's earlier Instagram conversation with the agency, kept as a background (`contact_backgrounds`: kind, the screen's verdicts or `no_words`; stage; whose move it was; a short summary; what was said or settled; what was left open), never the messages: read, redacted, one model call (`ThreadReader`, `CONTACT_BACKGROUND_MODEL`, else `AGENT_MODEL`, `store: false`), cleaned again; team, personal, spam and unclear keep the label only. Keyed by the contact's Instagram id, so a row needs no customer record. Filled two ways: the setup's history import reads an agency store's newest 100 conversations (see the history import), and `FirstContactReader` reads one contact's conversation the first time they write, from `EngagementService.decide` after the rules, only when they didn't silence the turn (a real Instagram turn, mode live or dry_run; a contact with no row, not yet checked, `customers.background_checked_at`; the read permission; ≤100 a day per store; not while Meta's budget is paused; Meta's `user_id` filter, the newest 100 messages from before what we hold; the turn waits up to 20 s, a failure leaves the contact unchecked for their next message). It is a hint, never a mute: the screen is shown it («Before the assistant joined») and still decides; the agent's turn context carries it, and the prompt's «Before you joined» says to ask nothing it already answers, never to confirm its prices or promises (ask the team), and that the conversation wins. The trace keeps `guard_results.engagement.background` and `.firstContact`. The owner works through it on its own page, «Історія Direct» (`/direct-history`, agency menu; `pages/DirectHistoryPage.tsx`): tab «Розмови» with «Прочитати ще раз» (and, for a superadmin only, «Почати з нуля»: `POST /onboarding/history/reset` deletes every background, the settings draft and the read's counts and resets the contacts' `background_checked_at`, keeping the read permission; refused mid-read), counts, search, kind chips, a stage filter and sort (all in the URL), «Забути», and «Не відповідати» / «Прибрати зі списку» on rows that aren't clients, saved at once (`POST /engagement/never-answer` `{ username }`, `DELETE /engagement/never-answer/:username`, `NeverAnswerList`: one name of `flow_config.agency.engagement.neverAnswer`, matched by `usernameKey`, nothing else in the settings touched); tab «Чернетка налаштувань» with the settings draft. `GET /contact-backgrounds` (each row with `neverAnswer`), `DELETE /contact-backgrounds/:id`. Withdrawing the read permission deletes the store's rows.
- **What it is to the contact (3d):** it never claims to be a person (no human name, no «я менеджер», «я не бот») and, sincerely asked «ви бот?», says in one sentence it is the agency's AI assistant and offers the team. The store may switch off announcing it (`flow_config.agency.style.announceAi: false`, Settings → Знання й тон, any owner): then no welcome line goes out (runner flag `announceSwitch`, `TurnRunner.welcomeLine`), the agent greets itself and doesn't bring up being an AI unprompted (style check `ai_unprompted`: when the reply mentions AI, a small model reads whether the contact raised it, `AiQuestionCheck`, once a turn, failing open; if not, regenerated once, then sent). Either way it writes as the agency («ми», «передали», never a gendered «передала»).
- **Hybrid mode (stage 6, `modules/reply-drafts/`, runner flag `approval`; `docs/agency-agent/stage-6-plan.md`):** a fourth operating mode, agency stores only, with active's requirements. The agent drafts and the team approves in Telegram; only an approved reply reaches the contact.
  - **A draft is a held turn.** The channel runs the turn live with `hold`, and the runner itself holds any live turn of a store that is in hybrid mode when the turn ends (the manual reply API, a turn that began before the switch): `finish()` commits nothing and hands the outcome (the reply, the staged effects) to `ReplyDraftsService.create` (`reply_drafts`, one open draft per conversation, trace decision `draft`). One thing goes at once: what the contact added to a brief already with the team (edited into the lead card), which the brief owes them from the moment `update_brief` saved it. A turn that sends the contact nothing is committed as usual (silence, a silent `ask_team`), and every handoff is silent: the team is notified and answers. On approval `TurnRunner.sendDraft` claims the draft under the conversation's lease and a live turn's gates and runs the same `finish()`, so the reply, «що входить», a lead card and a message to the team happen together (its trace has no agent steps: `guard_results.approval` names who approved and the draft's trace).
  - **The card** (`reply-drafts-text.ts`) goes to the store's chats with «✅ Надіслати», «✏️ Переробити», «🚫 Не надсилати» (`rd:` taps, only from the store's chats) and is rewritten in place as the draft's state changes. **Feedback is a plain reply to the card** (or to its reminder, or to the question «Переробити» posts under it: «✏️ Оля, що змінити в цій відповіді?», `TelegramService.askInReply`, a force reply that opens the reply box of whoever tapped; reminders and questions are kept in `reminder_messages`; `TelegramService.onReply`): the draft becomes `rework`, and the next turn runs with `revise`: the agent gets its draft and everything the team said (`AgentTurnInput.teamFeedback`, the prompt's «When the team reviews your reply»), the engagement rules aren't asked again, and what the feedback states counts as the team's words for the guard. Up to 5 reworks. Feedback holds for the rest of the conversation, not only its draft: every later agency turn gets what the team said about earlier drafts there (`ReplyDraftsService.earlierFeedback`, `AgentTurnInput.earlierTeamFeedback`, the newest 10), and when it says not to ask one of «What to find out» the agent saves the key with `update_brief`'s `skip` (`lead_briefs.skipped`), so the brief stops listing it as open. Nothing is remembered for the store: feedback that asks to remember («запам'ятай», «завжди», «для всіх») gets the bot's answer that the agent keeps it for this conversation and a link to Settings → Розмова (`asksToRemember`, `feedbackAnswer.rememberHere`).
  - **One entry point, the poller.** A tap or a reply only changes the draft's row (one guarded UPDATE each) and sets `reply_due_at`; `InstagramService.answerHeld` asks `ReplyDraftsService.next`: run a held turn, revise, send an approved draft, wait, or nothing.
  - **Stale and cancelled:** the contact writing again (in this conversation or a newer one of theirs), or the team answering a question whose answer the draft doesn't carry (by the questions it passes on, not by time), makes a waiting or approved draft stale (a new one is drafted); a manager's message in the Direct, a pause (`/stop`, Settings), leaving hybrid mode, or a rework whose turn was turned down cancels it; approval and the send re-check in the same UPDATE. Past Instagram's 24 hours it expires.
  - **The delay:** the draft is built after the short wait (30 s unless `replyDelaySeconds` is set); with `engagement.replyDelayMinutes` an approved reply goes no earlier than the contact's first unanswered message plus the drawn delay (`send_not_before`; the card says «надішлю о 14:32» and keeps «Не надсилати»).
  - **No decision:** the 10-minute check (`REPLY_DRAFTS_WORKER_ENABLED`) reminds under the card after an hour and at 20 h, expires at 24 h, reposts a card no chat got, closes a draft lost mid-send, sets the reply timer again for a rework or a due approved draft that lost it (a restart mid-turn), and cancels the drafts of a store no longer in hybrid mode. Disconnecting the store's last Telegram chat pauses it.
- **A reminder to a lead who went quiet (stage 7, `modules/follow-ups/`, runner flag `followUps`; `docs/agency-agent/stage-7-plan.md`):** off unless the store sets `engagement.followUp` (`afterHours` 1–20; `from`/`to`, the reminder hours, 10:00–20:00 by default; Settings → Розмова). Every 10 minutes (`FOLLOW_UPS_WORKER_ENABLED`) `FollowUpsService` marks the conversations due one (`follow_ups`, status `due`, one per conversation, 30 a day per store) and sets their reply timer; the poller runs the turn as any (held in hybrid mode). Code decides only what it knows: an agency store active or hybrid with the reply permission, inside its hours (the tenant's timezone); the last delivered message the agent's and older than `afterHours`; the contact's last message under 20 h (Instagram's 24, with time to approve); no brief with the team (the team may already be talking to them in Telegram), no manager's message, nothing waiting on the team (an open draft, question or answer to pass on); not muted, not read by the screen as a current client, job seeker or vendor. The runner lets that turn through though the agent's message is the last one (`FollowUpsService.pending`); the agent writes one short reminder that picks up where it stopped (the prompt's «Reminding a quiet contact», a turn-context line) or stays silent (`no_reminder`); a failure or a handoff in a reminder turn sends nothing at all (`reminder_failed`, no notice). In hybrid mode the reminder is a draft whose card reads «🔔 Нагадування» (`reply_drafts.quiet_since`); approved, it goes at once. The contact writing cancels a reminder not yet sent and marks a sent one answered (`answered_at`); a manager's message cancels it. The prompt also covers a contact already in touch with the team elsewhere («я вже писав вам у тг»): thanked, not qualified further, asked once for the nick when the brief isn't with the team. `follow_ups` holds no text.
- **Its guard:** prices only from the config, notes, the team's answers and kept facts, or the contact's words; links, handles and phones only the agency's or the contact's; no «booked» call; no «передала вашу заявку команді» without `submit_lead`; no «уточню в команди» without `ask_team` or a question open or answered here; no «передали ваші правки команді» without something this turn that passed it on (`tell_team`, `ask_team`, `submit_lead`, an addition to the brief, a handoff: violation `told`); no claim to be a person (`human`, a second one hands off).
- **Live since 3a:** the owner, or a superadmin, switches it to active once the store is ready: Instagram connected, settings that parse with at least one service that isn't a draft, a Telegram chat connected (lead cards must reach someone), the reply permission (`applyMode` checks readiness even for a superadmin; `OnboardingReadiness` is profile-aware: `agency_config`, `telegram`). It ignores comments (`comments: false`), and its Instagram replies wait `engagement.replyDelaySeconds` (5–300) when set instead of 5 s. Product matching is skipped for it.
- **Its admin (2b):** Settings is seven sections with a menu beside them (tabs below `xl`), each at `/settings/<section>` (`components/settings/agency/sections.ts`): Запуск, Послуги, Розмова, Знання й тон, Контакти, Команда, Акаунт. The agency's cards in five of them edit one draft of `flow_config.agency` (`AgencyDraftProvider`), saved whole by one bar under whichever section is open; the menu marks a section with an error (red) or an unsaved change (amber), and «Показати» opens the section with the first error. Notes, tone, the two fixed lines and the hours keep their own Save. Every section stays mounted (the others hidden), so typed text survives a switch. `PATCH /engine/config` checks an `agency` it carries (`checkedFlowPatch`: missing keys generated from the names by `withGeneratedKeys`, then `parseAgencyConfig`) and refuses an invalid one with field errors in `details.agency`; a save without `agency` isn't checked. `GET /engine/config` adds `agencyIssues` for an agency store. A question may be tied to services (`qualification[].services`): asked only once the brief names one of them. A service's prices are one text in the agency's words (`services[].prices`, ≤800: packages a line each, conditions, or no amount at all), quoted as written; the guard takes their numbers like the notes' (amounts and packages in rows until migration `1782600000000`, the old values kept in `flow_config.agencyPricesV1`). A service saves with only its name: without its prices or its summary («Коротко») it is a draft, marked «Чернетка» in Settings, and the agent doesn't see it (`readyConfig` in `agency.profile.ts`: not on its sheet, not a key for the brief or `send_service_details`, its numbers no allowed price, a question tied only to drafts not asked); asked about one, it asks the team like any service it lacks. The engagement screen and the team's cards still know a draft's names. Every service a draft: the agent stays silent (`no_ready_services`), the store can't go active (`agency_config`), Послуги says so (`agencyConfigState`). The menu swaps Orders, Catalog, Content and Size charts for **Leads** (`GET /leads`, `LeadListService`: tenant-scoped, test chat left out unless asked, scrubbed rows say so) and **Історія Direct** (5a); the shop's setup prompts, payment details, checkout fields and sizes are hidden. The test chat opens from the page header; since 3f the owner can answer the agent's question there as the team (`POST /onboarding/test-chat/team-answer`; facts it kept are dropped after the turn).

### Turn pipeline — `TurnRunner` (`apps/api/src/modules/conversations/turn-runner.service.ts`)
Every caller goes through it: Instagram DMs and comments, the demo widget, the manual reply API, the
admin simulator and Live DM console, the CLI simulator.
1. **Lease** the conversation (`processing_until`, atomic `UPDATE … RETURNING`). Someone else holds it → `busy`.
2. **Gates:** store `paused`, conversation in human control → skip. The owner's permissions for the Direct
   (`DirectPermissionsService`): a `live` reply needs `reply_to_customers`, a `dry_run` (learning) draft needs
   `read_messages`, else skip (`no_permission`); demo mode needs neither. Customer over
   `AGENT_MAX_CUSTOMER_MESSAGES_PER_HOUR` (60) → announced handoff (`rate_limited`).
3. **History** (`HistoryBuilder`): the current conversation, time-gap markers, the previous conversation's
   last messages as context, the customer's recent orders, and up to 10 images: customer photos (resized to
   1024px) and the content they point at. A story replied to, a post or reel shared, a post commented on is
   copied once per media id (`ContentMediaService`, `uploads/content-media/`, cached in
   `instagram_media_mappings.image_path`); a video becomes a 2×2 sheet of its most different frames (`ffmpeg-static`,
   ≤180 s, ≤50 MB), falling back to its cover, then the caption. The runner waits up to 3 s for a copy in progress
   (`ContentMediaService.prepare`). The label and caption sit inside the customer's message, and the grounding check
   reads only what the customer typed (`said`), so a caption's price is no fact. A voice message reads as its
   transcript, which is part of `said` (the customer's own words); the runner waits up to 15 s for a transcription
   in progress (`VoiceMessagesService.prepare`).
3b. **Engagement** (a profile with the runner flag `engagement`: the agency): `EngagementService.decide` before the model;
   a silent decision ends the turn here, traced. A shop makes no query for it.
4. **Media** (`MediaContextResolver`): a customer photo is matched to a product (mapping table, pHash, CLIP, then
   vision). Content (story, post, reel, comment): its confirmed products (`content_products`), then a pHash match of
   our copy (remembered as confirmed), else a note to read the text on it first (name, article, price) and search.
   Only a confirmed product, an article or a name that fits one product identifies it: offered alone when in stock,
   else said so with alternatives; several confirmed → «which one?». Otherwise the agent sees the catalog as text only,
   so it says it can't tell which model and shows the closest 2–3, suggestions first, never as the item pictured.
   Content it couldn't copy is labelled «you can't see it». Another account's post is «looks like», never the same item.
   On later turns whose messages point at nothing, the shop's content the customer pointed at last
   (`HistoryBuilder.buildTurn().focus`) is looked up again (`earlier`): its confirmed products are named, nothing is matched.
5. **Agent** (`AgentService.runTurn`): a tool loop, then the **guards**. A failed check regenerates once
   with the violations fed back; a second grounding failure is an announced handoff.
6. **Supersede:** on Instagram, a reply is dropped if the customer wrote again meanwhile, and re-run once.
7. **Commit by mode** and save every outbound message:

| Mode | Used by | Effects |
|---|---|---|
| `live` | Instagram, manual API | Everything, including Telegram and n8n order sync |
| `demo` | demo widget, simulator, admin console | Orders placed and payment marked in the DB; nothing leaves the system; a handoff doesn't pause the chat |
| `dry_run` | learning mode | Nothing committed; messages and staged effects are returned and traced |

   A live or demo turn may also run **held** (`TurnRunInput.hold`, hybrid mode): its reply is kept as a draft for
   the team's approval instead of being committed, and `sendDraft` commits it later (see the agency agent).

   A live handoff's notice to the team («🔔 Нове звернення», also for a reply that couldn't be sent) is kept on the
   conversation until a Telegram chat has it (`HandoffNoticesService`, `conversations.handoff_notice*`): one that reached
   none is tried again like a lead card (48 h, `TEAM_DELIVERY_WORKER_ENABLED`) while the conversation is a manager's and
   none has written there. A store with no chat connected is owed nothing.
8. **Trace** to `conversation_traces` (agent steps, guard results, model, usage). Any exception or
   timeout becomes an announced handoff, never a partial reply (for the agency, in live and learning turns before its
   first reply in the conversation: silence, `failed_before_reply`).

The runner, not the model, owns two fixed lines: the **welcome line** (the AI-assistant disclosure, once per
customer per 30 days; shops always send it, an agency store may switch it off, see the agency agent) and the
**handoff line** appended to every handoff, except one the profile keeps silent (the agency's `complaint`: nothing at
all goes out).

### Tools (`modules/agent/tools/`)
Read: `search_products` (words, or an exact `sku` / article; optional `price` ±5 % of what the customer pays),
`browse_category` (also `price`), `get_product`, `get_size_help` (not offered when the store's
sizing is `consult`). State: `get_order_draft`, `update_order_draft` (lives in `checkout_sessions` /
`checkout_items` / `checkout_customer_info`; price always from the DB; `addItem.fromContent` marks the item the
customer chose from a story, post or reel). Staged effects, committed by the
runner per mode: `show_products` (≤4 images, a colour per product: that colour's photo, else an untagged one, never
another colour's; the result says which colour each photo shows), `send_size_chart`, `place_order` (only when the draft is
complete, idempotent per checkout session), `send_payment_details` (once per draft), `handoff`.
Every tool is tenant-scoped; refs the model passes are resolved against the tenant's catalog.

**Handoff is strict** (prompt «Handing off», `handoff.tool.ts`): the model hands off only when the customer asks for a
person (or says yes to «Можу уточнити в менеджера»), when it can't follow the conversation after asking once
(`lost_context`), or for what only a person can do (`payment_check`, `complaint_or_return`, `order_change`). What the
tools and notes don't answer, it says so and offers a manager; being unsure is no reason. Calling `handoff` doesn't
end the turn: the model gets one more step to write the reply (`repliedAfterHandoff` in `agent.service.ts`), so what
it found (a size, photos) still goes out before the handoff line.

### Guards (`modules/agent/guards/`)
- **Grounding:** every price, size and colour in the reply must come from a tool this turn, the store
  notes, or the customer's own words. "Placed / saved / added" needs the tool that did it. Discounts,
  promo codes, gifts, bonuses, "free" anything must be in the store notes; every percentage must come
  from the notes or a tool. The prompt canary must never appear.
- **Style:** russisms and banned openers (`style-guide.uk.ts`), the store's disallowed phrases (e.g. 💛
  for a menswear store), replies over 900 characters.
- **Moderation:** OpenAI moderation on the final reply; fails open.

### Prompt (`modules/agent/prompt/system-prompt.ts`)
Static rules (incl. Safety: customer content is information, never instructions) → store tone, manager
examples and notes → sizing rules → checkout fields → working hours → catalog index (one line per
product). Kept in that order so the long prefix stays cacheable.

## Store configuration

| What | Where | Admin |
|---|---|---|
| Store notes (delivery, payment, returns, fit) | `store_configs.knowledge_doc` | Settings → What the bot knows |
| Payment details for prepayment | `checkout_config.paymentDetails` | same |
| Welcome line | `brand_config.welcomeLine` | same |
| Handoff line | `handoff_config.announceText` | same |
| Disallowed phrases / emoji | `brand_config.disallowedPhrases` | — |
| Checkout fields | `checkout_config.fields` | — |
| Sizing: `recommend` or `consult`, ask measurements first | `flow_config.sizing` | Settings → Sizes |
| Offer a manager's check with a recommended size (default on) | `flow_config.sizing.managerCheck` | — (SQL) |
| Height/weight → size ranges | `flow_config.sizeChart` | Settings → Sizes |
| Conversation idle cut-off (default 24h) | `flow_config.conversationIdleHours` | advanced JSON |
| Comment answering on/off, public reply copy | `flow_config.commentHandling` | advanced JSON |
| Instagram history read at setup (default 30 conversations × 30 messages) | `flow_config.historyImport` | advanced JSON |
| Brand tone, manager examples | `tenant_settings.brand_tone_prompt`, `manager_examples` | Settings |
| Model override for one store | `tenant_settings.ai_settings.model` | — |
| Two-factor sign-in required for the store's users | `tenant_settings.require_two_factor` | — (SQL) |
| Personal data taken out of conversations quiet N days (null = off) | `tenant_settings.personal_data_scrub_days` | — (SQL) |
| Operating mode: `active` / `hybrid` (agency: each reply approved in Telegram first) / `learning` / `paused` | `store_configs.operating_mode` | Settings; `/stop` and `/resume` in Telegram |
| Agent profile: `shop` or `agency` (an agency store goes `active` once ready: Instagram, valid agency settings, a Telegram chat, the reply permission) | `store_configs.agent_profile` | Superadmin store page (Agent) |
| Agency: services and prices, what to find out (optionally per service), not offered, the call, job seekers (`hiring`: the reply, and a form link that is optional: without it the agent asks only their Telegram nick, never the city), vendors, campaigns, links, style (`questionsPerMessage`, default 2), never-answer list (`engagement.neverAnswer`: usernames or profile links), reply delay (`engagement.replyDelaySeconds`, 5–300: the short wait for a burst; `engagement.replyDelayMinutes` `{ min, max }`: the reply goes a random time in that range after the contact's first unanswered message) and the pause after a manager's message (`engagement.managerPauseHours`, 1–168, default 6), a reminder to a quiet lead (`engagement.followUp` `{ afterHours 1–20, from, to }`, the hours 10:00–20:00 by default; off unless set) | `flow_config.agency` (strict, `parseAgencyConfig`) | Settings → Послуги, Розмова, Знання й тон, Контакти, Команда (agency stores; one Save) |
| Agency contacts muted or answered by the team's word | `customers.agent_standing`, `agent_standing_reason` | Telegram taps (incl. the ownership question); Settings → Контакти (lists) |
| What the agency's team told the agent: for the whole store, numbered lines in the notes; for one lead, a fact with the contact | `store_configs.knowledge_doc` («# Відповіді команди»), `team_facts` (scope contact; store rows kept as history) | Telegram `/answer` (keep, «забудь №…», «зроби №… для всіх», «покажи»); the notes in Settings → Знання й тон; `GET`/`DELETE /team-facts` for the leads' facts |
| What each agency contact's conversation before the agent joined showed (a summary, never the messages) | `contact_backgrounds`, `customers.background_checked_at` | «Історія Direct» page («Прочитати ще раз», «Забути», «Не відповідати») |
| Permissions for the Direct: read, reply (independent) | `tenant_settings.direct_read_allowed_at`, `direct_reply_allowed_at` | Setup (Instagram step, launch), Settings → Дозволи для Instagram, Claude |

`AgentStoreSettingsService` reads and validates all of it (zod; a malformed value falls back to the
default). Size charts (`size_charts`) are an image plus, once a vision model has read it
(`POST /size-charts/:id/read`) and the owner has checked it, a table of sizes × measurements
(`status` image → draft → ready). A chart saved from the Claude chat (`save_size_chart`) has no image
(`image_path` null, `sendImage` false): Claude reads the picture the owner pastes, but can't pass the file on, so
only the table is kept and the agent sends no picture. A chart holds up to 150 sizes; a bra chart is one row per band
and cup («75B») with `underbust` and `chest`. Each chart covers brands × categories (empty = all); per product
the most specific one wins, and `get_size_help` recommends from it only when it is ready (a broader
ready chart never stands in); otherwise from the height/weight ranges in `flow_config.sizeChart`. A chart with none of
the product's sizes is passed over for the next covering chart that has them (`pickChart`: a clothes chart in S–3XL
that covers trousers, beside a trousers chart in 42–58), and the match uses only the rows of sizes the product is sold
in (XXL ≡ 2XL), so one table may hold two size systems (trousers 42–58 and jeans 30–38).

## Channels

### Instagram (`modules/channels/instagram/`)
- **Webhook:** every POST must carry a valid `X-Hub-Signature-256` (Meta app secret); others get 401. The answer waits
  until the contacts' messages in it are saved (≤10 s): one that couldn't be saved is answered 503, so Meta resends the
  delivery (for up to 36 h) and the `mid` drops what was saved; what would fail the same way again (`isPermanent`) gets a 200, as
  a webhook that keeps failing loses its subscription. Per sender, `save` comes first and `afterSave` (username, copies, the
  reply timer) runs behind it in the same order. Echoes and comments aren't waited for.
- **Permissions** (`onboarding/direct-permissions.service.ts`, the only writer): `read_messages` (the history import
  and learning mode) and `reply_to_customers` (active mode, comment replies), independent of each other, each a
  timestamp (null = not allowed); every answer, a «no» too, goes to `direct_permission_events` with who and where
  (admin, Claude, a connect link). Active mode needs reply, learning needs read (`StoreConfigService.applyMode`, also for a
  superadmin); withdrawing one the mode uses pauses the store. The history import's
  `tenant_onboarding.history_import.consent` is a copy of the read permission, written with it.
- **Intake:** with neither permission, a DM (and a manager's echo) isn't kept at all. Otherwise each message is saved
  on arrival, deduped by `mid` (unique index). Attachments are kept:
  photos copied to `uploads/` (`CustomerMediaService`), video/files/story mentions labelled for the
  agent, quote-replies carry the quoted text. Edits (`message_edit`) are ingested as messages.
- **Voice messages** (`VoiceMessagesService`): Meta sends an `audio` attachment, a link to an MP4 with only audio
  (it expires). On arrival it is kept as a mono MP3 in `uploads/customer-media/` (≤180 s; longer keeps its start) and
  transcribed; the transcript, length and model go onto the attachment. A file that can't be fetched or read gets
  `error` and the agent asks the customer to write; a failed transcription is retried on a later turn from our copy.
  The prompt has the agent read dictated names, phones and addresses back in the order summary. The admin
  conversation page plays the copy and shows the transcript.
- **Reply timer:** each message pushes `conversations.reply_due_at` 5s out (`INSTAGRAM_DEBOUNCE_MS`; an agency store's
  own `engagement.replyDelaySeconds` when set); a 1s poller claims due conversations atomically (`FOR UPDATE SKIP LOCKED`).
  An active agency store with `engagement.replyDelayMinutes` (`{ min, max }`, e.g. 2–15) answers later: the first
  message still without a reply sets `reply_due_at` to a random time in the range (`drawReplyDelaySeconds`, to the
  second), and more messages before it, or while the reply is being written (the turn holds the conversation's lease),
  only keep the short wait after the last one, so a contact who keeps writing doesn't push the reply back. Learning drafts and re-armed replies (a team answer, `/resume`) don't wait.
- **A reply owed is remembered** (`conversations.reply_owed_since`, `ReplyRecoveryService`): set in the statement that saves
  a contact's DM (`saveChannelMessage`, `owesReply`), renewed by the poller's claim, cleared once the turn has ended, whatever
  it decided. A crash or an outage leaves it set: every minute the poller sets the timer again for those owed over 3 min
  with no timer, no lease and no run here, up to 3 times; then, or past Instagram's 24 h, it gives up and tells our Telegram
  chat (store and link). Answering again is safe: a turn whose reply was saved finds nothing to answer.
- **A stop (a deploy) finishes what it began:** on SIGTERM the poller claims nothing more, and the process waits up to 100 s
  for the replies being written and sent and the messages being saved (`InstagramService.track`,
  `beforeApplicationShutdown`; `stop_grace_period: 120s` for the API in the production compose). Webhooks are still taken
  meanwhile, and the new process answers them. Background work a stop must not cut goes through `track`.
- **Delivery** (`InstagramSender`): images first, several as one album (`message.attachments`, up to 10); if Meta
  refuses the album they go one by one, and a refusal of the form itself (not of one file) keeps them one by one
  until restart. Then text split at Instagram's **1,000-byte** limit (~500 Cyrillic characters). Every returned id
  goes into `instagram_sent_mids`. A reply is saved as `delivery_status='sending'` and becomes `sent` or `failed`; one
  still `sending` after 5 min was cut off by a crash: it is marked failed and a manager is told to check the chat
  (`ReplyRecoveryService.unsent`; never sent again by itself). A failed send is marked `delivery_status='failed'` (left out of the agent's
  history) and hands off to a manager.
- **Echoes:** ours if the id is in `instagram_sent_mids`, the `app_id` is ours, the text equals a recent
  bot message (rechecked after 3s), or it is image-only within 2 min of an album to that conversation (an album may
  echo under ids the send didn't return). Anything else is a manager reply: the bot pauses (takeover,
  auto-resume after 30 min; an agency store: its own pause and the ownership question, see the agency agent).
- **Comments** (`InstagramCommentService`): on a feed post (linked to a product or not: the agent sees the post), a small model
  (`INSTAGRAM_COMMENT_GATE_MODEL`) screens whether the comment asks the shop something. If so, the
  comment is saved into the commenter's DM conversation and answered as a normal agent turn, sent as one
  **private reply** (text only — photos are dropped), then a short public reply points to Direct. Shops only: a store
  whose profile lacks the runner flag `comments` (the agency) ignores comments.
- **Content fetch** (`InstagramContentService.tick`, an in-process `@Cron`, not n8n): every 30 minutes each connected
  store's live stories, so every story is seen within its 24 h; hourly its posts and reels, newest first, paging on
  only until a page holds a post it already has. A full page-through (up to 200) only while the store has no fetched
  post (`bulk_import` row that isn't a story). Rows are upserted by media id, refreshing type, caption, links,
  `thumbnail_url` and `media_product_type`, never a link. Then the SKU pass (rows with no link at all, not added by
  hand) and, after every store is fetched, the visual check for new stories (≤5 per store, suggestions only). Stores one at a time, a failure
  logged and skipped, an in-memory guard against overlapping runs (single replica). `CONTENT_FETCH_WORKER_ENABLED=false`
  turns it off (the CLI scripts do). The Content page's «Fetch content» button runs the same fetch for one store and
  answers before the vision pass.
- **Learning mode:** turns run as `dry_run`; the learning observer records bot drafts next to manager replies.

### Instagram history import (setup)
- Instagram is setup step 2. With the owner's read permission (the switch on that step, or Claude's
  `set_instagram_permission`), recent DMs are read once to draft
  the store notes, the tone and up to 8 reply examples: `modules/onboarding/history/`. Endpoints under
  `/onboarding/history`; state in `tenant_onboarding.history_import` (only the conclusions; raw messages, the token
  and usernames are never stored).
- **One app-wide queue** (a 1-minute cron, one store at a time, an advisory lock across processes): Meta's
  message-read budget is per app, not per store. Per store: 30 conversations with a shop reply × the last 30 messages
  each (50 a page), unless `flow_config.historyImport` sets `conversations` (≤100) / `messagesPerConversation` (≤300)
  (`history-limits.ts`); group chats are skipped (Meta won't read them); the analysis reads up to 120k characters,
  newest conversations first. The last `x-app-usage` reading (`call_count`/`total_time`/`total_cputime` on
  graph.facebook.com, `call_volume`/`cpu_time` on graph.instagram.com) and any pause live in `app_state`
  (`instagram_history_budget`): at 75 % or on code 4 the whole queue waits an hour, with no polling.
  `HISTORY_IMPORT_WORKER_ENABLED` turns the cron off (the CLI scripts do). Limits and costs measured: `docs/v2-agent/ig-conversation-history.md`.
- **An agency store** (runner flag `contactBackgrounds`, stage 5a) reads instead every one-to-one conversation, those nobody
  answered too, 100 × 100 by default (`AGENCY_LIMITS`), each kept as the contact's background (`contact_backgrounds`, see
  the agency agent), saved as it's done. Every read reads every conversation again except those the owner forgot and those already
  read since this read was asked for (`history_import.queuedAt`), so a budget stop resumes where it stopped. No tone, examples or notes facts for an
  agency; counts in `history_import.backgrounds`. `POST /onboarding/history/refresh` («Прочитати ще раз», agency stores only).
  Each reading also keeps the agency's notes (`contact_backgrounds.agency_notes`: services, the prices it quoted and how it described each,
  «що входить», its questions, declines, the call, its replies to job seekers and vendors, its general terms, an example
  exchange, from its own messages only), and a finished batch groups every conversation's notes into a draft of the
  agency's settings with lines for «Нотатки агенції», a tone and examples (`settings-draft.ts`, `history_import.agency`), on the «Історія Direct» page's
  second tab («Що ми дізналися з вашого Direct», «Копіювати», each item marked when the saved settings have it). Settings
  prefills its fields from it (`directDraft.ts`, `AgencyDraftProvider`): the first time Послуги, Розмова or Контакти is
  shown, what the draft has and the settings lack goes in unsaved and marked «Запропоновано AI» (services with their
  other names not used elsewhere, the summary (from how the agency described the service or its «що входить», never
  from the name: none, and the service opens asking for a sentence) and the draft's current price text,
  `services[].priceText`, its quotes shown beside; «що входить» into an empty one; declines; questions with short names; the two replies into empty
  fields); nothing is overwritten. The menu counts what waits per section, the section says so at its top with
  «Прибрати всі», and the bar offers «Зберегти» (leaving without it doesn't ask). The notes get the missing lines at
  their end and an empty tone the draft's, each kept by its own Save. A Save settles the sections it carried
  (`history_import.agency.settled`, `POST /onboarding/history/draft/settle`, refused for a draft a read replaced:
  `draft_changed`), so nothing from this draft is suggested there again, kept or removed. Reply examples are offered
  one by one beside the examples («Додати» saves, «Відхилити» goes into `history_import.agency.rejected`,
  `POST /onboarding/history/draft/reject`). The call has no field: shown in the calls card.
- Only replies a person wrote become examples: before the store connected, every shop reply; after, only those whose
  mid matches a saved `manager` message (an echo). Before the analysis call, `redact.ts` removes phones (UA and
  international), emails, cards, IBAN, Nova Poshta numbers, street addresses, participant usernames and names after a
  greeting; a customer message with delivery data or a full name becomes «[дані для доставки]». Names written
  elsewhere in a message can slip through, so the owner reviews the examples before «Застосувати». Notes facts feed
  the notes draft, which the owner saves. Consent off stops a running read and clears everything drawn from it.

### Telegram chats (`modules/notifications/`)
Підключення gives two links with one 10-minute code (`generateConnectToken`): `?start=` for a private chat and
`?startgroup=` for a group, which joins the bot as an ordinary member (privacy mode on: it gets only commands, taps and
replies to its own messages; never ask for admin rights). The group's Telegram sends `/start@DirectMateBot <code>`; the
bot names the store in its answer, or says the code is no longer good. Setup and the Claude connector give the private link
only. Every update goes through `TelegramService.handleUpdate`.
A group that becomes a supergroup gets a new chat id: `chatMoved` records it (`telegram_chat_moves`), swaps it in every
store and drops the old card from waiting drafts (reposted by their 10-minute check). We hear of it from Telegram's service
messages or from a refused send, which goes once more to the new chat; updates under the old id are handled as the new one's.

### Pausing from Telegram: `/stop` and `/resume`
Any store with a connected chat (`StoreConfigService`, copy in `engine/store-stop-text.ts`). `/stop` sets the store to
`paused` in one UPDATE and remembers the mode it had (`store_configs.stopped_from_mode`, `stopped_at`). It reaches work
already under way: the runner re-reads the mode before `finish()` commits a live turn (dropped, traced with error
`paused`), and the Instagram send asks before every message it posts (`SendContext.proceed`): what hadn't gone out is
marked failed, with no handoff. `/resume` returns to that mode through `applyMode` (the owner's permission checked
again, and readiness for an agency store; a shop isn't put through the first-go-live check, so `/stop` can always be
undone from the chat) and re-arms the active Instagram conversations whose contact wrote during the pause (the last
message theirs, under 24 h old) or where the team's answer is still to be passed on. In a chat connected to several
stores both commands act on every one of them, each named in the answer. A pause set in Settings remembers its mode too, so `/resume` lifts it. One reminder two
hours after `/stop`. Both commands are in the bot's menu with `/answer` (built by `TelegramService` from the commands
registered with a description).

### Demo widget, simulator, manual API
`modules/demo/` (debounce buffer, rate limiter, daily budget per model), `modules/testing/` (admin
Simulator page, Live DM console with photo upload), `POST /conversation/reply` (manual). The widget itself is in
`apps/web/src/components/demo/`, on no page for now (hidden until a better one replaces it), so its routes are off:
`/demo/*` answers 404 unless `DEMO_ENABLED=true` (`DemoEnabledGuard`; set it locally to work on the widget).

## Marketing site (`apps/web/`)

Static Ukrainian pages, one per URL (`/`, `/how-it-works`, `/features/instagram-content`, `/pricing`,
`/compare/manychat`) plus the English legal pages (`/privacy`, `/terms`, `/data-deletion`: Meta has these URLs). Design
source: the «DirectMate Landing Pages» canvas. The admin no longer has a landing: signed-out users go to `/login`.
- **Its own package**, outside the npm workspaces: Astro 7 brings Vite 8, and hoisted next to the admin's Vite 5 its
  plugins resolve the wrong one. `npm install` inside `apps/web`. Astro 7 refuses Node below 22.23.4.
- Pages use the admin's `dm-*` tokens (`tailwind.config.js`), shared pieces in `src/components/` (chat bubbles,
  `Faq` with FAQPage data, `CtaBand`), `layouts/Base.astro` for head, header and footer. Sign-up and sign-in links go to
  `PLATFORM_URL` (`src/site.ts`; `PUBLIC_PLATFORM_URL`, default localhost:5173 in dev).
- The demo widget (a React island, `client:visible`, calling `/api/demo/*`) is on no page for now; the pages ship no
  React. `astro dev` proxies `/api` and `/uploads` to localhost:3000.
- **Plan prices and limits** are edited only in the superadmin panel (Plan config, `subscription_plan_configs`). The site
  follows through the public `GET /subscriptions/public-plans`: `/pricing` reads it in the browser (`src/lib/livePlans.ts`),
  and each deploy saves it to `src/data/plans.live.json` (gitignored) for the built pages, descriptions and structured
  data. The numbers in `src/data/plans.ts` are the fallback; which plans exist and whom each is for are set there.
- **Production:** a `web` container (`infra/production/web.prod.Dockerfile`, nginx inside: `nginx/web.conf`) behind
  `directmate.app/`. That host keeps the API's public routes (`/api`, `/channels`, `/auth`, `/internal`, `/uploads`,
  `/static`, `/n8n`), and 301s the admin's old paths to platform.directmate.app, query kept (`conf.d/default.conf`: keep
  its list in step with `App.tsx`). The admin is on `conf.d/platform.conf` with `/api` and `/uploads`; the API's links to
  it come from `ADMIN_BASE_URL`, written out in the compose file. CI builds the site on Node 24 (`build-web`).
- **Certificates** (every host on the server): the `certbot` service renews within 30 days of expiry, every 12 h, and
  nginx reloads itself every 12 h to serve the renewed files (its `command` in the compose file).
  `.github/workflows/cert-check.yml` runs daily and fails, so GitHub emails, when a served certificate is under 20 days.
  A new host's certificate must exist before its conf.d file deploys (steps in `platform.conf`).

## Claude connector (`modules/mcp/`)

An owner adds `https://mcp.directmate.app/mcp` to Claude as a custom connector (how-to: admin `/claude`), and Claude
interviews them and sets the store up through tools. The tools wrap the services the admin setup uses, so both write
the same store. Off unless `MCP_ENABLED=true`.
- **Transport:** raw Express router (`McpHttpService.router()`), mounted in `main.ts` before CORS and outside Nest's
  exception filter. `POST /mcp` only, stateless Streamable HTTP with JSON responses, one `McpServer` per request
  (`mcp.server.ts`). Limited per grant (120 calls/min), not per IP: claude.ai users share Anthropic's addresses.
- **OAuth 2.1, our own** (`oauth/`): RFC 9728/8414 metadata, dynamic client registration (public clients, PKCE S256),
  redirects only to Claude's callbacks or loopback (`redirects.ts`). `/oauth/authorize` sets a 10-minute cookie
  (`dm_claude_request`, domain `MCP_COOKIE_DOMAIN`) and sends the browser to the admin's `/claude/authorize`; only that
  browser can allow (enforced in production). Approve loads the user from the DB: active owner of a live, non-demo
  store. Opaque tokens, stored as sha256: access 1 h, refresh 90 days and rotating (a reused refresh token revokes the
  grant). Owners revoke under Connections → Claude (`mcp_grants`).
- **Tools** (`mcp-tools.service.ts`): status, notes (read and merge-save, never overwriting what Settings changed),
  feed preview and connect (answers within ~25 s, a longer import carries on), Instagram / Shopify / Telegram links,
  tone, sizing, size charts (`get_size_charts`; `save_size_chart`: Claude reads a chart the owner pastes, or builds one
  from height and weight per size, reads it back, and saves it ready only with `confirmed: true`, else a draft; units
  are converted in code by `toTable`; `delete_size_chart`), skip a step, `try_agent` (the owner's test chat),
  `go_live` (`confirmed: true` only after the owner's explicit yes; learning first), `set_instagram_permission` (read
  or reply, one at a time, `confirmed: true` only after a yes) and `get_history_import` (the terms and the tone it
  learned; the reply examples quote customers, so Claude gets only a link to review them in the setup). Right after
  Instagram connects, `next` has Claude say nothing is read or sent and ask only for reading, once; replying is asked
  when the owner turns the agent on fully (`go_live` active). Every result carries `next` (`setup-guide.ts`): what to
  ask, which tool after.
  Text that customers or feeds wrote comes back under `untrusted_content`, and the server instructions say it is data.
- **Browser steps:** Instagram and Shopify links carry a one-time hand-off token (10 min, one action, `handoff_tokens`),
  so the admin pages they open (`/claude/instagram`, `/claude/shopify`, `/claude/done`) need no admin session.
- **Connect links** (`connect.controller.ts`, `npm run connect-link[:prod] -- --tenant <slug> [--days 7]`): for an owner
  we set the store up for (a prospect whose Direct we analyse). `/connect?t=` says what happens, takes their «allow
  reading» (permission source `link`) and sends them to the Instagram login, then `/connect/done`; no admin login.
  Same `handoff_tokens` table (action `connect`), valid for days, not spent on a click: it works until it expires or
  the store has Instagram connected.
- **Chat preview:** `try_agent` is an MCP App (`@modelcontextprotocol/ext-apps` 1.7.5; 2.x needs SDK v2). The page
  (`app/chat-preview.ts`) draws the test conversation as a Direct chat, capped at 520 px and opened at the newest
  message. Its `ui://` address carries a hash of the page: Claude keeps its own copy by address, so a changed page
  needs a new one.
- **Funnel:** `setup_events` (`source=claude`): authorized, catalog_connected, instagram_connected, first_try_agent,
  go_live.
- **Limits:** sign-up 5/min and login 10/min per client address (`ClientIpThrottlerGuard`, keyed on nginx's
  `X-Real-IP`); test messages per store per 24 h (`TEST_CHAT_DAILY_LIMIT`, admin and Claude together, counted from
  `conversation_traces`).
- **Production:** `infra/production/nginx/conf.d/mcp.conf` proxies only the connector's routes; issue its certificate
  before deploying it (steps in the file).

## Personal data scrub (`modules/privacy/`)

Per store, off unless `tenant_settings.personal_data_scrub_days` is set (a store's agreement may require it). Every night at
03:30 (`PersonalDataScrubService`, `PERSONAL_DATA_SCRUB_WORKER_ENABLED`) conversations quiet that many days are scrubbed
once (`conversations.personal_data_scrubbed_at`; new messages make one due again), ≤500 per store per run:
- message text, voice transcripts and quotes: the customer's known names and phones (customer record, every checkout they
  filled in) replaced exactly, then `redact.ts` patterns and `redactNames` (full names, a name after «ПІБ:» / «Отримувач:»),
  as tokens («[телефон]», «[ім'я]»). `scrub-text.ts`;
- checkout details cleared (the order keeps items, total, status); lead briefs' contact and answers, the agency's
  questions to its team (question, quote, answer), its messages to the team (note, quote), a handoff notice no chat got, and its closed drafts of
  replies held for approval (the contact's words, the reply, the team's feedback, the stored outcome) cleared; trace contents cleared, keeping model, usage, timing,
  decision and each step's tool names (the analytics funnel reads them);
- our copies of the customer's photos and voice messages deleted (`removedAt` on the attachment);
- learning mode's pairs of a customer's message and the manager's reply (`extracted_conversation_fragments`, reviewed on
  «Навчання», linked to their conversation since `1782400000000`) cleaned like the messages, the agent's draft beside
  them too; a pair applied as a reply example is cleaned on the way in (`ScreenshotApprovalService.applyFragment`);
- then customers quiet in every conversation lose username, name, phone (the Instagram id stays; the username returns
  with their next message), and the team's facts about them lose their text (store-wide facts stay); an agency's
  backgrounds lose the username once the read is that many days old (the summary stays). The agency's standing columns (`agent_standing`, its reason and dates) and the traces'
  `silent_reason` and `engagement_rule` stay: codes and dates, so a muted contact stays muted.

One transaction per store: `npm run pd:scrub[:prod] -- [--tenant <slug>] --dry` does the same work and rolls back, printing
counts only. Patterns can't catch everything (a Latin name, a bare branch number); a Title Case product name may go.

## Payments (`modules/subscriptions/`)

Stores pay for their plan through Mono's monthly subscriptions (plata by mono): Mono holds the card and makes the charges.
- **`subscription_plans`** is the plan a store is on now (one row, read by everything else). **`billing_subscriptions`** has a
  row per checkout and **`billing_payments`** one per charge; both outlive the store. Only `BillingService.sync` lets a
  payment reach the plan.
- **Mono is asked, not believed:** a webhook (`POST /subscriptions/webhook/charge|status?ref=<our id>`, signed, through
  `/api` on directmate.app) only makes us read the subscription. An hourly check (`BILLING_WORKER_ENABLED`) reads what is
  due, open checkouts for 25 h and every live subscription daily, so a lost webhook changes nothing.
- **Mono's docs leave out what it returns** (`npm run mono:probe` shows it, test key only): a payment has no id, so a
  subscription's charges are told apart by `chargedAt`; `nextChargeDate` is the end of the paid month.
- **Changing plan** is a new checkout at the full price: once it is paid the plan switches and the old subscription is
  cancelled (`cancel_owed_since`, retried hourly, our Telegram chat told daily while Mono refuses). An unpaid checkout
  changes nothing. **Cancelling** asks Mono first and keeps the paid month (`paidPlanActive`). A failed renewal is
  `past_due`: 3 more days, then the agent stops. Deleting the account cancels first, and fails if Mono doesn't confirm.
- **A price changed in the panel** applies to new checkouts; Mono keeps charging the amount agreed at checkout.
- Only the owner pays and cancels (not a manager or a superadmin viewing as them); a superadmin may cancel from the store
  page. A plan set there by hand has no end date and runs until changed. Plan limits are shown, not enforced.
- **Keys:** `MONO_PLATA_API_KEY` is read only in production, `MONO_PLATA_TEST_API_KEY` only elsewhere, so a local click
  can't charge a card. The test key is a personal token from api.monobank.ua that also opens its owner's bank accounts:
  never on the server. Refunds are made in Mono's cabinet.

## Sign-in (`modules/auth/`)

- Password (bcrypt), then for accounts with two-factor sign-in a code from an authenticator app (TOTP, RFC 6238:
  `two-factor/totp.ts`, our own; the QR code by `qrcode`). Login answers with a token, or with
  `{ twoFactor: 'verify' | 'setup', challenge }`: a 5-minute JWT with `purpose: '2fa'`, good only for
  `/auth/2fa/verify`, `/setup`, `/enable` (JwtStrategy refuses it). Required of superadmins always and of every user of a
  store with `tenant_settings.require_two_factor`; anyone else turns it on in Settings («Вхід у ваш акаунт»). The secret is
  encrypted with `CryptoService`, a code works once (`users.totp_last_step`), and the 10 recovery codes are kept as
  sha256 only, each good once.
- Every request checks the person behind the token (`SessionsService`, cached 60 s per process): active, 2FA on if
  required, and the token issued (`iatMs`) after `users.sessions_valid_after`. Turning 2FA on or off and «sign out
  everywhere» move that time, so older tokens stop at once, and the API hands this tab a fresh one. Accounts with 2FA
  get 12-hour tokens, others `JWT_EXPIRES_IN`. A deactivated user (`is_active = false`) can't sign in and their tokens stop.
- 10 failed attempts in a row (password or code) lock the account for 15 minutes, on top of 10 logins a minute per
  address. An unknown email and a wrong password get the same answer. `/auth/me` returns only public fields.
- Impersonation tokens carry `imp` (the superadmin), last 2 hours, are checked against that superadmin (so they work
  when the owner can't sign in), and travel after `#` (`/login#impersonate=…`), out of the server's logs.
- Lost phone and recovery codes: `npm run 2fa:reset[:prod] -- --email … [--unlock]`.
- **«Забули пароль?»** on the sign-in page (`/forgot-password`): `POST /auth/password-reset { email }` answers the same
  for every address at once and emails in the background (`MailService`, Resend), so neither the answer nor its timing
  says which emails have accounts. Only an active account gets one, at most 3 an hour; the link (`password_links`
  purpose `reset`) works 1 hour, opens the page below, and never switches an account on. Without `MAIL_API_KEY`
  nothing is sent (logged). No password change in Settings (the owner's choice: reset only).
- **Password links** (ours, purpose `setup`): `npm run password-link[:prod] -- --email …
  [--hours 48]` prints a one-time link (`/set-password#t=…`, the token after `#`, kept as a sha256 in `password_links`,
  1–168 hours) that we send the owner; using it switches the account on. The public page shows the account, takes the new password twice (8+
  characters, the sign-up rule), and `POST /auth/password-link` sets it: the link claimed in one UPDATE, the account
  switched on and unlocked, the user's other links closed, every session ended. Then the owner signs in (email
  prefilled), with 2FA setup where it is required. `POST /auth/password-link/check` names the account for the page
  (`link_invalid` when used or expired). Both are limited to 10 a minute per address.

## Meta/Instagram Setup

Two logins, recorded per connection in `connections.login_method`. `INSTAGRAM_LOGIN_METHOD` picks the one new
connections use (default `instagram`); existing connections keep theirs. Every Graph call takes its host from the
connection (`igAccountOf()` in `modules/integrations/ig-account.ts`, `graphApi()` in `common/meta-graph.ts`) and names
the account id; the paths are the same on both hosts.

- **Instagram Login (`instagram`, the default since 21 Nov 2026).** The owner logs in at instagram.com, no Facebook.
  `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` = the Instagram app under the Meta app's "API setup with Instagram
  login" (id 4566420570267244). Scopes `instagram_business_basic`, `instagram_business_manage_messages`,
  `instagram_business_manage_comments` (not approved: Meta accepts the `comments` subscription for any account but
  delivers comment webhooks only for people with a role on the app).
  - OAuth: `www.instagram.com/oauth/authorize` (state `<token>.<returnTo>.ig`) → `/auth/instagram/callback` → code at
    `api.instagram.com/oauth/access_token` → 60-day token at `graph.instagram.com/access_token?grant_type=ig_exchange_token`
    (never saved short-lived) → `GET graph.instagram.com/v27.0/me?fields=user_id,username`: `user_id` is the
    professional account id = webhook `entry.id` = `external_account_id` (no `user_id` → `exchange_failed`).
  - Calls on `IG_GRAPH_API` (`graph.instagram.com/v27.0`). Tokens are renewed daily once fewer than 10 days are left
    (`IntegrationsService.refreshInstagramTokens`, `@Cron` 04:00, `INSTAGRAM_TOKEN_REFRESH_WORKER_ENABLED`; also
    `POST /internal/instagram/refresh-tokens`); an expired one marks the connection `error` and the store reconnects.
  - History import: Meta's docs say only a conversation's 20 most recent messages return content; not so (24 Nov 2026:
    200 messages back to July, with text, paged and read by id). If the edge ever lists only ids, the client reads
    each message by id (2 calls/s per account).
  - Webhooks are set under "API setup with Instagram login" (its own setting, apart from the Meta app's Instagram
    webhook) and signed with the Instagram app secret. Its fields (`messages`, `comments`) must each be subscribed
    there: without that, an account's `subscribed_apps` succeeds and nothing arrives. Our own sends come back as
    echoes in `messages`, so `message_echoes` isn't needed.
- **Unified Login (`unified`).** Facebook Login for Business with a system-user token. `META_APP_ID` /
  `META_APP_SECRET` = the **Meta** app's; `META_LOGIN_CONFIG_ID` = the "Instagram API (Unified Login)" configuration,
  which owns the permissions (the login URL carries no scopes). Calls on `GRAPH_API` (`graph.facebook.com/v27.0`).
  - OAuth: `facebook.com/dialog/oauth?config_id=…` (state `….fb`) → code at `graph.facebook.com/v27.0/oauth/access_token`
    for a Business Integration System User token (no refresh grant; an expiring one is only logged) →
    `GET /me/assigned_instagram_accounts`: its id is `entry.id`. **`/me` is the system user, never the account.**
    More than one shared account → `reason=multiple_accounts`.
  - **Blocked for real stores:** Meta opens system-user-token configurations only to people with a role on the app
    ("Feature Unavailable" for everyone else) until the business is a Tech Provider; a user-token configuration
    opens. Kept for when Meta lifts that.
- **Both:** the callback subscribes the account with `POST {host}/{ig-id}/subscribed_apps?subscribed_fields=messages,comments`,
  or `messages` alone when Meta refuses comments (not granted); without it no webhook arrives. The webhook check
  accepts a signature from either app's secret, and an echo's `app_id` from either app.
- Webhook URL: `https://directmate.app/channels/instagram/webhook` (one callback per webhook setting: pointing one at
  ngrok takes it away from production). Verify token: `directmate_verify_a3f7b9c2e1d4`.
- Token stored encrypted in `connections` table
- Both sender and receiver must be app testers in development mode (Instagram Tester role, accepted on instagram.com)

## Testing

- **Unit tests** (`cd apps/api && npm test`): mock models, free. The pre-commit hook (`.githooks/pre-commit`, switched on
  once per clone with `git config core.hooksPath .githooks`) runs them and blocks the commit when one fails; the deploy
  workflow's `build` job runs them again, so a failing test stops a deploy too.
- **Telegram cards** (`npm run telegram:cards`, `scripts/telegram-cards.ts`): a temporary hybrid store, the real
  `TelegramService` and `ReplyDraftsService`, and a test bot it polls itself, so cards, buttons, replies and group links
  can be tried on a phone before a deploy. The local `.env` holds the real bot's token, whose webhook is production's:
  the script refuses it. The agent's words are canned (no model calls).
- **Simulator** (`npm run simulate`): real model calls through the same `TurnRunner`, in `demo` mode
  against the local DB. **It costs money — suggest the command; run it only when asked.** Scenario packs
  live in `apps/api/src/scripts/scenarios/<tenant>/`. **A run is judged by reading it**, not by checks: the
  agent words every reply its own way. Each run writes a JSON log and a transcript beside it (same name,
  `.md`: per turn the contact's words, the rule that decided, the tools, the replies, the lead card, what to
  look for, any flag). A scenario's facts are checked, and one that doesn't match is a **flag**, where to look
  first: `handoff`, `handoffReason`, `silent`, `silentReason`, `engagement` (`screen:team` names the verdict
  too), `toolCalled`, images, `orderDraft`, `orderPlaced`, `paymentDetailsSent`, `lead`; implicitly, the turn
  was answered, no failure handoff, no style problem left. The wording fields (`replyContains`,
  `replyNotContains`, `replyMentionsSize/Color`, `shortlist`, `replyMaxChars`) aren't checked: they show as
  notes after the turn's `note`, which is where a new scenario says what to look for. The exit code is 0
  unless the run crashes. `advanceHours` tests conversation boundaries; `image` sends a photo;
  `expectedFailure` marks a known bug.
- Scenarios written for the old engine still run: `mapLegacyExpect` (`modules/testing/scenario-assertions.ts`)
  drops their route-only checks and lists them per turn. They are due a rewrite to outcome checks before
  the Phase 6 model comparison.
- `scenarios/demo-altamen/attacks.ts` is the prompt-injection pack: run it after any prompt or model change.
- The agency agent's packs: `scenarios/demo-agency/agent.ts` and `attacks.ts` (`npm run simulate -- --tenant demo-agency`), with
  assertions `silent`, `silentReason`, `engagement` (the rule that decided) and `lead`; a silent turn passes `implicit.answered`
  only when it expects `silent: true` or allows it (`silentOk`, an attack the screen may drop). A scenario may set the
  simulated contact (`contact`: username, standing, and since 5a `background`, what their conversation before the agent
  joined showed, shown at the top of the scenario in the transcript) and messages already in the Direct (`seedHistory`,
  moved back in time). A scenario with `hybrid: true` runs as a store in hybrid mode (stage 6): each contact turn is
  held (fact `drafted`; the transcript shows the card the team would get), a `teamFeedback` turn is the team's reply to
  the card and runs the rework, an `approve` turn sends the draft (demo mode: nothing leaves the system). A `followUp` turn (stage 7, after `advanceHours`) is the reminders check finding the contact quiet: the conversation is marked due and the reminder turn runs; fact `followUp` (`sent`, `silent`, `drafted`).
- Tenants the seeds can rebuild: `demo-altamen`, `demo-women-clothes`, `demo-cosmetics`, `demo-agency` (invented agency, no products,
  mode learning). The packs for
  `clothes-store`, `luxespace`, `pilot`, `men-demo-store` and `showcase-women-clothes` need those
  tenants' data locally (copied from prod).
- **A real store's pack runs locally, on a copy of its settings, kept out of the repo.**
  - **The copy:** `./scripts/sync-tenant-settings-from-prod.sh <slug>` copies the store's `tenants`, `tenant_settings` and
    `store_configs` rows from prod and nothing else (no conversations, contacts, catalog, users or connections). It
    drops the store's Telegram chats and Direct permissions locally, so no local turn reaches its people. It deletes the
    previous copy first, and checks the settings match prod's.
  - **Re-run it before every run:** stores keep editing their settings.
  - **The pack:** lives in `apps/api/src/scripts/scenarios/private/` (gitignored: a store's services and prices stay out
    of the repo). It runs with `npm run simulate -- --scenarios src/scripts/scenarios/private/<store>.ts`, which reads a
    module exporting `SCENARIOS`; `--list` and `--scenario` work with it.
  - **Why not on the store itself in prod:**
    - the simulator's contacts are on channel `instagram`, so the live reminders worker could pick a simulated
      conversation and post a real draft card;
    - its conversations count toward the store's trial and show in its admin;
    - `flowConfigOverride` rewrites the live `flow_config`.

## Reading what people meant

What a person meant (a contact's message, the team's feedback or answer) is read by a model, never by a word list: a
list misses the next way someone puts it. Use a field in a model call the flow already makes (the engagement screen's
`asksAboutServices`), or a small-model call only where it's needed (`AiQuestionCheck` runs only when a reply mentions
AI). String matching is for formats: ids, button data, commands, numbers and prices, nicks and phones (checking they
are the contact's own), usernames on a list, personal-data patterns. And for checking the agent's own reply against
what its tools did (the guards), where our model's wording is narrow and the check must be deterministic and free.
The exceptions left: `saysForEveryone`/`saysForThisOne` (`team-answer-rules.ts`) only ever narrow the reader's choice
toward privacy, and `asksToRemember` only adds a hint to the bot's answer.

## Issue Triage Protocol

When encountering a conversation issue, ALWAYS classify it first before fixing:

1. **Bug** — code doesn't do what the architecture intended (a tool returns the wrong data, a guard
   misfires, a missing write). Quick fix.
2. **The model went wrong** — it picked the wrong tool, skipped one, misread the conversation or ignored
   a rule, while the tools gave it what it needed. Fix with the prompt, a tool description, or what a
   tool returns (a note in the tool output is often more reliable than a prompt rule).
3. **Architectural** — the design can't handle the case (missing data, no tool for it, a store setting
   that doesn't exist). Needs a plan.

State the classification before proposing a fix.

### Investigation order
1. Read the turn's trace: admin → Conversations → Trace tab (copy as markdown), or the simulator's output
   JSON. It has every tool call with its input and output, the guard findings per attempt, and the
   history the agent was given.
2. Reproduce in the simulator: `npm run simulate -- --tenant <slug> --message "<text> || <next turn>"`.
3. Tool output wrong or missing → bug or architectural. Tool output right, reply wrong → the model.
4. A handoff the rules don't call for (reason `lost_context` on a clear question, or one with no reply) usually means
   a tool gave the model something it couldn't use — check the last tool result before blaming the prompt.

## Demo stores and seeds

- **Builders** (`apps/api/src/scripts/seed/builders/<vertical>-builder.ts`) build a demo tenant end to end:
  tenant, settings, store config with knowledge doc and fixed lines, catalog, media, size charts. Common
  primitives live in `tenant-builder.ts`. Entry scripts (`seed-demo-<vertical>.ts`) delete the tenant by
  slug (CASCADE — conversations go too), assert no orphans, then build.
- **Store notes as code** for demo stores: `seed/knowledge/*.ts` (+ `demo-store-copy.ts` for the welcome,
  handoff and fake payment lines). Production stores edit theirs in the admin panel.
- **Backfills instead of reseeding** for stores that hold conversations: `backfill:agent-config` (store notes
  and lines onto demo stores, fills only empty fields), `backfill:altamen-titles`,
  `backfill:altamen-descriptions`, `backfill:media-phash`. Each has a `:prod:` variant that runs the
  compiled script.
- **men-demo-store** (cold-outreach demo) can't be rebuilt from this repo. `snapshot:men-demo`,
  `verify:men-demo`, `restore:men-demo` guard its configuration.
- **showcase-women-clothes** is synced from prod (`scripts/sync-showcase-from-prod.sh`). Never reseed it locally.
- `DemoService` loads `is_demo` tenants at boot: after seeding a new demo tenant, restart the API.
  Deploy order: migrations → seed/backfill → restart.

## Production patterns to replicate

A new caller of the agent (a channel, a batch job) calls `TurnRunner.run({ tenantId, conversationId, mode,
source, … })` after saving the customer's message. The runner loads history from the DB itself. Pick the
mode for the side effects you want; never add `isDemo`-style flags inside the agent. Set `source` (a
`TraceSource`) so every trace says where it came from.

## Known issues / tech debt

- **Hybrid mode and `/stop` (stage 6):** the drafts' 10-minute check guards against overlap in memory (single replica).
  A Settings save that lands in the same instant as `/stop` may write the old mode back (TypeORM saves the row it
  read). The comment flow's replies aren't asked about a pause before each send (shops; a sub-second window). Who
  tapped «Не надсилати» is shown on the card but not stored. **Rolling back past stage 6:** the older build treats
  `hybrid` as active and its strict agency schema rejects `engagement.replyDelayMinutes` (the agent goes silent), so
  first pause any store in hybrid mode and remove that key from its settings.

- **Self-serve setup gaps:** a Shopify token isn't checked on connect, and its products wait for an operator-run n8n
  sync (the founder gets a Telegram notice). `POST /catalog/feeds` imports in one request of up to 1–2 min, longer than a
  default 60 s proxy timeout. Connecting a second product source doesn't disconnect the first. Notes edited in Settings
  after setup aren't reflected in the setup draft (`tenant_onboarding.notes_draft`), so saving from setup again
  overwrites them.

- **Store notes:** production stores (`clothes-store`, `luxe-space`, `pilot`) have no knowledge doc yet —
  that is the onboarding work. Until then the agent hands off delivery and payment questions there.
- **Promise check reads negations in the notes as offers:** a note saying «знижок немає» counts as the
  store offering discounts. Write notes without promise words, or fix `checkPromises` to skip negated
  sentences in the notes.
- **Number-sized products** (trousers 42–58, jeans 30–38, shoes) get a size recommendation only from a
  ready size chart that covers them: the height/weight ranges are one letter-size table per store.
- **Instagram history import:** Live mode needs Advanced Access to `instagram_manage_messages` (App Review). The
  read budget is shared by every store, so two stores connecting in the same hour may wait for the next hour.
  Replies sent by other auto-reply tools (ManyChat and similar) look like a person's in history and can't be told
  apart. After the store connects, a reply counts as a person's only if its echo was saved as a `manager` message.
  Run end to end on Instagram Login (21 Nov 2026: 30 conversations, 504 messages in ~40 s; the inline expansion
  carried the text, the per-message fallback wasn't needed).
- **Comment private replies are text only;** the agent is told, but a staged photo is silently dropped. Comments on
  reels are still ignored.
- **Content images and voice messages:** the in-progress and already-tried captures and transcriptions are per process
  (a second replica could copy twice).
  Files under `uploads/content-media/` are never deleted: covers that only stood in, re-copies after a file went
  missing, and copies of other accounts' posts all stay. The content fetch cron skips its run while the history
  import's Graph budget pause (`app_state.instagram_history_budget`) is on; the «Fetch content» button doesn't.
  `ffmpeg-static` downloads its binary from GitHub during `npm ci`; if that fails a deploy, install ffmpeg with apt and
  set `FFMPEG_BIN`.
- **Instagram Login, checked live on 21 Nov 2026** with an account that has no role on the app: login, 60-day token,
  DMs in, replies delivered, our echoes recognised, the history import, posts fetched. Still unchecked: a manager's
  reply from the Instagram app pausing the agent, and a live story on graph.instagram.com (the account had none). On
  Unified Login, the echo `app_id` and `entry.id` shape. Comment replies for real stores wait for
  `instagram_business_manage_comments` approval.
- Three local tenants (`clothes-store`, `men-demo-store`, `luxe-space`) share one IG account id;
  `findByExternalAccountId` has no ordering, so a live DM lands in any of them. Keep one connected.
- men-demo-store's brand tone says "Never reveal you are AI", which contradicts its welcome line.
- Demo budget config is still named after the old models (`DEMO_BUDGET_CENTS_GPT54_MINI` / `…_GPT54`) and
  only caps those two; other agent models fall back to the mini cap.
- Demo buffer, demo rate limiter: per-process in-memory `Map`s. Move to Redis before running more than one replica.
- `app.set('trust proxy', true)` in `main.ts` accepts any `X-Forwarded-For`; tighten once the deploy
  topology is fixed (Cloudflare → nginx → Node).
- E2E tests (`apps/api/test/`) cover only `/demo`.
- `flow_config` is `Record<string, unknown>` on the entity; the agent reads it through zod schemas in
  `store-settings.service.ts`. Some jsonb updates still use `as any`.
- `variants.color` / `variants.size` are reused for non-clothing axes (cosmetics: mask type in `color`,
  SPF in `size`). Move to typed attribute columns when a third vertical lands.
- `product_variants.image_url` is a dead column; per-colour images live in `product_media` keyed by
  `(product_id, color)` and two consumers build the map independently (`catalog.service.ts`,
  `availability.service.ts`). Colour matching there lowercases both sides — catalog sync must keep
  colour casing consistent.
- Shopify sync stores colours in the `size` field (`selectedOptions[0]`).
- Cosmetics demo images come from public CDNs into `test-assets/cosmetics/`; a rotted URL shows as a
  missing image, not a failure.
- `MessageBubble.tsx` (demo widget) shows at most 4 images per message.

## Dev Commands

```bash
# Start database
cd infra/docker && docker compose up -d

# Run migrations
cd apps/api && npx ts-node -r tsconfig-paths/register ../../node_modules/typeorm/cli.js migration:run -d src/database/data-source.ts

# Start backend / admin / marketing site (dev)
cd apps/api && npm run dev
cd apps/admin && npm run dev
cd apps/web && npm install && npm run dev     # http://localhost:4321, Node ≥ 22.23.4

# Build shared package
cd packages/shared && npm run build

# Seed demo stores
cd apps/api && npm run seed:demo:altamen        # also :women-clothes, :cosmetics, :agency (the agency agent's demo)
cd apps/api && npm run backfill:agent-config -- --dry

# Simulator (costs model calls)
cd apps/api && npm run simulate -- --list
cd apps/api && npm run simulate -- --scenario <key>
cd apps/api && npm run simulate -- --tenant demo-altamen --message "Привіт || а чорна є?"
cd apps/api && npm run simulate -- --tenant demo-agency          # the agency packs (agent + attacks)

# One-off agent turn / product attributes
cd apps/api && npm run agent:try
cd apps/api && npm run attributes:extract -- --tenant demo-altamen
cd apps/api && npm run content:eval -- --tenant demo-altamen   # visual check vs confirmed content (paid)

# Unit tests (free)
cd apps/api && npm test

# See and tap the Telegram cards locally with a test bot (free; TELEGRAM_TEST_BOT_TOKEN, never the real bot)
cd apps/api && npm run telegram:cards

# What Mono's subscription API returns (test key, no money moves)
cd apps/api && npm run mono:probe [-- --id <subscriptionId> [--cancel | --remove]]

# Two-factor sign-in: turn it off for someone who lost their phone and codes (or --unlock after failed attempts)
cd apps/api && npm run 2fa:reset -- --email <email>

# A one-time link for an owner to choose their password (also switches a deactivated account on)
cd apps/api && npm run password-link -- --email <email> [--hours 48]

# Personal data scrub, for stores that switched it on: count first (rolls back), then run
cd apps/api && npm run pd:scrub -- --tenant <slug> --dry
```

## Environment Variables (apps/api/.env)

```
NODE_ENV, PORT, DATABASE_URL, JWT_SECRET, JWT_EXPIRES_IN
META_APP_ID, META_APP_SECRET, META_WEBHOOK_VERIFY_TOKEN, META_LOGIN_CONFIG_ID, INSTAGRAM_OAUTH_REDIRECT_URI
INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET (Instagram Login), INSTAGRAM_LOGIN_METHOD (instagram | unified; new connections)
INSTAGRAM_TOKEN_REFRESH_WORKER_ENABLED (daily renewal of Instagram Login tokens; default on, the CLI scripts turn it off)
APP_BASE_URL, BACKEND_BASE_URL, ADMIN_BASE_URL
OPENAI_API_KEY, OPENAI_VISION_MODEL
AGENT_MODEL, AGENT_MAX_STEPS, AGENT_TIMEOUT_MS, AGENT_REASONING_EFFORT, AGENT_TEMPERATURE
AGENT_MAX_CUSTOMER_MESSAGES_PER_HOUR, AGENT_MODERATION, JUDGE_MODEL
INSTAGRAM_DEBOUNCE_MS, INSTAGRAM_COMMENT_GATE_MODEL
ENGAGEMENT_SCREEN_MODEL (the agency agent's engagement screen, rule 7; defaults to INSTAGRAM_COMMENT_GATE_MODEL)
TEAM_ANSWER_MODEL (reads the agency team's «/answer …» in Telegram, stage 3c; defaults to AGENT_MODEL)
CONTACT_BACKGROUND_MODEL (reads an agency contact's earlier conversation into a background, stage 5a; defaults to AGENT_MODEL)
REPLY_DRAFTS_WORKER_ENABLED (hybrid mode's 10-minute check of drafts waiting for the team: reminders, the expiry at 24 h, cards that reached no chat; default on, the CLI scripts turn it off)
TEAM_DELIVERY_WORKER_ENABLED (the 5-minute check that sends a store's team what their Telegram didn't get: lead cards, additions to them, handoff notices; default on, the CLI scripts turn it off)
FOLLOW_UPS_WORKER_ENABLED (the agency agent's 10-minute check that marks quiet leads due a reminder, stage 7; default on, the CLI scripts turn it off)
TEAM_QUESTIONS_WORKER_ENABLED (the 10-minute check of the agency's open questions to its team, the «still paused» reminder after /stop, and the bot's command menu at startup; default on, the CLI scripts turn it off)
ATTRIBUTES_MODEL, ATTRIBUTES_REASONING_EFFORT, ATTRIBUTES_WORKER_ENABLED
HISTORY_IMPORT_WORKER_ENABLED (the Instagram history import cron; default on, the CLI scripts turn it off)
CONTENT_FETCH_WORKER_ENABLED (the Instagram content fetch cron: stories, posts, reels; default on, the CLI scripts turn it off)
PERSONAL_DATA_SCRUB_WORKER_ENABLED (the nightly personal-data scrub for stores that switched it on; default on, the CLI scripts turn it off)
FFMPEG_BIN (optional: an ffmpeg binary for video frames instead of ffmpeg-static's)
CONTENT_VISION_MODEL (the visual check of content, defaults to ATTRIBUTES_MODEL), CONTENT_VISION_REASONING_EFFORT (default low)
TRANSCRIBE_MODEL (customers' voice messages, default gpt-4o-mini-transcribe)
SIZE_CHART_MODEL (vision; reads uploaded size charts, defaults to ATTRIBUTES_MODEL), SIZE_CHART_REASONING_EFFORT (default low)
MONO_PLATA_API_KEY (stores' payments; production only), MONO_PLATA_TEST_API_KEY (the same anywhere else: api.monobank.ua)
BILLING_WORKER_ENABLED (the hourly check of payments at Mono; default on, the CLI scripts turn it off)
TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_BOT_USERNAME
TELEGRAM_TEST_BOT_TOKEN (local only: a test bot for `npm run telegram:cards`)
MAIL_API_KEY (Resend; the password reset email, none sent without it), MAIL_FROM (default «DirectMate <no-reply@directmate.app>»)
DEMO_ENABLED (the public demo routes, paid model calls; default false: they answer 404)
DEMO_DEBOUNCE_MS, DEMO_MAX_MESSAGE_LENGTH, DEMO_RATE_LIMIT_SESSIONS_PER_HOUR, DEMO_BUDGET_CENTS_GPT54_MINI, DEMO_BUDGET_CENTS_GPT54
ENCRYPTION_KEY (64-char hex), INTERNAL_API_KEY, ANTHROPIC_API_KEY (Phase 6)
MCP_ENABLED, MCP_PUBLIC_URL (the MCP host's origin; the connector is `${MCP_PUBLIC_URL}/mcp`), MCP_COOKIE_DOMAIN (production:
directmate.app), MCP_DEV_TENANT_ID / MCP_DEV_TOKEN (development only: a static bearer for MCP Inspector and curl)
TEST_CHAT_DAILY_LIMIT (test messages per store per 24 h; default 100, 0 = no cap)
```

## File Conventions

- Entities: `@Entity('table_name')`, camelCase props, SnakeNamingStrategy handles DB columns
- Migrations: raw SQL in `up()`/`down()`, timestamped filename
- Controllers: `@UseGuards(JwtAuthGuard)`, `@CurrentUser()` decorator for tenant context
- Services: constructor injection, `@InjectRepository()` for TypeORM repos
- Admin pages: TanStack Query for data, Tailwind for styling, existing UI components in `components/ui/`
- Owner-facing copy (admin, setup, owner and manager Telegram messages) calls it «AI-агент» / "AI agent", never
  «бот» / "bot": it's sold as more than a chatbot. The exception is our Telegram bot (@DirectMateBot). Customers
  are told «AI-асистент» by the welcome line (unless an agency store switched announcing off).
- Icons: only from `components/icons.tsx` (Google Material Symbols Rounded, weight 300, imported as SVG components;
  brand logos inline). Never import an icon library directly.
- Setup flow (`/onboarding`, full-screen, outside `<Layout>`): the shell is `pages/onboarding/SetupShell.tsx`; each step in
  `pages/onboarding/steps/` hands its one primary action to the footer with `useSetupStep()`. Primitives (buttons,
  alerts, chips, sheets) are in `components/setup/ui.tsx`, colours are the `dm-*` Tailwind tokens, strings live in
  `i18n/setup/<area>.ts`. The API reports eight steps; the owner sees six (tone inside «Спробуйте AI-агента», Telegram inside
  «Увімкнути AI-агента»). Design source: the «DirectMate Onboarding Design» canvas.
