# Stage 3b: a manager in the chat — plan

Approved 5 December 2026. The design is in [design.md](design.md) §3.8; this names the exact behaviour and changes. Read with [roadmap.md](roadmap.md) and [code-map.md](code-map.md).

## What this stage does
Stage 3a decides whom the agency agent answers. One gap was left before a real Direct: **a manager replying from the Instagram app.** That paused the agent in the chat for 30 minutes, a value chosen for shops, where a manager answers one question and leaves. An agency's manager talks to a contact over hours or days, so after 30 minutes the agent could answer in the middle of their conversation.

For a profile with the runner flag `engagement` (the agency):
1. **The pause** after a manager's message is the store's setting, 6 hours by default.
2. **The ownership question:** the first time a manager replies to a contact, the team is asked once in Telegram whether a manager always handles that chat. The tap becomes the contact's standing.

**The shop agent must not change:** the same 30-minute pause, no question; `shop-agent.pins.spec.ts` and its snapshot byte-identical.

## Decisions
| Question | Decision |
|---|---|
| The pause after a manager's message | 6 hours after the manager's last message (the owner's choice); a setting, 1–168 hours |
| After the team taps «Ні, AI-агент може відповідати» | A later manager message pauses the agent for 30 minutes only |
| When the question is asked | In active and learning mode, never while the store is paused |
| Where the setting lives | `flow_config.agency.engagement.managerPauseHours`, in the card «Кому AI-агент не відповідає» |
| On for which profile | The runner flag `engagement`, not a config switch (the design's `takeover.askOwnership`): what a profile does comes from its flags |

## 1. When a manager replies
`InstagramService.handleManagerReply` saves the message and takes the conversation over, as before. The auto-resume deadline is now `managerPauseMs`: 30 minutes for a shop; for an engagement profile, `EngagementService.managerReplied()`.

| The contact's standing | Pause | Question |
|---|---|---|
| none | `managerPauseHours` (6 h) | asked, if this contact was never asked and the store is under its daily cap |
| `engage` (the team said the agent may answer) | 30 minutes | no |
| `mute` | `managerPauseHours` | no |

- Every further manager message pushes the pause on from that message.
- A failure inside `managerReplied` keeps the store's pause, unasked.
- Not asked while the store is paused, nor for a contact whose username is on the never-answer list.
- After the pause the contact's next message goes through the rules again: where the agent hasn't replied in that conversation the screen sees the manager's messages; where it has, the agent's «A manager in this chat» rules apply.

## 2. The question
To the store's Telegram chats with `TelegramService.askTenant`:

> 👤 Менеджер відповів контакту @username
> Цей чат завжди вестиме менеджер?
>
> Без відповіді AI-агент мовчатиме в цьому чаті 6 год після останнього повідомлення менеджера.
> (link to the conversation)

| Tap | Standing | What else |
|---|---|---|
| «Так, завжди менеджер» (`own:y:<customerId>`) | `mute`, `manager_owned` | — |
| «Ні, AI-агент може відповідати» (`own:n:<customerId>`) | `engage`, `manager_released` | the contact's latest Instagram conversation leaves the manager's pause; the reply is re-armed when their last message is theirs and under 24 hours old |
| no tap | none | the pause ends by itself |

- Once per contact, 10 contacts a day per store, claimed in one UPDATE on `customers.ownership_asked_at`, undone when no chat received it.
- A tap counts only from a chat the contact's store connected; a second tap gives the same line.

## 3. Schema: migration `1781900000000-AgencyOwnership`
`customers.ownership_asked_at`; the CHECK on `agent_standing_reason` gains `manager_owned` and `manager_released`. The scrub keeps both (codes and dates).

## 4. Settings and admin
- `engagement.managerPauseHours` (1–168, default 6), read straight from the stored config by `managerPauseHoursOf`, so a config broken elsewhere still pauses.
- The card «Кому AI-агент не відповідає»: the number field with a hint on what the taps change; the contact lists word the two new reasons.

## 5. The agent itself
A `mute` is rule 1, an `engage` rule 6. The plan said the prompt needn't change; the scenario for a released chat showed it must (the agent stayed silent as `client_in_work`). Changed after the run: for a contact with standing `engage`, the engagement decision carries `ENGAGED_NOTE` into the agent's turn context, and the prompt's «a manager is working with them» silence applies only without it. What a manager arranged stays the manager's to confirm; asking the manager is stage 3c.

## Not in this stage
Stage 3c (asking the team for missing context), stage 3d (the agent not announcing itself as an AI), «Беру» on the lead card, a pause setting for shops.
