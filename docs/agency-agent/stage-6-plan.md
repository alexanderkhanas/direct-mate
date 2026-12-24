# Stage 6: hybrid mode, the reply delay and `/stop`

Approved on 10 Dec 2026. The roadmap's stage 6 has the status and what was built.

## Context
On the call of 10 Dec 2026 the first agency agreed to launch in **hybrid mode**: the AI agent drafts each reply, the team approves or corrects it in Telegram, and only an approved reply reaches the client. The mode didn't exist. Three more things from the call need code or settings:
- replies go out 2–15 minutes after the client's message, not at once;
- a `/stop` command in the bot pauses the agent in any mode, even mid-send;
- no prices named to clients (decided: per service in «Ціни», no code).

Decided with the owner before the plan: feedback is a plain reply to the draft; an approved reply waits out the delay; `/stop` is a standalone command, unrelated to the mode.

## What the team sees

**A draft card** in the store's Telegram chats, about half a minute after the client's last message:

```
📝 Чернетка відповіді · Олена @olena.cafe

Клієнт:
«Скільки коштує ведення тіктоку? / І які терміни?»

AI-агент відповість:
«Вітаю! Вартість залежить від задачі…»

Окремим повідомленням: «Що входить» (TikTok)
Щоб змінити, натисніть «Переробити» або дайте відповідь на це повідомлення.
https://platform.directmate.app/conversations/…

[✅ Надіслати]  [✏️ Переробити]  [🚫 Не надсилати]
```

The card is edited in place as its state changes:

| What happens | The card says | Buttons left |
|---|---|---|
| «Надіслати», delay not over | ✅ Схвалено (Оля) · надішлю о 14:32 | 🚫 Не надсилати |
| Sent | ✅ Надіслано о 14:32 · схвалено: Оля | none |
| A reply to the card with feedback | ✏️ Переробляю: «коротше, без ціни» → then «Замінено новою чернеткою ↓» | none; the new card arrives as a reply |
| «Переробити» tapped | unchanged; under it «✏️ Оля, що змінити в цій відповіді?», with the reply box of whoever tapped open | unchanged |
| «Не надсилати» | 🚫 Не надіслано (Оля) | none |
| The client writes again | ↩️ Клієнт написав ще: нова чернетка нижче | none |
| A manager writes in the Direct | 👤 Менеджер відповів сам: чернетку скасовано | none |
| 24 hours pass | ⌛ Не надіслано: минуло 24 години | none |
| `/stop` | ⏸ AI-агент на паузі: не надіслано | none |

- **Reminders** as replies to the card: after an hour without a decision, and 4 hours before Instagram's 24-hour window closes.
- **No card** when the agent stays silent (team chatter, emoji) or silently asks the team (`ask_team`): those work as in active mode. The reply built from the team's `/answer` is a draft like any other.
- **A handoff sends the client nothing in hybrid mode:** the team gets the usual «Потрібен менеджер» notice and answers.
- **`/stop`:** «⏸ AI-агент на паузі: нічого не надсилає. Увімкнути: /resume». One reminder after 2 hours if still paused. `/resume` returns the mode it had and picks up what clients wrote meanwhile.

## How it works

**A fourth operating mode, `hybrid`** («Гібридний»), agency stores only for now. It needs what active needs: Instagram, valid settings, a Telegram chat, the reply permission.

**A draft is a held turn, committed on approval.**
- The runner runs the turn as live but stops before committing anything, and stores the outcome (reply, staged effects) in a new table `reply_drafts`.
- On approval the stored outcome goes through the normal `finish()` in live mode. So the reply, «що входить», a lead card and a message to the team all happen together, exactly as in active mode. This is design §3.11's approach.
- A turn that sends the client nothing (silence, a silent question to the team, a handoff) is committed at once, as today.

**Rework is a new turn with the team's words.** The agent gets its draft and the feedback in the turn context, may call tools again, and passes the same checks. Facts in the feedback count as the team's words, so a price the team names passes the price check. Up to 5 rounds per draft.

**One entry point: the existing 1-second poller.** A tap or a reply only changes the draft's row and sets the conversation's `reply_due_at`. The poller then asks «what next for this conversation?»: run a turn, rework, send an approved draft, or wait. This keeps the conversation lease, the concurrency cap and module directions as they are (the pattern `/answer` already uses).

