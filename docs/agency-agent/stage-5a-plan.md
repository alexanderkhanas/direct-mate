# Stage 5a: what happened in the Direct before the agent joined

Approved 6 Dec 2026. Status and what was built: [roadmap.md](roadmap.md#5a-what-happened-before-the-agent-joined).

## Context
An agency store's agent answers in conversations that already exist, not only new ones. Without this stage it knows nothing about them: a store's messages are kept only from the day its owner allowed reading the Direct, and the setup's history import is written for shops (tone, examples and the shop's terms). A lead who asked the price a month ago and comes back with «ми готові, що далі?» is treated as a stranger, and the engagement screen has one message to tell a client from a colleague.

What the owner asked for: each existing conversation qualified, the ones the agent won't answer filtered out, and a summary kept: what was agreed, the stage, anything useful. The limit: an existing conversation may be read, but not saved; only what the agent needs to know about that chat is kept. New conversations are saved as before.

Two reads fill the same record:
- **The batch:** the store's newest 100 conversations, read once at setup (and again on «Прочитати ще раз»).
- **On first contact:** when someone outside those 100 writes, their conversation is read then.

## A pipeline, started by hand
It is built into the product, as the agency's version of the history import, not as a one-off per tenant:
- The data limit is easier to keep: it runs on the server, reads with personal data removed, and keeps only the conclusions. A one-off would pass the conversations through a scratch script and write summaries into production by hand.
- The agent must read the summaries on every turn anyway (a table, the screen, the turn context); the reading half reuses the import's queue, Meta's budget handling and the redaction.
- A tenant runs it more than once: at setup, after a prompt fix, and right before going active.
- The next agency gets it with no work.

