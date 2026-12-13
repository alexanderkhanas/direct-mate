/**
 * Contract between the v2 agent and its caller (the turn runner, Phase 3).
 * The agent decides and writes; the caller sends, records and commits.
 */

/** One entry of the conversation as the agent sees it, oldest first. */
export type AgentHistoryEntry =
  /**
   * `images`: our copies of photos sent with this message, given to the model as images.
   * `said`: only what the customer typed, without the attachment labels (a quoted shop message,
   * a post's caption). The grounding check trusts these words; a caption's price isn't a fact.
   */
  | { role: 'customer'; text: string; images?: string[]; said?: string }
  | { role: 'bot'; text: string }
  /** A human manager's message in the same thread. */
  | { role: 'manager'; text: string }
  /** Context for the model, never shown to the customer: gap markers, an earlier conversation, a resolved photo. */
  | { role: 'note'; text: string };

export interface AgentTurnInput {
  tenantId: string;
  conversationId: string;
  customerId: string;
  /** Ends with the customer's new message(s). */
  history: AgentHistoryEntry[];
  /** Per-turn facts from the caller, e.g. "a welcome line is prepended to this reply". */
  notes?: string[];
  /** Model for this turn only (simulator `--model`); beats the store's override. */
  modelOverride?: string;
  /** Catalog in the prompt for this turn only (simulator `--catalog-prompt`); beats AGENT_CATALOG_PROMPT. */
  catalogPrompt?: 'list' | 'overview';
  /**
   * The agency agent may ask its team this turn (`ask_team`, stage 3c) or pass a current client's message on to it
   * (`tell_team`, stage 3e). The turn runner decides it per mode: a live message needs a connected Telegram chat, demo
   * and dry runs need none. Absent or false: both tools refuse, and the agent answers as it did before 3c. Only the
   * agency profile reads it.
   */
  canAskTeam?: boolean;
  /**
   * Hybrid mode (stage 6): the team read the reply the agent drafted for these messages and asked for changes. `draft`
   * is that reply, which was not sent; `feedback` is everything the team said about it, oldest first. The agent writes
   * the reply again; what the feedback states counts as the team's words for the guard. Only the agency profile
   * reads it.
   */
  teamFeedback?: { draft: string; feedback: string[] };
  /**
   * Hybrid mode: what the team said about the agent's earlier drafts in this conversation, oldest first (not the draft
   * being reworked: that is `teamFeedback`). It still holds for every reply here; what it states counts as the team's
   * words for the guard. Only the agency profile reads it.
   */
  earlierTeamFeedback?: string[];
  /**
   * A reminder (stage 7): the contact hasn't answered the agent's last message, sent at `quietSince`, and wrote nothing
   * new. The agent writes one short reminder or stays silent. Only the agency profile reads it.
   */
  followUp?: { quietSince: Date };
  now?: Date;
}

/**
 * Something a tool asked to happen alongside the reply. Tools only validate
 * and stage; the caller carries these out (live), skips them (demo) or records
 * them (dry run), after the reply passes the guards.
 */
export type StagedEffect =
  | { type: 'show_products'; images: Array<{ productId: string; url: string }> }
  | { type: 'send_size_chart'; imageUrl: string; name: string }
  | { type: 'place_order'; checkoutSessionId: string }
  | { type: 'send_payment_details'; checkoutSessionId: string; text: string }
  /** The customer chose this product as the item in the story, post or reel they pointed at: evidence, never proof. */
  | { type: 'content_pick'; productId: string; color: string | null }
  /** The agency's «що входить» text for one service, sent word for word as its own message (send_service_details). */
  | { type: 'send_text'; purpose: 'service_details'; key: string; text: string }
  /** Hand the conversation's lead brief to the agency's team (submit_lead). */
  | { type: 'submit_lead'; briefId: string }
  /**
   * What update_brief added to a brief already with the team: only the fields that changed. The runner sends the
   * team «➕ Доповнення до заявки» (live) or returns it (demo).
   */
  | { type: 'lead_update'; briefId: string; changes: LeadChanges }
  /**
   * A question for the agency's team (ask_team, stage 3c): `about` the agency (an answer may hold for every client)
   * or this contact. The runner sends it to the store's Telegram chats (live), records it (demo), or only traces it
   * (dry run).
   */
  | { type: 'ask_team'; about: 'agency' | 'contact'; question: string }
  /**
   * What a current client sent that the agency's team must act on, with no answer expected (tell_team, stage 3e):
   * edits, an approval, materials. The runner sends it to the store's Telegram chats (live), records it (demo), or only
   * traces it (dry run).
   */
  | { type: 'tell_team'; note: string };

