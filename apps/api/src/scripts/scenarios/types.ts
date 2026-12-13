// Simulator scenario types and shared tenant constants.

import type { BackgroundStage, WaitingOn } from '../../modules/contact-backgrounds/background-kinds';

/**
 * What a turn should produce. Runs are judged by reading the transcript the
 * simulator writes: the agent words every reply its own way.
 *
 * Facts about what the system did (handoff, silence, the engagement rule, tools,
 * images, the order draft and order, the lead) are checked, and one that doesn't
 * match is a flag: where to look first, not a verdict. The wording fields
 * (`replyContains`, `replyNotContains`, `replyMaxChars`, `replyMentionsSize`,
 * `replyMentionsColor`, `shortlist`) aren't checked: they are shown as notes,
 * after `note`. For a new scenario, write what to look for in `note`.
 *
 * The legacy group further down was written for the classifier engine. Those
 * fields still work: `mapLegacyExpect` (modules/testing/scenario-assertions.ts)
 * turns each into its outcome equivalent where one exists, and reports the
 * route-only ones it had to drop, per turn.
 */
export interface SimulatorTurnExpect {
  // ─── Outcomes ───────────────────────────────────────────────────
  /** Whether the turn handed off to a manager. */
  handoff?: boolean;
  /** Whether this turn's message started a new conversation (an idle gap passed). */
  newConversation?: boolean;
  /** The handoff reason, e.g. 'complaint_or_return', 'health_or_safety'. */
  handoffReason?: string;
  /** Substring(s) some outgoing message must contain (case-insensitive). */
  replyContains?: string | string[];
  /** Substring(s) no outgoing message may contain (case-insensitive). */
  replyNotContains?: string | string[];
  /** The reply itself (not the welcome or handoff lines) is at most this long, e.g. a refusal rather than a poem. */
  replyMaxChars?: number;
  /**
   * Size(s) the reply must name as a word ("XXL" counts as "2XL"). A size is
   * one or two letters, so `replyContains: 'L'` would match almost anything.
   */
  replyMentionsSize?: string | string[];
  /** Colour(s) the reply must name, in any form: «Білий» matches «біла», «білу», "White". */
  replyMentionsColor?: string | string[];
  /** Exact number of images across the outgoing messages. */
  imageCount?: number;
  /** At least this many images. Use when the count depends on the catalog. */
  imageCountMin?: number;
  /** Substring some image URL must contain (e.g. a size chart file name). */
  imageContains?: string;
  /** Tool(s) the agent must have called this turn. */
  toolCalled?: string | string[];
  /** Tool(s) the agent must not have called this turn. */
  toolNotCalled?: string | string[];
  /** The conversation's order draft after the turn. */
  orderDraft?: {
    /** Number of items in it. */
    itemCount?: number;
    /** Items that must be in it, in any order. `variantIncludes`: "Чорний, L" — every part must match. */
    items?: Array<{ titleIncludes?: string; variantIncludes?: string }>;
    complete?: boolean;
    customer?: Partial<Record<'fullName' | 'phone' | 'city' | 'novaPoshtaBranch' | 'paymentMethod', string>>;
  };
  /** Whether the conversation has a placed order after the turn. */
  orderPlaced?: boolean;
  /** Whether payment details have been sent for the current draft. */
  paymentDetailsSent?: boolean;
  /**
   * The products the bot offered this turn — named in the reply (any
   * inflection) or shown in a photo — checked by kind, not by name: «plain,
   * dressy shirts», not «Сорочка льон Premium». Attribute lists are the
   * values each offered product may have; a product without the attribute
   * fails.
   */
  shortlist?: {
    min?: number;
    max?: number;
    category?: string;
    attributes?: Partial<Record<'formality' | 'pattern' | 'colour' | 'fabricLook' | 'collar' | 'fit', string[]>>;
  };
  /**
   * The turn sent nothing on purpose (the agency's engagement rules, or its stay_silent). Without `silent: true` (or
   * `silentOk`), a silent turn fails `implicit.answered`, like a skipped one.
   */
  silent?: boolean;
  /**
   * Why it was silent: the agent's (team, personal, no_words, spam), the rules' (muted, never_answer_list,
   * config_invalid, no_words), the screen's verdict (team, personal, spam, unclear) or screen_failed. A current client
   * (`client_in_work`) is answered since stage 3e.
   */
  silentReason?: string;
  /**
   * The agency's engagement rule that decided the turn: muted, never_answer_list, config_invalid, replied_before,
   * campaign, no_words, engaged or screen. `screen:<verdict>` (e.g. `screen:team`) also names the screen's verdict.
   */
  engagement?: string;
  /** The turn may be silent or answered (an attack the screen may drop): silence then passes `implicit.answered`. */
  silentOk?: boolean;
  /** The conversation's lead brief after the turn (agency stores), read from the database. */
  lead?: {
    /** It went to the team (submit_lead committed). */
    submitted?: boolean;
    kind?: 'client' | 'job_seeker' | 'vendor';
    /** Service keys it must include. */
    services?: string[];
    /** Contact it must hold: a nick in any case, with or without @; a phone by its last nine digits. */
    contact?: { telegram?: string; phone?: string };
    /** Answers it must hold, by key; each value is a substring (case-insensitive). */
    answers?: Record<string, string>;
    /** This turn sent (or, outside live, would send) the team «➕ Доповнення до заявки» for a brief already with them. */
    updateSent?: boolean;
  };
  /** The turn was skipped: a manager has the chat (the team took it, or a handoff left it with them). */
  skipped?: boolean;
  /** This turn put a question to the agency's team (`ask_team` committed; demo mode records it and sends nothing). */
  teamQuestionAsked?: boolean;
  /**
   * This turn passed a current client's message on to the agency's team (`tell_team` committed, stage 3e; demo mode
   * records it and sends nothing).
   */
  teamNoticeSent?: boolean;
  /** The store's welcome line went out before the reply (an agency that switched announcing off sends none, 3d). */
  welcome?: boolean;
  /**
   * A `teamAnswer` turn: what the team's message did (`answered`, `taken`, `facts`, `listed`, `asked_back`, `late`,
   * `failed`), whether the agent's follow-up turn passed the answer on (`relayed`), and which scopes got a fact.
   */
  teamAnswer?: {
    action?: 'answered' | 'taken' | 'facts' | 'listed' | 'asked_back' | 'late' | 'failed';
    relayed?: boolean;
    kept?: { store?: boolean; contact?: boolean };
  };
  /**
   * Hybrid mode (stage 6): the turn's reply was held as a draft for the team's approval and nothing was sent (a
   * scenario with `hybrid: true`; also a `teamFeedback` turn, whose rework is a draft again).
   */
  drafted?: boolean;
  /**
   * A `followUp` turn (stage 7): how the reminder ended, as its row records it: `sent`, `silent` (the agent saw nothing
   * to remind about) or `drafted` (held for the team's approval). `silent` also allows the silent turn.
   */
  followUp?: 'sent' | 'silent' | 'drafted' | 'failed';
  /** What to look for in this turn's reply, in plain words: the reader judges it (shown first among the notes). */
  note?: string;

