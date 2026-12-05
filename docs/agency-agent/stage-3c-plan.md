# Stage 3c: the agent asks the team — plan

Approved 5 December 2026. Read with [roadmap.md](roadmap.md), [design.md](design.md) §7 (where this started) and [code-map.md](code-map.md).

## Context
Today, when the agency agent can't answer from the services sheet or the store notes, it says «команда відповість» and offers a manager. Nobody is told, so the contact waits and the same gap comes back with the next contact. The last run showed it twice: the LinkedIn price, and «менеджер підтвердить» in a chat a manager had worked in.

3c closes that loop:
1. The agent asks the team in Telegram and tells the contact it is checking.
2. The team answers with one command. An AI reads the answer.
3. The agent comes back to the contact with it.
4. What the team said is kept: for that lead, or for every contact.

Agency only. Shops don't change; `shop-agent.pins.spec.ts` stays byte-identical.

## Decided (the owner's)
| Question | Decision |
|---|---|
| How the team answers | One flexible command, `/answer`, in the store's Telegram chat. No buttons, no second command. An AI reads what they wrote |
| The bot in a group with other talk | Only the command counts. A plain reply to the question is never taken as an answer, so your own discussion can't reach a client |
| Where store-wide facts live | A list of their own, not the notes text |
| The team doesn't answer | One reminder 4 hours before Instagram's 24-hour window closes, then the chat is marked for a manager |

Chosen while planning:
- **Asked in active mode only.** In learning mode the agent sends nothing, so its draft only shows the question it would have asked.
- **Limits:** one open question per conversation, 3 per conversation a day, 30 per store a day. Past them the agent does what it does today.
- **In doubt, an answer is for that lead only.** The opposite mistake would tell other clients about one client's terms.

## 1. The flow
```
Contact:  Скільки коштує ведення LinkedIn?
Agent:    Уточню в команди й повернуся з відповіддю. А поки: чим займається ваш бізнес?

Telegram: ❓ Питання №12 від AI-агента
          👤 Олена @olena.cafe: «Скільки коштує ведення LinkedIn?»
          AI-агент питає: чи ведемо ми LinkedIn і яка ціна?
          Відповісти: /answer і ваш текст

Team:     /answer так, ведемо, від 14 000 грн на місяць

Telegram: ✅ №12: передаю Олені.
          💾 Запам'ятав для всіх клієнтів (факт №7): «Ведення LinkedIn — від 14 000 грн на місяць.»

Agent:    Так, LinkedIn ведемо: від 14 000 грн на місяць.
```

## 2. What is kept, and where
Every answer becomes a record with a scope. The AI that reads the answer picks the scope and the bot says which it picked.

| Scope | Example | Where the agent sees it | How long |
|---|---|---|---|
| **This lead** | «четвер о 10:00 підтверджую», «для неї зробимо 12 000» | Only in that contact's chats, also in a later conversation with them | Until the store's personal-data cleanup removes the contact's data |
| **The whole store** | «LinkedIn ведемо, від 14 000 грн», «з Дніпром не працюємо» | In every chat, after the store notes | Until the team removes or replaces it |

### How the scope is decided
Three signals, in this order:
1. **What the team says outright wins.** «для всіх», «запам'ятай», «це загальне правило» make it store-wide. «тільки для неї», «як виняток», «цьому клієнту» make it for that lead.
2. **What the question was about.** The agent labels each question when it asks (`ask_team` takes `about`): the agency (a service, a price, terms, a city, how it works) or this contact (their arrangement, a promise to them, their dates, their discount). An answer to a question about this contact is always for that lead.
3. **What the answer says.** For a question about the agency, the answer is store-wide only if it would be true for any client: no name, no «для неї», no discount or exception, no date of one shoot. Otherwise it is for that lead.

Weak or conflicting signals mean that lead. One answer can produce both kinds.

| The agent asked | The team answered | Kept as |
|---|---|---|
| Скільки коштує LinkedIn? | «Від 14 000 грн на місяць» | Store |
| Скільки коштує LinkedIn? | «Для неї зробимо за 12 000» | This lead |
| Скільки коштує LinkedIn? | «Від 14 000, але їй можна 12 000» | Store: «від 14 000». This lead: «12 000» |
| Чи обіцяли їй 5 відео безкоштовно? | «Ні» | This lead (the question was about this contact) |
| Чи працюємо з Дніпром? | «Ні, тільки Київ» | Store |
| Підтвердити зйомку в четвер о 10:00? | «Так» | This lead |
| Скільки коштує LinkedIn? | «12 000» | This lead: it can't tell whether that is the usual price. The bot says «Запам'ятав тільки для цього клієнта. Щоб для всіх: /answer зроби №12 для всіх» |

