import type { StopCondition, ToolSet } from 'ai';
import type {
  AgentSilence,
  AgentStepRecord,
  AgentTurnInput,
  AttemptReport,
  GroundingViolation,
  HandoffReason,
  StyleViolation,
} from '../agent.types';
import type { AgentStoreSettings } from '../store-settings.service';
import type { ToolScope } from '../tools/tool-deps';

/**
 * One engine, several agents (docs/agency-agent/design.md §3.1). `AgentService.runTurn` keeps what every agent
 * shares: the model, customer photos, the tool loop and its step cap, the photo-rejection retry, moderation, the one
 * regeneration and the outcome. A profile supplies the rest, per store (`store_configs.agent_profile`).
 */

/** The profiles this build can run, the same list as the column's CHECK. */
export type AgentProfileId = 'shop' | 'agency';

/** What a profile's guards found in one attempt. Moderation isn't here: the service runs it on a reply that passes. */
export interface GuardFindings {
  grounding: GroundingViolation[];
  style: StyleViolation[];
}

/** One turn of one profile, built per turn: it closes over this turn's store, conversation and the data it loaded. */
export interface TurnPlan {
  /** The system prompt. Keep what is the same for every turn first: it is the cached prefix. */
  instructions: string;
  tools: ToolSet;
  /** Appended after the history as the last system message: what changes per turn. */
  turnContext: string;
  /**
   * The profile's guards on one attempt's trimmed text. `steps` is every step of the turn so far, both attempts:
   * what a tool returned in the first attempt still counts in the second.
   */
  check(text: string, steps: AgentStepRecord[]): GuardFindings | Promise<GuardFindings>;
  /** The system message for the one regeneration, from the failed attempt's report (moderation's finding included). */
  correction(report: AttemptReport): string;
  /** The model chose to send nothing (the agency's stay_silent). A handoff in the same turn beats it. */
  silence?(steps: AgentStepRecord[]): AgentSilence | null;
  /**
   * The turn waits for someone before it replies (the agency's question to its team, stage 3f): nothing is sent, the
   * staged effects are kept, whatever the model wrote. A handoff in the same turn beats it.
   */
  waiting?(steps: AgentStepRecord[]): AgentSilence | null;
  /** Stop conditions on top of the step cap and `repliedAfterHandoff`. */
  stopWhen?: Array<StopCondition<ToolSet>>;
  /** How the history marks a message a person from the store wrote; the shop's wording when left out. */
  managerMarker?: string;
}

/** A turn the profile ends before any model call: an agency store whose config is invalid. */
export interface SilentBeforeModel {
  silentBeforeModel: AgentSilence;
}

export interface AgentProfile {
  readonly id: AgentProfileId;
  /** Loads what the turn needs and builds its plan. A throw becomes an `agent_error` handoff, as any failure does. */
  prepare(input: AgentTurnInput, settings: AgentStoreSettings, scope: ToolScope): Promise<TurnPlan | SilentBeforeModel>;
}

/**
 * What the turn runner and the mode switch need to know about a profile. A static map, so neither needs the agent
 * module's providers to read it.
 */
export interface ProfileRunner {
  /**
   * May answer real contacts (`live` mode). Every profile of this build may; the gate stays for one that can't
   * (the agency agent couldn't until stage 3a taught it whom not to answer).
   */
  live: boolean;
  /** Match customer photos and the store's content to products (`MediaContextResolver`). */
  mediaMatching: boolean;
  /** Its turns keep lead briefs: a contact who writes again after one went to the team pings the team. */
  leads: boolean;
  /**
   * Who gets an answer at all is decided in code before the model runs, silence by default (`EngagementService`,
   * stage 3a), and a failure before its first reply in a conversation is silence, never a handoff line to a stranger.
   */
  engagement: boolean;
  /** Answers comments under the store's posts (`InstagramCommentService`). */
  comments: boolean;
  /**
   * Asks the store's team in Telegram what it can't answer (`ask_team`, `TeamQuestionsService`, stage 3c): the runner
   * commits the question, runs the turn that passes the answer on, and a manager's message closes an open question.
   * Since stage 3e the runner also commits the agent's one-way messages to the team (`tell_team`).
   */
  teamQuestions: boolean;
  /**
   * Handoff reasons that send the contact nothing at all (stage 3e, the agency's `complaint`): not the agent's text,
   * the welcome line or the announce line; a person answers. The handoff is escalated, notified and traced as any.
   */
  silentHandoffs?: readonly HandoffReason[];
  /** Going active needs the store ready for this profile, even for a superadmin (`StoreConfigService.applyMode`). */
  mustBeReady?: boolean;
  /** The first-reply note, when the shop's wording doesn't fit. */
  firstReplyNote?: string;
  /**
   * The store may stop introducing the agent as an AI (`flow_config.agency.style.announceAi: false`, stage 3d): then
   * the runner sends no welcome line and no first-reply note, and the agent greets in its own words.
   */
  announceSwitch?: boolean;
  /**
   * What happened in the store's Direct before the agent joined (stage 5a): the setup's history import reads the
   * store's newest conversations into backgrounds instead of the shop's tone and terms, a contact the batch didn't
   * cover is read when they first write (`FirstContactReader`), and the screen and the agent are given the background.
   */
  contactBackgrounds?: boolean;
  /**
   * The store may run in hybrid mode (stage 6): the channel holds each reply as a draft for the team's approval in
   * Telegram (`TurnRunInput.hold`, `ReplyDraftsService`). `StoreConfigService.applyMode` refuses the mode without it.
   */
  approval?: boolean;
  /**
   * One reminder to a lead who stopped answering the agent (stage 7, `FollowUpsService`): a 10-minute check marks the
   * conversation due, and the runner lets that turn through though the agent's message is the last one. A reminder
   * turn sends nothing but the reminder: no handoff line, no failure.
   */
  followUps?: boolean;
}

const AGENCY_FIRST_REPLY_NOTE =
  "This is your first reply to this contact. The agency's welcome line is sent just before it, so do not greet or " +
  'introduce yourself.';

const PROFILE_RUNNER = new Map<string, ProfileRunner>([
  ['shop', { live: true, mediaMatching: true, leads: false, engagement: false, comments: true, teamQuestions: false }],
  [
    'agency',
    {
      live: true,
      mediaMatching: false,
      leads: true,
      engagement: true,
      comments: false,
      teamQuestions: true,
      silentHandoffs: ['complaint'],
      mustBeReady: true,
      firstReplyNote: AGENCY_FIRST_REPLY_NOTE,
      announceSwitch: true,
      contactBackgrounds: true,
      approval: true,
      followUps: true,
    },
  ],
]);

/** The runner flags of a store's profile; null for a profile this build doesn't know. */
export function profileRunner(id: string | null | undefined): ProfileRunner | null {
  return (id && PROFILE_RUNNER.get(id)) || null;
}