**A draft goes stale** when the client writes again, a manager writes in the Direct, or the team answers an open question. Approval and the send both re-check this in the same UPDATE, so a stale draft can't be sent by a late tap.

**The delay.** New setting `engagement.replyDelayMinutes: { min, max }` (the first agency: 2 and 15).
- Hybrid: the draft is built after the short wait for a burst (30 s unless the store set `replyDelaySeconds`); its send time is the client's first unanswered message plus a random delay in the range. Approval after that time sends at once.
- Active: the first unanswered message draws the random delay; later messages in the same burst only keep the short wait, so the reply isn't pushed back each time.

**`/stop`.** Sets the store to `paused` and remembers the mode it had. Three checks make it immediate:
- the runner re-reads the mode right before committing a turn;
- the Instagram send checks before every part (each image, each chunk of a split text), and marks what wasn't sent as not delivered, so the agent's history doesn't claim it;
- open drafts are cancelled.

## Changes, in four commits

### 1. Telegram plumbing, `/stop` and `/resume` (deployable alone)
- `modules/notifications/telegram.service.ts`:
  - `postToTenant` takes buttons; a public `editMessage`; button rows.
  - Tap handlers also get the message id and who tapped, and may return a toast with or without an edit (today: always append a line and drop the buttons). Existing handlers unchanged.
  - `onReply(handler)`: a plain message that replies to one of the bot's messages. `telegram.controller.ts` routes it; a message that replies to nothing is still never read.
  - `tenantsOfChat(chatId)` (moved from `TeamQuestionsService.storesOfChat`, without its profile filter).
- `modules/engine/store-config.service.ts`: `stop(tenantId)` and `resume(tenantId)` (through `applyMode`, so readiness and permissions are checked). Migration `1782700000000-StoreStop`: `store_configs.stopped_from_mode`, `stopped_at`, `stop_reminded_at`; any mode change in the admin clears them.
- Commands `stop` and `resume` registered beside `answer` in the bot's menu; any store with a connected chat, shops included.
- `turn-runner.service.ts`: the mode re-read before `finish()` commits. `instagram.service.ts` `deliver` and `instagram-sender.service.ts`: the check before each part.
- Admin: a line under the mode selector («Зупинено з Telegram о 14:02. Було: Активний»).

### 2. The reply delay range (deployable alone)
- `agency-config.ts`: `engagement.replyDelayMinutes` (`min` 0–60, `max` 1–120, `min ≤ max`), a reader that doesn't parse the rest (like `replyDelayOf`).
- `instagram.service.ts` `ingest`: the first-message / later-message rule above, in one UPDATE.
- Admin: a card in Розмова under the existing delay, «Відповідати через, хвилин: від … до …» (`ReplyCards.tsx`, `draft.ts`, `sections.ts`, `i18n/agency.ts`).