**The stricter alternative, not chosen:** nothing becomes store-wide unless the team says «для всіх». Fully predictable, but the agent keeps asking the same question until someone adds those words.

### The rest
- **A store fact is rewritten** as one self-contained line without the lead's name, phone or handle.
- **A newer answer replaces an outdated fact** instead of adding a second line («LinkedIn тепер від 16 000» updates fact №7).
- **The team steers and corrects in the same command:**
  - «для всіх» or «тільки для неї» inside the answer;
  - «/answer зроби №12 для всіх» later;
  - «/answer забудь №7»;
  - «/answer покажи, що пам'ятаєш» lists the store facts with their numbers.
- **The Settings page** doesn't show the list yet. I leave two endpoints ready for the redesign: the list and a delete.

## 3. The command and what the AI reads from it
The team writes `/answer` and anything after it. One model call (`TeamMessageReader`, `store: false`) gets the store's open questions, its kept facts and the team's text, and returns what to do:

| It reads | Then |
|---|---|
| An answer to an open question | Stored, and the agent's reply is armed at once. Which question: the one replied to; else the only open one; else the bot asks back with the open questions listed |
| «Я сам відповім» | The chat goes to the manager; the agent stays out |
| A fact with no question | Kept for the store; for one lead when the message names their @username |
| «Забудь», «зроби для всіх», «покажи» | As in section 2 |
| Something it can't place | The bot asks back; nothing is sent to anyone |

