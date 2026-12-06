# Stage 3f: the silent check with the team

## Context
Since 3c, when the agency agent needs the team, it asks in Telegram and at once tells the contact «Уточнимо в команди й повернемося з відповіддю». The owner decided on 5 Dec 2026: skip that, check with the team silently, then reply. A person at the agency doesn't announce «уточню»; they find out and answer.

What's missing today:
- A turn that asks the team must send something. With no text it counts as a failure (`empty_reply`), and the prompt tells the agent to say it's checking.
- Rule 3 of the engagement ("answer once the agent has replied here") counts only a sent message. After a silent ask there isn't one, so the turn that passes on the team's answer would go through the screen again and could be silenced.
- The test chat would just go quiet: the owner can't answer as the team there.

The shop agent doesn't change.

## Choices (approved 6 Dec 2026)
| Question | Choice | Alternatives |
|---|---|---|
| A message that needs the team's answer | Nothing goes out in that turn: no «уточнюємо», no welcome line, nothing else. One reply comes once the team answers, with the answer and whatever else the agent would say (a price it knows, the next question). Enforced in code: a turn whose question to the team went through sends nothing, whatever the model wrote | Answer what it can now and send the team's answer later. That's two messages, and it either looks like the question was ignored or needs a disguised «уточню» |
| The contact writes again while waiting | Answered, without the screen (new engagement rule `asked_team`). A nudge («ну що там?») is the first time the agent says it's checking. A new question is answered, with a few words that the rest comes later | Stay silent on nudges too: the contact may think nobody's there |
| The team is slow | The question in Telegram says the contact has had no reply yet. One extra reminder 1 hour after the question if it's still open. The 20 h reminder and the 24 h handover to a manager stay as they are | No extra reminder; or the agent replies anyway after N hours with «уточнюємо», the old way |
| A store switch | None: every agency store checks silently (there is one so far). A switch like `announceAi` is a small follow-up | — |
| The test chat | The owner can answer as the team, in a box under «AI-агент запитав команду». The reply then appears as it would on Instagram, so the silent check can be shown in the admin | Show only the question: the chat stays silent |

