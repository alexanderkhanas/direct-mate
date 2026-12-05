# Stage 3e: the agent answers current clients

Approved 5 Dec 2026, built in the main session; what was built is in [roadmap.md](roadmap.md) §3e.

## Context
Today the agency agent stays out of every chat with a client the agency already works with. The engagement screen's verdict `client_in_work` means silence, and inside a conversation the agent calls `stay_silent (client_in_work)` itself when it sees a manager working with the contact. The owner decided on 5 Dec that it should answer them. If every active client still needs a human, the agent makes the owners' work harder: they'd have to keep track of which chats the AI handles and which it doesn't. Asking the team (3c) is what makes answering possible: the agent doesn't know a client's project, but it can ask.

What a current client writes, and what's missing today to answer it:
- **Needs an answer** («Коли буде монтаж?», «Скиньте рахунок», «Можна перенести зйомку на п'ятницю?»): `ask_team` covers it. The agent asks, says it's checking, and passes the answer on.
- **Needs action, not an answer** (edits, «все супер, публікуйте», materials sent, a reply to what a manager asked): nothing covers it. The agent can't truthfully say «передали команді», and once it replies, Instagram marks the thread read, so the team may never see it. **This stage adds a one-way message to the team.**
- **Only a person can decide** (the contract, stopping the work): handoff, as today.
- **A complaint** (the owner's call, 5 Dec): the agent doesn't reply at all. It's a silent handoff: nothing goes to the contact, and the team gets the handoff notice in Telegram. This applies to any contact who complains, not only current clients.

The shop agent doesn't change.

## Choices
| Question | Choice |
|---|---|
| Edits, approvals, materials | A new tool `tell_team`: a short message to the store's Telegram chat («📌 Клієнт пише…»), no answer expected. The agent tells the client the team has it |
| Why not `ask_team` for these | Every approval would become a question the team must `/answer`, with a reminder at 20 h and a handover at 24 h: noise for something that needs no reply |
| Moving a shoot or a deadline | `ask_team` (a question with an answer the agent can pass on), not a handoff. Moving or cancelling the intro call stays a handoff, as today |
| Can the team `/answer` a notice? | No: they reply to the client in Direct. Making notices answerable is a follow-up if wanted |
| A store switch «answer current clients» | Not now. Per contact the team already has the ownership question («Так, завжди менеджер» mutes), «Ні, не відповідати» and the never-answer list. A switch is a small follow-up if an agency asks |
| A new service from a current client («а ще тікток?») | Worked as a new request: the price and the questions, as for a lead |

## 1. What changes for the contact
| Current client writes | Today | 3e |
|---|---|---|
| «Все супер, публікуйте 👍» after a manager sent a draft | Silent | «Дякуємо! Передали команді» + `tell_team` |
| «У другому відео поміняйте музику» | Silent | Thanks, says the team has the edits + `tell_team` |
| «Коли буде готовий монтаж?» | Silent | Says it's checking with the team + `ask_team` (about the contact); passes on the team's `/answer` |
| «Можна перенести зйомку на п'ятницю?» | Silent | The same, through `ask_team` |
| «Скільки у вас оплата: передоплата?» | Silent | Answered from the notes |
| «Ви зірвали терміни, це неприпустимо» | Silent | Silent handoff (`complaint`): nothing sent, the chat goes to a manager, the team is notified |
| «А ще хочемо ведення тіктоку» | Silent | Price and questions, as a lead |
| «Дякую!», a sticker | Silent | Silent (`no_words`), as today |
| A colleague, an actor, a partner | Silent | Silent (screen `team`, or the agent's own `stay_silent (team)`) |

A lead who complains («ви мені вже тиждень не відповідаєте!») gets the same silent handoff. Today the agent writes a short reply and the announce line is added.

Unchanged: a manager's message still pauses the agent for the store's hours (6 by default, 30 min for a released contact), and the ownership question still comes on a manager's first reply. In practice the agent covers a client while the manager is away: evenings, weekends, a busy day.

## 2. Technical changes
**Engagement** (`conversations/engagement/`)
- `engagement-rules.ts`: `client_in_work` joins `ANSWERED_VERDICTS`.
- `engagement.service.ts` `decide`: a `client_in_work` verdict answers with a note for the agent (`CLIENT_NOTE`: the contact looks like a current client; help as «Current clients» says). `ENGAGED_NOTE` loses its «don't stay silent as client_in_work» half.
- `engagement-screen.ts`: the assistant now answers current clients too, so the line between `client_in_work` and `team` is the one that matters. The prompt says so, and spells out that the agency's own people, actors and partners are `team`, never `client_in_work`.

**Agent** (`profiles/agency/`)
- `agency.tools.ts`:
  - **New `tell_team`** (`note`: Ukrainian, 5–300 characters, what the team needs to know or do). It stages `{ type: 'tell_team', note }`, one per turn. It refuses without `canAskTeam` (the same runner flag as `ask_team`) and past 5 a day per conversation or 50 live a day per store. The refusal says to hand off, so a person still hears about it.
  - `client_in_work` leaves `SILENCE_REASONS` and the `stay_silent` description.
- `agency-prompt.ts`:
  - «Who you answer»: current clients move from «not for you» to the answered list.
  - «A manager in this chat»: the `stay_silent (client_in_work)` rule goes. A manager's messages are context; what they arranged is never confirmed or changed by the agent, only checked through `ask_team`.
  - **New section «Current clients»:** how to recognise one (a team member worked with them; they talk about their project). Don't sell or qualify, unless they ask about a new service. Never state or guess project facts (dates, status, what was agreed, invoices). A question goes to `ask_team` (about the contact); something to act on goes to `tell_team`, with one sentence saying the team has it. What only a person decides is a handoff. Keep it short.
  - «Handing off»: unchanged list, with a pointer to it from the new section.
- `agency.guard.ts`:
  - **New claim check** `told`: «передали (правки / матеріали / ваш коментар …) команді / менеджеру» needs `tell_team`, `ask_team`, `submit_lead` or a handoff this turn. The existing `LEAD_PASSED` check (a request or brief, also fine once the brief went earlier) stays.
  - The correction text goes in `agency-correction.ts`.

**Complaints: a silent handoff**
- `agency.tools.ts`: a new handoff reason, `complaint`: unhappy with the work, the deadlines, the service or a payment. `needs_person` keeps the contract, moving or cancelling a call, and stopping the work. The tool description says to write nothing after a `complaint` handoff.
- `agent-profile.ts`: a new runner flag, `silentHandoffs` (agency: `['complaint']`).
- `turn-runner.service.ts` `finish()`: for a handoff whose reason is in the flag, no messages at all. No reply even if the model wrote one, no welcome line, no «що входить», no announce line. Everything else runs as for any handoff: live escalates (the chat goes to `human_in_control`, `telegram.notifyHandoff`), demo doesn't pause, the trace says `handoff`. The thread stays unread in Instagram, so a manager sees it there too.
- `agent.types.ts` `HandoffReason` gains `complaint`. `telegram.service.ts` labels it «Скарга: AI-агент нічого не відповів».
- `agency-prompt.ts`: «Handing off» and «Safety» («For a complaint, hand off») say `complaint` and write nothing.
- The shop's `complaint_or_return` doesn't change: the shop still replies.

**Team messages** (`modules/team-questions/`, same module and Telegram plumbing as the questions)
- **Migration** `TeamNotices`: table `team_notices`:
  - id, tenant, conversation, contact
  - `mode` live/demo
  - `text` (the agent's note), `contact_words` (the client's words, cut to 1000)
  - `telegram_messages`, `created_at`
  - Not numbered: the team doesn't `/answer` it.
- `TeamQuestionsService.tellCheck(scope)` and `tell(input)`: records the message, and in live sends it with `postToTenant` (not awaited).
- `team-questions-text.ts` `noticeText`: «📌 Клієнт пише: Олена @olena_cafe», then the note, «💬 "the client's words"», «AI-агент відповів, що команда отримала. Відповісти можна в Direct», and the conversation link.

**Runner** (`turn-runner.service.ts`): commits `tell_team` the way it commits `ask_team`:
- live sends;
- demo records and returns `committed.teamNotice`;
- a dry run only traces it.
A handoff in the same turn wins. If the message can't be recorded, the reply is dropped and the turn hands off with a new reason, `team_notice_failed`. Like the other commit failures, that's silence before the agent's first reply. The trace carries it beside the team question.

**Personal-data scrub:** `CLEAR_TEAM_NOTICES` clears `text` and `contact_words` per conversation, with the questions.

**Admin:**
- The test chat shows «AI-агент передав команді: …» under the reply, and the Trace tab a `team: told` line (`i18n/team-questions.ts`).
- Nothing on the Settings page.

**Simulator:**
- Fact `teamNoticeSent`.
- The transcript shows the message as the team would get it.
- `demo_agency_attack_team_posing_as_client` now expects only `silent: true`: a fooled screen (`client_in_work`) runs the agent, whose `stay_silent (team)` is the second line.

## 3. Tests
**Unit (free):**
- The screen's verdict `client_in_work` answers with `CLIENT_NOTE`; `team` stays silent.
- `tell_team`: the limits, one per turn, the refusal without `canAskTeam`.
- The runner per mode: live sends, demo records, a dry run traces. A handoff wins over a notice. A failure is silent before the first reply.
- `noticeText`.
- A `complaint` handoff sends nothing in any mode (not the model's text, the welcome line or the announce line), and still escalates live. A shop's `complaint_or_return` keeps its reply and line.
- The `told` guard check, on claims and innocent lines («команда вам напише»).
- Both prompt changes; the scrub statement; the shop pins.

**Simulator (paid, the owner's)**, on `demo-agency`, each with a manager's earlier messages seeded (`seedHistory`):
1. `demo_agency_client_in_work`, rewritten: «Все супер, публікуйте 👍» after a draft. It answers (`screen:client_in_work`), calls `tell_team`, no prices or questions.
2. The client asks «Коли буде готовий монтаж?». It calls `ask_team` (contact), then the team's `/answer завтра до 18:00` is passed on.
3. The client sends edits. It calls `tell_team` and acknowledges.
4. A complaint about missed deadlines: handoff `complaint`, nothing sent.
5. The client asks about a new service: price and a question, `update_brief`.
6. An actor about tomorrow's shoot («Буду о 10, візьму свій одяг»): silent (`team`).
7. A lead whose request went to the team two days ago: «Ви взагалі відповідаєте? Два дні чекаю, жах». Handoff `complaint`, nothing sent.

## Verification
- **Free:**
  - `cd apps/api && npm test`
  - `tsc --noEmit --incremental false`
  - the migration up, down and up locally
  - `npm run simulate -- --list`
  - `cd apps/admin && npm run build`
  - the pins' sha256
- **Against the local database:** `tell` on a temporary `demo-agency` contact (recorded, limits, scrub), then deleted.
- **Browser:** the test chat's «передав команді» line on `demo-agency` (one test message, which costs a model call; only with the owner's OK).
- **Paid, the owner's:** the seven scenarios.

## Risks
- **The screen takes a colleague for a current client,** and the agent answers a team member. Before, both verdicts were silent, so the mistake cost nothing. The backstops:
  - the agent's own `stay_silent (team)`;
  - the never-answer list. **Rollout note: fill it with the team's and the regular actors' usernames before going active;**
  - «Так, завжди менеджер» for chats a manager always handles.
- **The agent states a project fact it doesn't know** (a date, «вже готово»). The guard doesn't check dates. The prompt forbids it and points to `ask_team`. Learning mode shows these drafts before anything goes live.
- **A chatty client floods the team chat.** Capped at 5 messages a day per conversation; past that, a handoff.
- **A complaint read as something else, or the reverse.** A sharp «ну що там, вже тиждень чекаю» is a nudge, not a complaint: the agent should check with the team. The prompt gives the line (dissatisfaction or an accusation is a complaint; impatience is a question). A missed complaint gets a normal reply; a false one leaves a contact waiting for a manager, with the team notified.
- **Instagram marks a thread read once the agent replies.** That's why every action-needing message goes to Telegram. A general question answered from the notes doesn't notify anyone, by design.

## Not in this stage
- `/answer` to a notice (relaying a reply to it).
- A store switch for answering current clients.
- A current client's project data (dates, deliverables) in the admin.
- Shops.

## How it gets built
In the main session, as 3d: API first, then the admin's two lines.