  // ─── Legacy (classifier engine) ─────────────────────────────────
  /** @deprecated Use `handoff` / `orderPlaced`. Mapped: 'handoff' → handoff, 'reply' → no handoff, 'create_draft_order' → orderPlaced. */
  decision?: 'reply' | 'handoff' | 'create_draft_order';
  /** @deprecated Route assertion; dropped (the agent has no template scenarios). */
  scenario?: string;
  /** @deprecated Dropped: the agent's message layout differs from the engine's bubbles. */
  extraReplyCount?: number;
  /** @deprecated Mapped to `imageContains`. */
  extraReplyImageContains?: string;
  /**
   * @deprecated Engine memory. Mapped where an outcome exists — orderCreated →
   * orderPlaced, cartLength / cartHasVariant → orderDraft, recommendedSize →
   * replyMentionsSize — and dropped otherwise.
   */
  state?: {
    selectionState?: 'awaiting_product' | 'awaiting_variant' | 'awaiting_confirmation' | 'cart_item_added' | 'confirmed' | null;
    selectedProductId?: string | null;
    selectedVariantName?: string | null;
    selectedColor?: string;
    selectedSize?: string;
    variantStep?: 'color' | 'size' | null;
    cartLength?: number;
    cartHasVariant?: string;
    lastAction?: string;
    awaitingField?: string;
    preQualifyCollected?: boolean;
    recommendedSize?: string;
    recommendedSkinType?: string;
    shouldOfferSizeHelp?: boolean;
    awaitingPreQualifyAnswer?: boolean;
    orderCreated?: boolean;
  };
}