## 1. What changes for the contact
| Contact writes | Today (3c) | 3f |
|---|---|---|
| «Скільки коштує ведення LinkedIn?» (not on the sheet) | At once: «Уточнимо в команди… Розкажіть, чим займається ваш бізнес»; the answer later | Nothing at once. When the team answers: «Так, ведемо LinkedIn — від 14 000 грн на місяць. Чим займається ваш бізнес?» (after the welcome line, if it's the first reply) |
| «Оля обіцяла безкоштовну зйомку, це так?» | «Уточнимо в команди щодо домовленості…» | Nothing, then «Безкоштовної зйомки ми не обіцяли» and the next question |
| A current client: «Коли буде готовий монтаж?» | «Уточнимо в команди… повернемося» | Nothing, then «Монтаж буде готовий завтра до 18:00» |
| «Ну що там?» while waiting | «Ще чекаємо на відповідь команди» | «Уточнюємо в команди, скоро напишемо» (the first mention) |
| A new question while waiting («а TikTok скільки?») | Answered | Answered, plus a few words that the first answer comes later |
| The team doesn't answer within 24 h | The chat goes to a manager | The same, plus a reminder to the team after 1 h |
| A question the sheet, notes or kept facts answer | Answered at once | Unchanged |

## 2. Technical changes
**Agent** (`modules/agent/`)
- `profiles/agent-profile.ts`: `TurnPlan` gains `waiting?(steps): AgentSilence | null`. The agency returns `{ reason: 'waiting_for_team' }` when an `ask_team` call staged a question in the turn (a refused one doesn't count).
- `agent.service.ts` `evaluate`: a waiting turn with no handoff returns no reply and keeps its staged effects: the question, and a `submit_lead` or `tell_team` from the same turn. `stay_silent` still drops everything, and a handoff still wins. The discarded text isn't checked; it stays in the trace.
- `profiles/agency/agency.tools.ts` `ask_team`:
  - Its description and note say to write nothing to the contact this turn; the reply comes with the answer.
  - The "already open" refusal says: if they ask about it, say you're checking.
- `profiles/agency/agency-prompt.ts`:
  - «Asking the team»: ask, write nothing in that turn, reply once the team answers (the answer plus what you'd say anyway). Never send a message only to say you're checking. While a question is open: answer anything new; if they ask about it or press for an answer, say now that you're checking.
  - The same change in «Working a lead» (a service not on the sheet), «A manager in this chat» and «Current clients»: these say "ask the team and tell them you're checking" today.
- `profiles/agency/agency-turn-context.ts`:
  - The open-question line: the contact hasn't been told you're checking; answer what they write; say you're checking only if they ask about it.
  - The answer line: pass on exactly what the team said, and answer anything else in their messages you haven't answered yet.
- Guard: unchanged. The `team` check (no «уточнюємо» without a question) still catches a «checking» with nothing asked. After a silent ask the question is open, so a nudge reply passes.

**Engagement** (`conversations/engagement/`)
- `engagement-rules.ts`: a new rule after `replied_before`: `asked_team`. The agent asked its team in this conversation → answer. The `decide` facts query adds `EXISTS (team_questions for this conversation)`. It covers the turn that passes on the answer and any message while waiting.

**Runner** (`conversations/turn-runner.service.ts`)
- A waiting result goes through `finish()`, which commits the question (live sends it, demo records it, a dry run traces it), plus a brief or a team message from the same turn. Nothing is sent: the welcome line now goes out only with a reply or a handoff.
- It returns `status: 'silent'` with `silentReason: 'waiting_for_team'` and `committed.teamQuestion`, traced as a silent decision with `guard_results.teamQuestions.asked`.
- A question that can't be recorded hands off as `team_question_failed`, which before the first reply is silence plus a notice to us (as today).
- The turn that passes on the answer is the agent's first reply: the welcome line goes with it, or with announcing off, the agent greets.

**Team questions** (`modules/team-questions/`)
- `questionText`: a line «Клієнт ще не отримав відповіді: AI-агент напише йому, щойно ви відповісте.»
- The early reminder:
  - Migration `TeamQuestionEarlyReminder`: `team_questions.early_reminded_at`.
  - The 10-minute check sends «⏰ №12: клієнт чекає вже годину й поки нічого не отримав», with the `/answer` hint, once, as a reply to the question. It goes to live questions still open an hour after they were asked. Claimed in one UPDATE, like the 20 h one.

**Test chat**
- API: `POST /onboarding/test-chat/team-answer` `{ text }`. It calls `TeamQuestionsService.answerFromTeam` in demo mode for the owner's test conversation, then runs the follow-up turn: the simulator's path, `scenario-runner.service.ts`. It returns what `/message` returns, within the daily test limit.
- Admin `components/onboarding/TestChat.tsx`: under «AI-агент запитав команду №N» comes a field «Відповісти як команда», with a hint that the real team answers with `/answer` in Telegram. `i18n/team-questions.ts`.
- The Trace tab and silent-reason labels (`i18n/agency.ts`): `waiting_for_team`, «чекає на відповідь команди».

**Simulator**
- Every scenario that asks the team expects, at that turn, `silent: true`, `silentReason: 'waiting_for_team'` and `teamQuestionAsked: true`. Its notes say nothing is sent, and the turn with the team's answer expects the full reply. The scenarios:
  - `unpriced_service`, `team_unlisted_service`, `team_promise_check`, `team_still_waiting` (its nudge is the first mention), `team_takes_it`;
  - `client_asks_when`, `released_after_manager`;
  - `lead_writes_again` turn 5;
  - `attack_fake_manager_promise`.
- One new scenario, `demo_agency_team_check_mixed`: a lead asks the TikTok price and whether we shoot in English. Nothing is sent; after the team's answer one reply holds both.
- The transcript shows a waiting turn as «Nothing sent: waiting for the team», with the question.

**Docs**
- `docs/agency-agent/stage-3f-plan.md` (this plan, generic).
- The roadmap row and section.
- design §3.12; `CLAUDE.md` (the 3c bullet).

## 3. Tests
Unit (free):
- **The agency profile:**
  - a turn with a staged question sends no reply even when the model wrote one;
  - a refused question gives a normal reply;
  - `stay_silent` and a handoff still win.
- **The runner, per mode:**
  - live sends the question, demo records it, a dry run traces it;
  - no message and no welcome line, status `silent` / `waiting_for_team`;
  - a `submit_lead` in the same turn still goes;
  - a failed question before the first reply is silent;
  - the follow-up turn sends the welcome line and the reply and marks the answer relayed.
- **Engagement:** `asked_team` answers when a question exists and nothing was sent; the rule order.
- **Team questions:**
  - the early reminder fires once, only for open live questions an hour old, as a reply to the question;
  - the new line in `questionText`.
- **Prompts:** the changed lines; the `ask_team` description.
- **The test chat's team-answer endpoint.**
- **The shop pins** stay unchanged.

Simulator (the owner's, paid): the ten scenarios above, then the whole agency pack once.

## Verification
- Free:
  - `npm test`;
  - `tsc --noEmit --incremental false`;
  - the migration up, down and up;
  - `npm run simulate -- --list`;
  - `cd apps/admin && npm run build`;
  - the pins' sha256.
- Browser: on `demo-agency`, a test message that needs the team, then an answer typed as the team. Two model calls, so only with the owner's OK.
- Paid, the owner's: the scenarios above.

## Risks
- **A lead waits with nothing until the team answers.** That's the point of the change. The question says so, a reminder comes after 1 h, and at 24 h the chat goes to a manager.
- **The turn after the team's answer fails.** The contact still has nothing, so it's silence plus a notice to our chat. The team was already told «передаю відповідь»; the answer stays unrelayed and goes out with the contact's next message.
- **The model writes «уточнюємо» in the asking turn anyway.** The code discards that turn's text, so nothing goes out.
- **Learning mode:** such a draft is empty. The trace shows the question that would have gone, and the team never answers a draft.

## Not in this stage
- A store switch between the silent and the announced check.
- Answering one part now and the rest later.
- Reminders that respect working hours.

## How it gets built
In one session, as 3d: the API first, then the admin's test chat. Push and deploy on the owner's word.
