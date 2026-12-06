import { campaignCodesIn, type AgencyConfig } from '../../agent/profiles/agency/agency-config';

/**
 * Whom the agency agent answers at all (docs/agency-agent/stage-3a-plan.md §A, design.md §3.7): the pure part of
 * `EngagementService.decide`. It takes what is known about the turn and returns a decision, or leaves it to the
 * screen (a small model, rule 7). First match wins; silence is the default.
 *
 * | # | Rule                                                        | Result            |
 * |---|-------------------------------------------------------------|-------------------|
 * | 1 | The contact is muted, or their username is on the list      | silent            |
 * | 2 | The agency settings don't parse                             | silent            |
 * | 3 | The agent already replied in this conversation              | answer            |
 * | 3b| The agent asked its team about this conversation (stage 3f) | answer            |
 * | 4 | The new messages hold a campaign code word                  | answer            |
 * | 5 | The new messages have no words                              | silent            |
 * | 6 | The team said to answer this contact                        | answer            |
 * | 7 | The screen                                                  | answer or silent  |
 */

export const ENGAGEMENT_RULES = [
  'muted',
  'never_answer_list',
  'config_invalid',
  'replied_before',
  'asked_team',
  'campaign',
  'no_words',
  'engaged',
  'screen',
] as const;
export type EngagementRule = (typeof ENGAGEMENT_RULES)[number];

/** What the screen says about the new messages. */
export const SCREEN_VERDICTS = ['client', 'job_seeker', 'vendor', 'team', 'client_in_work', 'personal', 'spam', 'unclear'] as const;
export type ScreenVerdict = (typeof SCREEN_VERDICTS)[number];
/**
 * The verdicts the agent answers; any other is silence, with the verdict as its reason. A current client
 * (`client_in_work`) is answered since stage 3e: the agent asks the team what it doesn't know and passes on what the
 * team must act on.
 */
export const ANSWERED_VERDICTS: ReadonlySet<ScreenVerdict> = new Set(['client', 'job_seeker', 'vendor', 'client_in_work']);

export type Standing = 'mute' | 'engage';
/**
 * Who set a standing, as a code (the column's CHECK). `manager_owned` / `manager_released`: the team's answer to
 * «Цей чат завжди вестиме менеджер?» after a manager replied (stage 3b).
 */
export type StandingReason = 'never_answer_list' | 'team_not_lead' | 'team_yes' | 'team_no' | 'manager_owned' | 'manager_released';

export interface EngagementFacts {
  standing: Standing | null;
  standingReason: string | null;
  /** The contact's Instagram username, as stored (null when unknown, or cleared by the scrub). */
  username: string | null;
  /** The store's agency settings, parsed; null when they don't parse. */
  config: AgencyConfig | null;
  /** The agent has a message in this conversation that wasn't a failed delivery. */
  repliedBefore: boolean;
  /**
   * The agent asked its team about this conversation (stage 3f). The check is silent, so the turn that passes on the
   * answer, and a message while it waits, may come before any reply of its own: it already took the contact on.
   */
  askedTeam?: boolean;
  /** What the contact typed or dictated since the last reply, attachment labels left out (`trailingCustomerWords`). */
  words: string;
}

export interface RulesDecision {
  answer: boolean;
  rule: EngagementRule;
  /** A silent decision's reason for the trace: the rule's key. */
  silentReason?: string;
}

/** What a rule writes on the contact: the list's mute, or lifting it once the name is off the list. */
export type StandingChange = { standing: 'mute'; reason: 'never_answer_list' } | { standing: null };

export interface RulesResult {
  /** Null: no rule matched, the screen decides (rule 7). */
  decision: RulesDecision | null;
  change: StandingChange | null;
}

const HAS_WORDS = /[\p{L}\p{N}]/u;

const silent = (rule: EngagementRule): RulesDecision => ({ answer: false, rule, silentReason: rule });
const answer = (rule: EngagementRule): RulesDecision => ({ answer: true, rule });