### 3. Hybrid mode
- **Schema:** migration `1782800000000-ReplyDrafts`: `reply_drafts` (store, conversation, contact, `mode` live/demo, status, the client's words, the reply text, the stored outcome, feedback, the draft it replaces, round, `send_not_before`, who approved, the Telegram message ids, the trace id, times). One open draft per conversation (partial unique index).
- **New module `modules/reply-drafts/`:** `ReplyDraftsService` (create, `next`, approve, skip, feedback, stale, expire, cancel, the 10-minute check with `REPLY_DRAFTS_WORKER_ENABLED`), `reply-drafts-text.ts` (the copy above), the entity.
- **Runner** (`turn-runner.service.ts`): `TurnRunInput.hold` and `revise`; status `drafted`; `sendDraft(draftId)` (lease, gates, staleness, then `finish()` live). In a held turn every handoff is silent.
- **Agent:** `AgentTurnInput.teamFeedback`; the agency profile adds it to the turn context and to the guard's team texts; a short static section in `agency-prompt.ts` («When the team reviews your reply»). The shop's pins don't move.
- **Channel** (`instagram.service.ts`): hybrid stores go through `ReplyDraftsService.next`; a manager's message and a new client message close the open draft.
- **Mode:** `OPERATING_MODES` gains `hybrid`; runner flag `approval` (agency); `applyMode`, `DirectPermissionsService` (withdrawing the reply permission pauses a hybrid store too), `setAgentProfile`, the onboarding step. Disconnecting the last Telegram chat pauses a hybrid store.
- **Traces:** the draft's trace holds the model's steps and usage (new decision `draft`); the send writes a light one (the messages, who approved), so usage is counted once.
- **Personal-data scrub:** `CLEAR_REPLY_DRAFTS` (the client's words, the reply, the feedback, the outcome), counted by `pd:scrub`. A closed draft drops its stored outcome at once.
- **Admin:** «Гібридний» in the mode selector for agency stores with its description and requirements (`GeneralSections.tsx`, `i18n/uk.ts`, `en.ts`, `agency.ts`, `directPermissions.ts`, `TenantDetailPage.tsx`); the Trace tab words `draft` and the approval.

### 4. Simulator, prices hint, docs
- Simulator: a scenario may run held (`hybrid: true`) with turns `feedback: '…'` and `approve: true`; the transcript shows the card. Two scenarios: a rework («коротше»), and feedback that names a price.
- «Ціни» hint in Settings: how to write a service whose price isn't named («Вартість залежить від задачі, рахуємо після брифу»). The prompt already handles a price text with no amount.
- Docs: this plan as `docs/agency-agent/stage-6-plan.md`, `roadmap.md`, `design.md` (a new §3.13), `code-map.md`, `CLAUDE.md`.

## Choices
| Question | Choice | Alternative |
|---|---|---|
| Hybrid as | A fourth mode in the selector | A switch under «Активний»: two controls to explain |
| When a lead card or a message to the team goes | With the approved reply | At once: the team sees a lead sooner, but the client may never get the reply that says it was passed on |
| A handoff in hybrid | Silent: the team is notified, the client gets nothing | A draft like any reply: one more tap for a line the team is about to replace anyway |
| `/stop` covers | The whole store | As a reply to a card, only that chat: a second meaning for one command |
| After `/resume` | Clients who wrote during the pause (under 24 h) get a draft or a reply | Nothing picked up: those leads are silently dropped |
| Feedback is remembered | No: it fixes one reply. `/answer` keeps facts | Offer to keep each feedback as a rule: later, once we see what the team writes |
| Approving in the admin | Not now: Telegram only, the Trace tab shows what happened | A drafts page: with stage 5's catch-up |

## Verification
Free, mine:
- Unit tests: the draft's life (create, approve, skip, feedback, stale by each cause, expire, double taps, a tap from another store's chat); the runner's held turn, `sendDraft` and its refusals; the delay rule; `/stop` before commit and between send parts; `/resume`; the mode's readiness and permission rules; the guard accepting the team's feedback; the scrub; a shop never touching any of it. The shop pins unchanged.
- `npm test`, `tsc` for api and admin, the admin build, `npm run simulate -- --list`, both migrations up, down and up.
- The service's SQL against the local database on a temporary `demo-agency` contact with a fake Telegram, cleaned up after.
- Browser on `demo-agency`: the mode selector, the delay card, the stopped line.

The owner's:
- Paid: the two new scenarios, and one run of the agency pack (the prompt gained a section).
- Live, on a test store in hybrid mode: approve, rework twice, don't send, write again before approving, a manager's reply, `/stop` during the delay and `/resume`.

Then for the tenant: we rewrite their «Ціни» texts without amounts (a fixed-price service may keep its price), set the delay to 2–15, and they connect the Telegram group and grant the reply permission.

## Risks
- **Nobody approves at night:** the client waits until morning; the reminders don't respect working hours. Past 24 hours the reply can't be sent at all.
- **A teammate replies to a card to talk to a colleague:** it is read as feedback and costs one rework. The card shows what was understood.
- **`/stop` forgotten:** the agent stays off; one reminder after 2 hours, and Settings shows it.
- **A slow chat:** with 2–15 minutes per reply a full brief takes an hour or more. That is what the agency asked for; the range is a setting.
- **Size:** about three days of work. Commits 1 and 2 are useful on their own and can deploy first.