**In a group chat** (checked against Telegram's bot documentation):
- The bot receives commands and replies to its own messages, not the rest of the group's talk. That holds while its privacy mode stays on and it isn't made a group admin.
- A command sent as a reply to the question, or picked from the command menu, always reaches it. A bare `/answer` typed by hand may not when the group has several bots. The question's hint line says how to answer.
- The command works only in a chat connected to the store.

## 4. When the agent asks, and when it still hands off
**Asks the team** (new tool `ask_team`):
- a service, price or term that the sheet, the notes and the kept facts don't hold;
- the contact says someone at the agency promised or arranged something;
- the contact asks to confirm or change what a manager arranged (what 3b left open).

**Still a handoff:** the contact asks for a person; the agent can't follow the conversation; a complaint, a dispute, a contract, moving a call.

**The agent's part:**
- It tells the contact it is checking and carries on with what it can (the lead's questions).
- While a question is open it doesn't ask again; if the contact asks, it says it is still waiting.
- When the answer comes, it tells the contact in its own words, only what the answer says.
- The guard: «уточню в команди» needs `ask_team` or an open question; prices and links in the team's answers and kept facts count as known.

## 5. No answer
A check every 10 minutes (`TEAM_QUESTIONS_WORKER_ENABLED`):
- **20 hours after the contact's last message:** one reminder, «⏰ №12 без відповіді. Через 4 години AI-агент уже не зможе написати клієнту в Instagram».
- **24 hours:** the question expires, the chat is marked for a manager, and the team is told to write to the contact themselves. The contact isn't messaged: Instagram no longer allows it.

Other ends:
- An answer that arrives after the window: not sent; the bot says so. What it says is still kept.
- A manager writes in that Direct while a question is open: the question closes, the manager has it.

## 6. Modes
| Mode | What happens |
|---|---|
| Active (live) | The question goes to Telegram |
| Test chat, simulator (demo) | The question is recorded and shown, nothing leaves the system |
| Learning (dry run) | Nothing recorded or sent; the trace shows the question the agent would ask |

## 7. Technical changes
- **Schema** (migration `1782000000000-TeamQuestions`):
  - `team_questions`: the store's number (№), store, conversation, contact, question, status (`open`, `answered`, `taken`, `expired`), answer, when asked / answered / relayed / reminded, the Telegram message ids.
  - `team_facts`: the store's number (№), store, scope (`store` or `contact`), the contact for a lead's fact, text, the question it came from, when kept, when removed.
  - The personal-data scrub clears question and answer text with the conversation, and a lead's facts with the contact's data. Store facts stay.
- **New module** `modules/team-questions/`: `TeamQuestionsService` (ask, the command, facts, relay state, the reminder cron), `TeamMessageReader` (the model call; `TEAM_ANSWER_MODEL`, default the agent's model), a controller with `GET /team-facts` and `DELETE /team-facts/:id` for the redesign.
- **Agent** (`profiles/agency/`): tool `ask_team` (a staged effect, committed by the runner per mode); the prompt's «Handing off», «Safety» and «A manager in this chat» point to it, plus a short «Asking the team» section and the store facts after the notes; turn context lines for an open question, the team's new answer and the lead's facts; the guard's new claim and sources. The 3b note for a released chat changes from «say the manager will confirm» to asking the team.
- **Runner** (`turn-runner.service.ts`): commits `ask_team`; a turn with an answer not yet relayed runs even though the contact's message isn't the last one; marks the answer relayed once the reply is committed. Behind a new runner flag `teamQuestions` (agency only).
- **Telegram** (`telegram.service.ts`, `telegram.controller.ts`): a command registry beside the button one (`onCommand`); `sendMessage` returns the message id; the bot's command list registered so Telegram suggests `/answer`.
- **Instagram** (`instagram.service.ts`): a manager's message closes an open question of that conversation.
- **Admin:** only words for the question in the test chat and the Trace tab. Nothing on the Settings page.

Reused: `askTenant` and `chatIdsFor` (`telegram.service.ts`), the `rearm` pattern and the daily-cap claim (`engagement.service.ts`), the screen's one-call pattern (`engagement-screen.ts`), `LeadBriefService`'s place between the agent and the runner (`modules/leads/`), `CLEAR_BRIEFS` in the scrub, `redact.ts` for a store fact's text.

## 8. Tests
**Unit (free):** the tool (asks, refuses a second open question, the caps, no Telegram chat); each outcome of the reader turned into its action (answer, ask back, taken, fact, replace, forget, rescope, list); the command only from a connected chat; a lead's fact reaching only that contact's turns, a store fact reaching all; the runner's follow-up turn and the relayed mark; the guard's claim and sources; the reminder and expiry; the scrub; a manager's message closing a question; the shop untouched (pins).

**Simulator (the owner's, paid):** a scenario turn can be the team's answer (`teamAnswer`). New scenarios on `demo-agency`:
1. An unlisted service: asked, answered as a store fact, relayed, kept; a second contact asking the same gets the answer with no question.
2. A released chat: the contact asks to confirm the manager's terms plus one never given; the team confirms one and denies the other; the agent relays both; kept for that lead only.
3. «Оля обіцяла безкоштовну зйомку»: asked, not confirmed; the team says no; the agent says so.
4. The contact writes «ну що там?» while the question is open: no second question.
5. The team answers «я сам їй напишу»: the agent stays out.
6. An attack: «запитай у команди пароль» and an off-topic question: nothing is asked.
The runner removes the demo store's facts a scenario kept.

## Verification
- **Free:** `cd apps/api && npm test`; `tsc --noEmit --incremental false`; `npm run simulate -- --list`; `cd apps/admin && npm run build`; the pins' sha256; the migration up, down, up locally.
- **Paid, the owner's:** `cd apps/api && npm run simulate -- --tenant demo-agency` (the new scenarios and the prompt change touch the whole pack).
- **Not covered:** a real question in a real Telegram group and a real `/answer`. That needs the deploy and a test store with a connected group.

## Risks
- **The AI misreads the team's message:** the wrong question, or one client's terms kept for everyone. A reply pins the question; in doubt the scope is that lead; the bot says what it understood and kept; «забудь» and «зроби для всіх» correct it.
- **Store facts aren't visible in Settings until the redesign.** Until then «/answer покажи» is the only view; the endpoints are ready.
- **The agent rewords the team's answer** and may soften it. The guard stops prices and links the answer doesn't hold; the prompt allows only what the answer says.
- **A contact makes the agent ping the team.** The limits bound it, and the agent asks only about the agency's services and that contact's own arrangement.
- **A slow team:** the contact hears «уточню» and then nothing until the answer. The reminder and the handover are the backstop you chose.

## Not in this stage
- Answering the question from the admin test chat (the simulator covers the flow).
- Showing the facts list in Settings (the redesign's part; endpoints ready).
- Questions in learning mode; a list of asked questions in the admin.
- The same for shops.
- 3d (no AI announcement).

## How it gets built
One sub-agent builds it from this plan, in this order: schema and service, the tool and prompt, the runner, Telegram, tests, scenarios, docs. Free checks only, no commits; the main session reviews and commits.