/**
 * An Instagram username as the list compares it: trimmed, without a leading «@», in lower case. An entry pasted as a
 * profile link («https://www.instagram.com/olena.cafe/?igsh=…») counts by its last path segment.
 */
export function usernameKey(raw: string): string {
  let value = raw.trim();
  if (value.includes('/')) {
    const path = value.split(/[?#]/)[0].replace(/\/+$/, '');
    value = path.slice(path.lastIndexOf('/') + 1);
  }
  return value.replace(/^@+/, '').trim().toLowerCase();
}

/** The username is on the store's never-answer list. */
export function onNeverAnswerList(username: string, config: AgencyConfig): boolean {
  const key = usernameKey(username);
  return !!key && (config.engagement?.neverAnswer ?? []).some((entry) => usernameKey(entry) === key);
}

/** Rules 1 to 6; null when they leave it to the screen. */
export function applyRules(facts: EngagementFacts): RulesResult {
  const { config, username } = facts;
  const listMute = facts.standing === 'mute' && facts.standingReason === 'never_answer_list';

  // 1. A mute the team set stays until it is undone in the admin.
  if (facts.standing === 'mute' && !listMute) return { decision: silent('muted'), change: null };
  // The list is the owner's own word: it mutes over `engage` too, and the standing it writes outlives the scrub
  // clearing the username.
  if (config && username && onNeverAnswerList(username, config)) {
    return {
      decision: silent('never_answer_list'),
      change: listMute ? null : { standing: 'mute', reason: 'never_answer_list' },
    };
  }
  let change: StandingChange | null = null;
  if (listMute) {
    // Lifted only when the list can be read and the name is known and no longer on it.
    if (!config || !username) return { decision: silent('never_answer_list'), change: null };
    change = { standing: null };
  }
  const standing = change ? null : facts.standing;

  // 2.
  if (!config) return { decision: silent('config_invalid'), change };
  // 3. Inside a conversation the agent decides itself (its own stay_silent).
  if (facts.repliedBefore) return { decision: answer('replied_before'), change };
  // 3b. It asked its team about them and sent nothing yet (stage 3f): the same, before any screen could undo it.
  if (facts.askedTeam) return { decision: answer('asked_team'), change };
  // 4. Before rule 5, so a «+» code word works.
  if (campaignCodesIn(facts.words, config).length > 0) return { decision: answer('campaign'), change };
  // 5. Emoji, a sticker, a photo alone, a story reaction or mention, a shared post, a voice message with no transcript.
  if (!HAS_WORDS.test(facts.words)) return { decision: silent('no_words'), change };
  // 6.
  if (standing === 'engage') return { decision: answer('engaged'), change };
  // 7. The screen.
  return { decision: null, change };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (pattern: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, 'iu');

/** «ціна», «прайс», «вартість», «скільки», «коштує» and their forms, the Russian ones too, as whole words. */
const PRICE_WORDS = wholeWord(
  [
    'ціна',
    'ціни',
    'ціну',
    'ціні',
    'ціною',
    'цін',
    'цінам',
    'цінами',
    'цінах',
    'прайс\\p{L}*',
    'вартість',
    'вартості',
    'вартістю',
    'вартостей',
    'скільки',
    'скіки',
    'кошту\\p{L}*',
    'цена',
    'цены',
    'цену',
    'цене',
    'ценой',
    'цен',
    'ценам',
    'ценами',
    'ценах',
    'стоимость',
    'стоимости',
    'стоимостью',
    'сколько',
    'скока',
    'стоит',
    'стоят',
    'стоить',
    'стоило',
  ].join('|'),
);

/**
 * The new messages ask about the agency's services: a price word, or a service's title or another name customers
 * use, as whole words. What makes a silenced turn worth asking the team about.
 */
export function asksAboutServices(words: string, config: AgencyConfig): boolean {
  if (PRICE_WORDS.test(words)) return true;
  return config.services
    .flatMap((s) => [s.title, ...s.aliases])
    .map((name) => name.trim())
    .filter(Boolean)
    .some((name) => wholeWord(escape(name)).test(words));
}