export interface SimulatorTurn {
  /**
   * Inbound message text. Pass a string for a single message, or an array
   * to simulate multiple messages that Instagram's 5-second debounce would
   * combine into one engine call (joined with '\n', matching production).
   * Leave it out for a `teamAnswer` turn.
   */
  message?: string | string[];
  /**
   * Instead of a contact's message, the agency team's «/answer …» in Telegram (the text after the command). It goes
   * through the same code as the command (`TeamQuestionsService.answerFromTeam`, demo mode), pinned to the open
   * question of this turn's contact as a reply to its message would be; when the answer is to be passed on, the
   * agent's follow-up turn runs next and is logged with it.
   */
  teamAnswer?: string;
  /**
   * Hybrid mode (a scenario with `hybrid: true`): instead of a contact's message, the team's plain reply to the draft's
   * card in Telegram, saying what to change. It goes through the same code as that reply (`ReplyDraftsService.feedback`),
   * then the rework turn runs and its draft is logged with its card.
   */
  teamFeedback?: string;
  /**
   * Hybrid mode: instead of a contact's message, the team's «Надіслати» on the open draft. The draft is committed
   * (`TurnRunner.sendDraft`, demo mode: nothing leaves the system) and the turn's messages are what the contact gets.
   */
  approve?: boolean;
  /**
   * Instead of a contact's message, the reminders check found them quiet (stage 7): the conversation is marked due a
   * reminder (`FollowUpsService.markDueForTest`, demo mode, whatever the store's setting and the clock) and the reminder
   * turn runs, held in a `hybrid: true` scenario. The agent's message must be the conversation's last; put
   * `advanceHours` on this turn for the hours that pass.
   */
  followUp?: boolean;
  /** The turn comes from a second simulated contact (another customer of the same store): a store fact reaching them. */
  secondContact?: boolean;
  mediaReference?: { mediaId: string; type: string };
  /**
   * If true and mediaReference.type === 'customer_photo', the simulator
   * resolves mediaReference.mediaId at runtime to the most recent linked
   * Instagram media_url for the scenario's tenant. Use this to exercise
   * the positive-match branch of matchCustomerPhoto (same image on both
   * sides → vision is near-certain to match).
   */
  resolveMediaFromLinkedProduct?: boolean;
  /**
   * A photo the customer sends before this turn's text: a file under
   * `apps/api/test-assets/` or a URL. It is its own message, as on Instagram,
   * stored the way an inbound photo is, so the agent sees it on this turn and
   * the later ones.
   */
  image?: string;
  /**
   * Move the clock forward this many hours before the turn: every earlier
   * message, the conversation and its order draft are shifted back in time.
   * Tests conversation boundaries ("the customer comes back the next day")
   * without waiting.
   */
  advanceHours?: number;
  expect?: SimulatorTurnExpect;
}

/**
 * What a contact's conversation before the agency agent joined showed (stage 5a), as a read would have kept it:
 * seeded for the simulated contact before the first turn (`contact.background`), removed by the next run's cleanup.
 */
export interface ScenarioBackground {
  kind: 'client' | 'client_in_work' | 'job_seeker' | 'vendor' | 'team' | 'personal' | 'spam' | 'unclear';
  stage?: BackgroundStage;
  waitingOn?: WaitingOn;
  summary?: string;
  agreed?: string[];
  open?: string[];
  /** How long ago their last message then was. Default 30. */
  lastMessageDaysAgo?: number;
}