What stays manual: a re-read is started by a button, not on a schedule (the owner's permission says the chats are read once at setup), and nothing is applied to Settings by itself.

## Choices
| Question | Choice | Alternatives |
|---|---|---|
| What is kept per conversation | The contact's Instagram id (the key), kind, stage, whose move it was, dates, a 2–4 sentence summary, up to 5 «agreed» and 3 «open» lines. No messages | Keep nothing and read the thread live when the contact writes: nothing stored, but nothing to review before go-live and no list of waiting leads |
| Personal data | Removed before the model reads (names, phones, emails, handles, links), and the summary is cleaned again before saving | — |
| Team and personal chats | The label only, no summary | A one-line summary: easier to review, but it keeps text about private chats |
| Usernames | Kept so the list can be reviewed; the personal-data scrub clears them the store's N days after the read | Never kept: the list can't be checked against Instagram |
| How long summaries stay | Until the read permission is withdrawn or the store is deleted; the scrub leaves them, as it leaves message text once names are out | Expire N days after the read |
| A kind found by the read | A hint to the screen, which still decides on the new messages. Nothing is muted automatically; team and personal contacts get «Не відповідати», which adds them to the never-answer list | Mute team and personal contacts at once (the design's first rule 5): one wrong label silences a lead for good |
| A price or date in a summary | Background, not a fact: the agent never repeats it as agreed and checks with the team | Let the agent quote it: a stale or misread price reaches a client |
| How much the batch reads | 100 conversations × 100 messages for an agency (about three months of a small agency's Direct). Shops stay at 30 × 30 | — |
| A contact outside those 100 writes | Their conversation is read then, once, before the screen; the turn waits up to 20 s | Treat them as new; or read more up front, which is slower and still misses older ones |
| That read fails or takes too long | The turn goes on without a summary, and their next message tries again | Stay silent until it's read: never answers a past client blind, but a returning lead may wait with nobody told |

## What changes
For the agent (examples invented):

| A contact with a summary writes | Before | With it |
|---|---|---|
| A lead from last month: «Добрий день, ми готові, що далі?» | Treated as new: asks the business and the service | Knows the niche, the service, that a price was named and a call offered; asks only what's missing and passes the brief on |
| «То за 12 000, як домовлялись?» | Asks the team, with no trace of any deal | Still asks the team; the question says the earlier chat shows that price |
| A current client: «коли буде монтаж?» | The screen guesses from one message | Read as a client in work: the agent asks the team |
| A colleague: «завтра о 10 на локації?» | May be taken for a client | Read as the team: silent |
| Someone who last wrote a year ago, outside the 100 | A stranger | Their conversation is read when they write, then as above |

For the owner, in Settings → Контакти, «Розмови, що вже були в Direct»: when it was read and how many conversations, «Прочитати ще раз»; counts by kind and «Чекають на відповідь»; a row per conversation (username, kind, stage, whose move, last message date, summary, agreed, open); «Забути» (the row's text goes and no read fills it again) and, for team and personal rows, «Не відповідати».

## How it works
**The batch** (`modules/onboarding/history/history-import.service.ts`, the existing queue): a store whose profile has the runner flag `contactBackgrounds` reads every one-to-one conversation (also those nobody answered; group chats skipped). Per conversation: skipped while Meta's `updated_time` is no newer than its last read, or when the owner forgot it; otherwise the messages are read, redacted, and one model call (`store: false`) reads them; a contact who never wrote a word is `no_words` with no call. Each row is saved as it's done, so a stop at Meta's budget resumes an hour later where it left off. Withdrawing the read permission deletes every row. `POST /onboarding/history/refresh` queues a finished import again (agency stores only).

**The read on first contact** (`FirstContactReader`, from `EngagementService.decide`): a real Instagram turn (live or learning; never the test chat or the simulator) of a store with the flag and the read permission, for a contact with no record not yet checked, once the rules haven't silenced the turn. The conversation is found with Meta's `user_id` filter (the top of the list if the filter is refused); the newest 100 messages older than what we hold are read, since the agent already sees what we hold. Nothing earlier means a new contact: no record, no model call. `customers.background_checked_at` marks the contact checked; a failure, a timeout or Meta's budget pause sets nothing, and the next message tries again. Messages that arrive together share one read.

**The per-conversation reading** (`thread-text.ts`, `thread-reader.ts`): the thread as lines «Контакт» / «Агенція» with a date line per day, each message flattened and cut to 600 characters, the newest 20,000 characters. Output: `kind` (the screen's verdicts), `stage` (`new`, `talking`, `offer_made`, `call_planned`, `moved`, `in_work`, `closed`), `waitingOn` (`agency`, `contact`, `nobody`), `summary`, `agreed[]`, `open[]` in Ukrainian with relative days as dates. Cleaned before saving; label-only kinds keep no text.

**Storage** (`modules/contact-backgrounds/`, migration `ContactBackgrounds`): `contact_backgrounds`, unique on the store, channel and the contact's Instagram id (`customers.external_user_id`), so a row needs no customer record; `customers.background_checked_at`. `GET /contact-backgrounds`, `DELETE /contact-backgrounds/:id`. The scrub clears usernames the store's N days after the read.

**The agent:** the screen is given the background (a block «Before the assistant joined»; it shows who the contact is, but a question about services is still a client's). The agency profile loads it into the turn context; the prompt's «Before you joined» says: don't ask again what it answers, save what still holds to the brief, never confirm its prices or promises (ask the team), the conversation wins over the summary. The guard doesn't change: a summary is no source for prices. The trace records the background and the read.

**Simulator and demo:** a scenario's `contact.background` seeds a background for the simulated contact; four scenarios for the rows of the table above; the demo store's builder adds invented rows.

## Step 2: a settings draft from the same read
Built after step 1, in its own commit: the per-conversation reading also returns what the team said that belongs in Settings (service names and the prices quoted, «що входить» lists word for word, the questions in order, what it declined and how, how it offers a call, the job-seeker and vendor replies); one call at the end groups them into a draft with how many conversations showed each item, shown read-only in Settings → Запуск to copy from.

## Tests
- Free: the reader (lines, dates, redaction, the cleaning); the batch (every thread, `no_words` without a call, unchanged and forgotten skipped, the budget stop, consent off deleting rows, the shop path unchanged); the read on first contact against a fake Graph (a record and the same turn uses it; a new contact checked with none; failures, timeouts and the budget leave the contact unchecked; no read for a muted contact, a wordless message, the test chat, no permission, a forgotten row; two turns share one read); engagement and the profile; the scrub; the shop pins.
- Paid, the owner's: the four new scenarios, then the agency pack.

## Verification
- First: read-only Graph calls on a test account: the `user_id` filter finds one contact's conversation on Instagram Login, and message ids belong to the participants.
- Free: `npm test`, `tsc`, the migration up/down/up, `npm run simulate -- --list`, the admin build.
- Browser: the card on `demo-agency` with invented rows: filters, «Забути», «Не відповідати».
- In production, after deploy: switch the tenant to the agency profile, press «Прочитати ще раз», read the list. The card says how many rows matched contacts already held; zero would mean the participant ids aren't the webhook ids.

## Risks
- A wrong summary misleads the agent: it's labelled background, its prices and dates go through the team, the list is there to review, «Забути» removes a row.
- A lead read as team: the screen still reads the new messages, and a silenced message with a price or service word already asks the team «Відповідати цьому контакту?».
- A name slips into a summary: redaction before, cleaning after, every summary in the list. A name written mid-sentence in lower case can still get through.
- Meta's budget: a big read may take several hours, pausing an hour at a time; while paused, a read on first contact is skipped.
- A slower first reply for a contact with an earlier conversation: up to 20 s for the read and the summary.
- What isn't read: voice messages, photos and shared posts (text only), and messages older than the newest 100 in a long thread.

## Not in this stage
A scheduled refresh; filling Settings from the draft with one click; catch-up drafts for waiting leads and `agency:report` (the rest of stage 5).
