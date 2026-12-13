# Stage 7: a reminder to a lead who went quiet

Approved on 13 Dec 2026. The roadmap's stage 7 has the status and what was built.

## Context
An agency's managers remind a lead who stopped answering («Нагадуємо про себе»), and the first agency planned the same for the agent. The agent sends one short reminder, picking up where the conversation stopped. In hybrid mode the reminder is a draft like any other reply: nothing goes out without the team's approval.

**The owner's concern:** the funnel moves leads to Telegram (the agent asks for a nick, the team continues there), so the agent can miss what happened there and remind about a topic that is settled. The worst case is a lead answering «Я вже писав вам у тг». In the first agency's own Direct, about a third of its leads ended with the lead not answering the agency's last message, and some of those had already moved to Telegram or a phone: exactly that case.

**Limits from the code and from Meta:**
- Instagram lets a business write only within 24 h of the contact's last message. Our send carries no message tag, and an automated message can't use the human-agent tag.
- Nothing tracked "the agent is waiting for the contact".
- The runner refused a turn whose last message is the agent's (`nothing_to_answer`), except a team answer still to pass on.

## Business decisions

| Question | Decided | Alternative |
|---|---|---|
| When | After N hours without an answer to the agent's message, 4 suggested, a store setting from 1 to 20, off unless set. Only within the store's reminder hours, a setting too, 10:00–20:00 by default (the owner's call); one that falls outside waits for the start. Never started later than 20 h after the contact's last message: the team has 4 h to approve within Instagram's 24 h. | — |
| How many | One per conversation. | One per silence: pushier. |
| Who gets one | A prospective client whose brief isn't with the team yet. Once it is, the team has the contact and may already be talking to them in Telegram: the stale case. | Also after the brief, when the lead chose to stay in Instagram. |
| Who writes it | The agent, from the conversation: it picks up the open question or offer, and may decide none fits. One model call per reminder. | A fixed text: the same words to everyone, and it can't tell a finished conversation from an open one. |
| Active mode | The reminder goes at its time; nothing to the team. It shows in the conversation and on the Trace tab. | A line in the Telegram chat for each. |
| Hybrid mode | A draft card «🔔 Нагадування» with the usual buttons; approved, it goes at once, without the 2–15 minutes (they mimic typing a reply; a reminder is late by design). | — |
| «Я вже писав вам у тг» (any message) | The agent thanks them, says the team carries on there and stops qualifying. If the brief isn't with the team yet, it asks once for the nick they wrote from and submits the brief, so the team can join it to what they said here. | Thank and stop: the team doesn't learn what the lead told the agent. |

**Layers against a stale reminder:** code (no reminder after the brief went to the team or a manager wrote in the Direct; none for a muted contact, a current client, a job seeker or a vendor; none while the agent waits for its team or a draft is open), the model (silent when it pointed them elsewhere or the conversation ended), hybrid mode (the team sees every reminder first), and the prompt rule above for what is left.

## How it works
- **The trigger is a row, not a timer.** A 10-minute check finds conversations due a reminder, writes a `follow_ups` row (`due`) and sets `reply_due_at = now()`. The 1-second poller takes it from there: active mode runs the usual live turn; hybrid mode goes through `answerHeld` → `ReplyDraftsService.next` → a held turn → a card. The pattern of the team's `/answer`: the turn runs on data in the database, not on an input flag.
- **The runner** lets the turn through when a reminder is due, though the agent's message is the last one (the exception `relaying` has). The engagement rules answer it through rule 3; a mute still wins. The agent gets a turn-context line (the reminder, since when) and writes the reminder or calls `stay_silent` with `no_reminder`.
- **A reminder turn says nothing but the reminder.** A failure, a twice-failed guard or a handoff sends nothing: no handoff line out of the blue. The row is closed with the reason; the trace keeps it.
- **The row's outcome:** active `sent`, `silent` or `failed`; hybrid `drafted` with the draft's id, then `sent` when the draft goes out; the contact or a manager writing first, or a turn that never ran, `cancelled`; the contact writing after a sent reminder sets `answered_at`. No text, so the scrub needs nothing new.
- **Eligibility, one SQL per store per tick:** an agency store (runner flag `followUps`) active or hybrid with the reply permission, `engagement.followUp` set, under 30 reminders in 24 h, inside its hours; an Instagram conversation in the agent's hands, no timer, no turn running, no reminder yet; the last delivered message the agent's and older than N hours; the contact's last message under 20 h; no open draft, open team question or answer still to pass on; the brief not submitted and not a job seeker's or vendor's; the contact not muted; the screen didn't read them as a current client, job seeker or vendor.

## Commits
1. The reminder: migration `1783300000000-FollowUps`, `modules/follow-ups/`, the setting, the runner, the agent's prompt and turn context, the channel, the admin card, the Trace tab.
2. Hybrid mode's card: `reply_drafts.quiet_since` (migration `1783400000000`), the card's words, no delay for an approved reminder, the team's reminders worded for it.
3. The simulator's `followUp` turn and fact, four scenarios, the docs.

## Risks
- Night and weekends in hybrid mode: a card nobody approves expires with Instagram's window.
- Reminders from a person after 24 h stay the team's, by hand.
- A conversation the model misreads may get a reminder after «подумаю»; in hybrid mode the team sees it first.
- The strict schema: rolling back past this stage means removing `engagement.followUp` first.