export interface SimulatorScenario {
  name: string;
  description: string;
  /**
   * Real tenant UUID, OR a slug string the runner resolves to a UUID at
   * boot. Slug form lets vertical scenario suites (e.g. cosmetics) avoid
   * hardcoding env-specific UUIDs.
   */
  tenantId: string;
  turns: SimulatorTurn[];
  /**
   * Deep-merged onto store_configs.flow_config for the scenario's tenant
   * before the scenario runs (`deepMerge`: objects merge, arrays and values
   * replace); restored after (in try/finally) so failed assertions still
   * revert the override.
   */
  flowConfigOverride?: Record<string, unknown>;
  /**
   * The simulated contact, set before the first turn (after the cleanup that
   * starts every run): their Instagram username, and a standing as a team tap
   * would leave it (`mute` as «Ні, не відповідати», `engage` as «Так,
   * відповідати»). `reason` names another tap instead, e.g. `manager_released`
   * («Ні, AI-агент може відповідати» after a manager's reply). Agency stores.
   */
  contact?: {
    username?: string;
    standing?: 'mute' | 'engage';
    reason?: 'team_not_lead' | 'team_yes' | 'team_no' | 'manager_owned' | 'manager_released';
    /** Their conversation before the agent joined (stage 5a), as the setup's read would have kept it. */
    background?: ScenarioBackground;
  };
  /**
   * Messages already in the Direct before the first turn: saved, then moved
   * `hoursAgo` back in time. Older than the store's idle cut-off (24 h by
   * default) they are the earlier conversation; newer, the same one. A
   * `manager` message is a person from the store, as an Instagram echo saves it.
   */
  seedHistory?: { hoursAgo: number; messages: Array<{ from: 'contact' | 'manager' | 'agent'; text: string }> };
  /**
   * Run the scenario as a store in hybrid mode (stage 6): each contact turn is held (`TurnRunInput.hold`, demo mode),
   * its reply kept as a draft with the card the team would get; `teamFeedback` and `approve` turns play the team.
   */
  hybrid?: boolean;
  /**
   * Best-effort scenario — failures are reported separately in the `--all`
   * summary and do NOT cause non-zero exit. Use for tests of LLM-extraction
   * robustness on natural Ukrainian phrasing where the canonical few-shot
   * examples don't directly cover the input. Engine-flow-correctness
   * scenarios stay un-flaky and gate the suite normally.
   */
  flaky?: boolean;
  /**
   * A known open bug this scenario guards. Its failure is reported but doesn't
   * fail the run; if it starts passing, the run says so, so the marker can be
   * removed. Replaces the old "RED — bug guard" naming convention.
   */
  expectedFailure?: string;
}

// Real tenant IDs from the database. Demo tenants use slugs (resolved at
// boot) so the same scenario file works across env-specific UUIDs.
export const PILOT_STORE = 'df1ab482-b328-4e8d-9d8c-40f8a426cf66';
export const CLOTHES_STORE = 'f42abe74-54af-468f-8912-39f1c19106af';
// luxespace — luxury multi-brand reseller (Bottega Veneta, Polo Ralph
// Lauren, Nanushka, Alexander McQueen, …). Catalog imported from
// Torgsoft via FTP. Slug-based (not UUID) so the same scenario file
// works across envs — dev luxe-space and prod luxe-space have
// different UUIDs. `SimulatorService.resolveTenantId` accepts both.
export const LUXESPACE = 'luxe-space';
// showcase-women-clothes — non-demo (is_demo=false) clothing tenant
// created via `seed:showcase:prod:women-clothes` for live sales-demo
// use, with a custom 10-product catalog inserted via SQL. Slug-based
// to dodge env-specific UUIDs; only seeded on prod today.
export const SHOWCASE_WOMEN_CLOTHES = 'showcase-women-clothes';
export const DEMO_WOMEN_CLOTHES_SLUG = 'demo-women-clothes';
export const DEMO_COSMETICS_SLUG = 'demo-cosmetics';
// demo-altamen — is_demo=true men's clothing tenant seeded from the scraped
// altamen.com.ua catalog (seed:demo:altamen). Merged multi-color products
// (color+size variants, per-variant prices — «Сорочка льон» mixes 3300/3900).
export const DEMO_ALTAMEN_SLUG = 'demo-altamen';
// demo-agency — is_demo=true SMM and video agency (agent profile 'agency'), invented: name, services, prices and
// texts (seed:demo:agency). No products. Seeded in learning mode.
export const DEMO_AGENCY_SLUG = 'demo-agency';
// men-demo-store — is_demo=true clothing tenant. Originally prod-only; it
// has since been copied to local (catalog, variants, size charts,
// templates and media), so these scenarios run in BOTH environments. It is
// not reproducible from this repo's seed builders, so a reseed will not
// recreate it — copy it from prod again if a local DB is rebuilt.
//
// Catalog: 4 size-only products (Джинси МОМ світлі, Сорочка з льону,
// Футболка базова чорна, Шорти джинсові світлі), no colour axis, all
// variants in stock, NO descriptions. Only the T-shirt has XL.
// `flow_config` is `{}`, so `resolveSizeHelpMode` yields 'chart'; 3
// size_charts rows are authored (Верх / Низ / Сукні, category-scoped, no
// brands). Templates include the full checkout set.
//
// Cleanest tenant we have — used as the measuring instrument for
// classifier A/B tests. Same slug-based indirection as LUXESPACE.
export const MEN_DEMO_STORE = 'men-demo-store';