/** New or changed details of a brief already with the team. */
export interface LeadChanges {
  answers?: Record<string, string>;
  services?: string[];
  preferredCallTime?: string;
  telegram?: string;
  phone?: string;
}

export type HandoffReason =
  // The model's own (`MODEL_HANDOFF_REASONS`):
  | 'customer_asked_for_human'
  | 'lost_context'
  | 'payment_check'
  | 'complaint_or_return'
  | 'order_change'
  // The agency profile's own, besides the first two above. `complaint` (stage 3e) is a silent handoff: the runner
  // sends the contact nothing (runner flag `silentHandoffs`).
  | 'needs_person'
  | 'complaint'
  // Set by the agent itself, not by the model:
  | 'ungrounded_reply'
  | 'step_limit'
  | 'empty_reply'
  | 'agent_error';

export interface AgentHandoff {
  reason: HandoffReason;
  summaryForManager: string | null;
}

export interface GroundingViolation {
  /**
   * `order`: the reply says the order is placed when it isn't.
   * `draft`: the reply says details were saved or an item added, but no draft update succeeded.
   * `promise`: a discount, promo code, gift, "free" or percentage the store notes and tools don't back.
   * `leak`: the reply quotes the system prompt.
   * `unsafe`: OpenAI moderation flagged the reply.
   * Agency only:
   * `link`: a link, @handle, phone or email that isn't the agency's own or the contact's.
   * `call`: the reply says a call is booked; the agent can't book one.
   * `lead`: the reply says the request went to the team, but it didn't.
   * `team`: the reply says the agent is checking with the team, but it asked nothing and no question is open.
   * `told`: the reply says what the contact sent went to the team («передали команді»), but nothing this turn passed
   *   it on (tell_team, ask_team, submit_lead, an addition to the brief, or a handoff).
   * `human`: the reply claims or implies the agent is a person («я людина», «я не бот», «я менеджер»).
   */
  kind:
    | 'price'
    | 'size'
    | 'color'
    | 'order'
    | 'draft'
    | 'promise'
    | 'leak'
    | 'unsafe'
    | 'link'
    | 'call'
    | 'lead'
    | 'team'
    | 'told'
    | 'human';
  value: string;
}

/**
 * Why a turn sends nothing: the agency agent chose silence (`stay_silent`), or its
 * store's config is invalid. `reason` goes to the trace's `silent_reason`; `detail`
 * (the config errors) to its guard results.
 */
export interface AgentSilence {
  reason: string;
  detail?: string;
}

export interface StyleViolation {
  rule: string;
  match: string;
  fix: string;
}

export interface AttemptReport {
  text: string;
  grounding: GroundingViolation[];
  style: StyleViolation[];
}

export interface AgentStepRecord {
  attempt: number;
  text: string;
  finishReason: string;
  toolCalls: Array<{ toolName: string; input: unknown }>;
  toolResults: Array<{ toolName: string; output: unknown }>;
  /** This model call: waiting for the model, then running its tools (ms), and its tokens. */
  modelMs?: number;
  toolMs?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

export interface AgentUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface AgentTurnResult {
  /**
   * Text to send. Null when there is nothing safe to say; with a handoff the
   * caller then sends only the store's announce line.
   */
  reply: string | null;
  effects: StagedEffect[];
  handoff: AgentHandoff | null;
  /** One report per attempt; a second attempt means the first failed a guard. */
  attempts: AttemptReport[];
  steps: AgentStepRecord[];
  model: string;
  usage: AgentUsage;
  /** Customer photos in the model's context; `rejected`: the provider refused them and the turn ran without. */
  images?: { inContext: number; unavailable: number; rejected: boolean };
  /** Set only when the turn sends nothing on purpose; then `reply` is null, with no effects and no handoff. */
  silence?: AgentSilence;
  /**
   * The turn asked the agency's team and sends nothing until it answers (stage 3f): `reply` is null, no handoff, and
   * the staged effects stay (the question, and a brief or a message to the team from the same turn).
   */
  waiting?: AgentSilence;
  durationMs: number;
  error?: string;
}
