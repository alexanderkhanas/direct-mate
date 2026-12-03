import type { ToolSet } from 'ai';
import type {
  AgentStepRecord,
  AgentTurnInput,
  AttemptReport,
  GroundingViolation,
  StyleViolation,
} from '../agent.types';
import type { AgentStoreSettings } from '../store-settings.service';
import type { ToolScope } from '../tools/tool-deps';

/**
 * One engine, several agents (docs/agency-agent/design.md §3.1). `AgentService.runTurn` keeps what every agent
 * shares: the model, customer photos, the tool loop and its step cap, the photo-rejection retry, moderation, the one
 * regeneration and the outcome. A profile supplies the rest, per store (`store_configs.agent_profile`).
 */

/** The profiles this build can run. Another joins together with its implementation and the column's CHECK. */
export type AgentProfileId = 'shop';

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
  check(text: string, steps: AgentStepRecord[]): GuardFindings;
  /** The system message for the one regeneration, from the failed attempt's report (moderation's finding included). */
  correction(report: AttemptReport): string;
}

export interface AgentProfile {
  readonly id: AgentProfileId;
  /** Loads what the turn needs and builds its plan. A throw becomes an `agent_error` handoff, as any failure does. */
  prepare(input: AgentTurnInput, settings: AgentStoreSettings, scope: ToolScope): Promise<TurnPlan>;
}
