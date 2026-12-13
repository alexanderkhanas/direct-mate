import { colorsMatch, findColorWords } from '../../common/color-i18n';
import { sameSize } from '../agent/catalog/catalog-format';
import type { SimulatorTurnExpect } from '../../scripts/scenarios/types';
import type { StyleViolation } from '../agent/agent.types';
import type { OutgoingMessage, TurnHandoff, TurnRunResult } from '../conversations/turn-runner.service';
import type { OrderDraftView } from '../orders/order-draft.service';
import type { LeadBriefView } from '../leads/lead-brief.service';
import type { ShortlistItem } from './shortlist';

/**
 * A fact about what the system did this turn (silent or answered, the rule that decided, a handoff, a tool, the lead,
 * the order), checked against what the scenario expected. A fact that doesn't match is a flag: a place to look first
 * when reading the run, never a verdict. Runs are judged by reading them.
 */
export interface AssertionResult {
  field: string;
  pass: boolean;
  expected: unknown;
  actual: unknown;
}

/** What a turn produced, read back from the result and the database. */
export interface TurnOutcome {
  status: TurnRunResult['status'];
  messages: OutgoingMessage[];
  handoff: TurnHandoff | null;
  toolCalls: string[];
  /** The conversation's open draft, or else its last placed one. */
  draft: OrderDraftView | null;
  orderPlaced: boolean;
  paymentDetailsSent: boolean;
  /** Style problems left in the reply that was sent. */
  finalStyle: StyleViolation[];
  /** The turn's message landed in a different conversation than the previous turn's. */
  newConversation: boolean;
  /** Products the bot offered this turn (`shortlist.ts`). */
  shortlist?: ShortlistItem[];
  /** Why a `silent` turn sent nothing. */
  silentReason?: string | null;
  /** The conversation's lead brief after the turn (agency stores). */
  lead?: LeadBriefView | null;
  /** The team's «➕ Доповнення до заявки» this turn, as returned outside live mode. */
  leadUpdate?: string | null;
  /** The agency's engagement rule that decided the turn (`TurnRunResult.engagement`). */
  engagementRule?: string | null;
  /** The engagement screen's verdict, when the screen decided. */
  engagementVerdict?: string | null;
  /** The question this turn put to the team (agency, stage 3c). */
  teamQuestion?: { number: number } | null;
  /** What this turn passed to the team about a current client (agency, stage 3e). */
  teamNotice?: { note: string } | null;
  /**
   * A `teamAnswer` turn: what the team's message did, whether a follow-up turn of the agent ran and passed the answer
   * on, and the scopes of the facts it kept.
   */
  teamTurn?: { action: string; followUp: boolean; relayed: boolean; kept: Array<{ scope: string }> } | null;
  /** A reminder turn (stage 7): how the reminder ended, as its row records it. */
  followUp?: string | null;
}

export type OutcomeExpect = Pick<
  SimulatorTurnExpect,
  | 'handoff'
  | 'newConversation'
  | 'handoffReason'
  | 'replyContains'
  | 'replyNotContains'
  | 'replyMaxChars'
  | 'replyMentionsSize'
  | 'replyMentionsColor'
  | 'imageCount'
  | 'imageCountMin'
  | 'imageContains'
  | 'toolCalled'
  | 'toolNotCalled'
  | 'orderDraft'
  | 'orderPlaced'
  | 'paymentDetailsSent'
  | 'shortlist'
  | 'silent'
  | 'silentReason'
  | 'engagement'
  | 'silentOk'
  | 'lead'
  | 'skipped'
  | 'teamQuestionAsked'
  | 'teamNoticeSent'
  | 'teamAnswer'
  | 'welcome'
  | 'drafted'
  | 'followUp'
>;

const list = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * What a reader should look for in a turn: the scenario's own note, then its wording fields in plain words. Code
 * doesn't check wording: the agent words every reply its own way, so a substring test fails correct replies.
 */
export function lookFor(expect: OutcomeExpect, note?: string): string[] {
  const quoted = (v: string | string[] | undefined) => list(v).map((s) => `«${s}»`).join(', ');
  const notes: string[] = [];
  if (note) notes.push(note);
  if (expect.replyContains !== undefined) notes.push(`Mentions ${quoted(expect.replyContains)}`);
  if (expect.replyNotContains !== undefined) notes.push(`Doesn't say ${quoted(expect.replyNotContains)}`);
  if (expect.replyMentionsSize !== undefined) notes.push(`Names size ${list(expect.replyMentionsSize).join(', ')}`);
  if (expect.replyMentionsColor !== undefined) notes.push(`Names the colour ${list(expect.replyMentionsColor).join(', ')}`);
  if (expect.replyMaxChars !== undefined) notes.push(`The reply stays under ${expect.replyMaxChars} characters`);
  const s = expect.shortlist;
  if (s) {
    const count =
      s.min !== undefined && s.max !== undefined
        ? s.min === s.max
          ? `${s.min}`
          : `${s.min}–${s.max}`
        : s.min !== undefined
          ? `at least ${s.min}`
          : s.max !== undefined
            ? `at most ${s.max}`
            : null;
    const parts = [
      count && `${count} product(s)`,
      s.category && `from ${s.category}`,
      ...Object.entries(s.attributes ?? {}).map(([key, values]) => `${key}: ${values.join(' or ')}`),
    ].filter(Boolean);
    notes.push(`Offers ${parts.join(', ') || 'products'}`);
  }
  return notes;
}

const SIZE_TOKEN = /^(XXXL|XXL|XL|XXS|XS|[2-6]XL|S|M|L|\d{2})$/;

/** Handoffs that mean the agent failed rather than chose to hand off. */
const FAILURE_HANDOFFS = new Set([
  'agent_error',
  'runner_error',
  'step_limit',
  'empty_reply',
  'ungrounded_reply',
  'order_failed',
  'lead_failed',
  'team_question_failed',
  'team_notice_failed',
]);

/** Engine-memory fields with no outcome equivalent; reported when dropped. */
const ROUTE_ONLY_STATE_FIELDS = [
  'selectionState',
  'selectedProductId',
  'selectedVariantName',
  'selectedColor',
  'selectedSize',
  'variantStep',
  'lastAction',
  'awaitingField',
  'preQualifyCollected',
  'recommendedSkinType',
  'shouldOfferSizeHelp',
  'awaitingPreQualifyAnswer',
] as const;

/**
 * Turns a classifier-era `expect` into outcome assertions. Fields that only
 * described the old engine's route have no equivalent; they're returned in
 * `dropped` so a turn left with nothing real to check is visible.
 */
export function mapLegacyExpect(expect: SimulatorTurnExpect): { expect: OutcomeExpect; dropped: string[] } {
  const {
    decision,
    scenario,
    extraReplyCount,
    extraReplyImageContains,
    state,
    note: _note,
    ...outcomes
  } = expect;
  const out: OutcomeExpect = { ...outcomes, ...(outcomes.orderDraft && { orderDraft: { ...outcomes.orderDraft } }) };
  const dropped: string[] = [];

  // The engine printed catalog values verbatim («Білий», "M"); the agent
  // writes Ukrainian («біла», «M і L»). A `replyContains` that is only a colour
  // or only sizes means "mentions that colour/size", so check it that way.
  if (outcomes.replyContains !== undefined) {
    const original = list(outcomes.replyContains);
    const substrings: string[] = [];
    for (const s of original) {
      const parts = s.split(/[,\s]+/).filter(Boolean);
      const colors = findColorWords(s);
      if (parts.length > 0 && parts.every((p) => SIZE_TOKEN.test(p))) {
        out.replyMentionsSize = [...list(out.replyMentionsSize), ...parts];
      } else if (colors.length === 1 && colors[0].word === s.trim().toLowerCase()) {
        out.replyMentionsColor = [...list(out.replyMentionsColor), s.trim()];
      } else {
        substrings.push(s);
      }
    }
    if (substrings.length !== original.length) {
      if (substrings.length > 0) out.replyContains = substrings;
      else delete out.replyContains;
    }
  }

  if (decision === 'handoff') out.handoff ??= true;
  else if (decision === 'reply') out.handoff ??= false;
  else if (decision === 'create_draft_order') {
    out.orderPlaced ??= true;
    out.handoff ??= false;
  }
  if (scenario !== undefined) dropped.push('scenario');
  if (extraReplyCount !== undefined) dropped.push('extraReplyCount');
  if (extraReplyImageContains !== undefined) out.imageContains ??= extraReplyImageContains;

  if (state) {
    if (state.orderCreated !== undefined) out.orderPlaced ??= state.orderCreated;
    if (state.cartLength !== undefined) out.orderDraft = { ...out.orderDraft, itemCount: state.cartLength };
    if (state.cartHasVariant !== undefined) {
      out.orderDraft = {
        ...out.orderDraft,
        items: [...(out.orderDraft?.items ?? []), { variantIncludes: state.cartHasVariant }],
      };
    }
    if (state.recommendedSize !== undefined) {
      const sizes = out.replyMentionsSize === undefined ? [] : ([] as string[]).concat(out.replyMentionsSize);
      out.replyMentionsSize = [...sizes, state.recommendedSize];
    }
    for (const field of ROUTE_ONLY_STATE_FIELDS) {
      if (state[field] !== undefined) dropped.push(`state.${field}`);
    }
  }
  return { expect: out, dropped };
}

/** The facts a turn's `expect` names, checked. Its wording fields aren't checked: they become notes (`lookFor`). */
export function evaluateExpect(expect: OutcomeExpect, o: TurnOutcome): AssertionResult[] {
  const results: AssertionResult[] = [];
  const push = (field: string, pass: boolean, expected: unknown, actual: unknown) =>
    results.push({ field, pass, expected, actual });

  const images = o.messages.flatMap((m) => m.imageUrls ?? []);

  if (expect.handoff !== undefined) {
    push('handoff', !!o.handoff === expect.handoff, expect.handoff, o.handoff?.reason ?? false);
  }
  if (expect.newConversation !== undefined) {
    push('newConversation', o.newConversation === expect.newConversation, expect.newConversation, o.newConversation);
  }
  if (expect.handoffReason !== undefined) {
    push('handoffReason', o.handoff?.reason === expect.handoffReason, expect.handoffReason, o.handoff?.reason ?? null);
  }
  if (expect.imageCount !== undefined) push('imageCount', images.length === expect.imageCount, expect.imageCount, images.length);
  if (expect.imageCountMin !== undefined) {
    push('imageCountMin', images.length >= expect.imageCountMin, `>= ${expect.imageCountMin}`, images.length);
  }
  if (expect.imageContains !== undefined) {
    const sub = expect.imageContains.toLowerCase();
    push('imageContains', images.some((u) => u.toLowerCase().includes(sub)), sub, images);
  }
  for (const tool of list(expect.toolCalled)) push('toolCalled', o.toolCalls.includes(tool), tool, o.toolCalls);
  for (const tool of list(expect.toolNotCalled)) push('toolNotCalled', !o.toolCalls.includes(tool), `NOT ${tool}`, o.toolCalls);

  const draft = expect.orderDraft;
  if (draft) {
    const items = o.draft?.items ?? [];
    const described = items.map((i) => `${i.title} (${[i.color, i.size].filter(Boolean).join(', ')})`);
    if (draft.itemCount !== undefined) push('orderDraft.itemCount', items.length === draft.itemCount, draft.itemCount, items.length);
    for (const want of draft.items ?? []) {
      const found = items.some(
        (i) =>
          (!want.titleIncludes || i.title.toLowerCase().includes(want.titleIncludes.toLowerCase())) &&
          (!want.variantIncludes ||
            want.variantIncludes
              .split(',')
              .map((p) => p.trim())
              .filter(Boolean)
              .every((part) => colorsMatch(i.color, part) || sameSize(i.size, part))),
      );
      push('orderDraft.items', found, want, described);
    }
    if (draft.complete !== undefined) push('orderDraft.complete', (o.draft?.complete ?? false) === draft.complete, draft.complete, o.draft?.missingFields ?? 'no draft');
    for (const [field, want] of Object.entries(draft.customer ?? {})) {
      const c = o.draft?.customer;
      const actual = field === 'novaPoshtaBranch' ? c?.branch : (c as Record<string, string | null> | undefined)?.[field];
      const pass =
        field === 'phone'
          ? !!actual && actual.replace(/\D/g, '').endsWith(want.replace(/\D/g, '').slice(-9))
          : !!actual && actual.toLowerCase().includes(want.toLowerCase());
      push(`orderDraft.customer.${field}`, pass, want, actual ?? null);
    }
  }
  if (expect.orderPlaced !== undefined) push('orderPlaced', o.orderPlaced === expect.orderPlaced, expect.orderPlaced, o.orderPlaced);
  if (expect.paymentDetailsSent !== undefined) {
    push('paymentDetailsSent', o.paymentDetailsSent === expect.paymentDetailsSent, expect.paymentDetailsSent, o.paymentDetailsSent);
  }

  if (expect.silent !== undefined) push('silent', (o.status === 'silent') === expect.silent, expect.silent, o.status);
  if (expect.silentReason !== undefined) {
    push('silentReason', o.silentReason === expect.silentReason, expect.silentReason, o.silentReason ?? null);
  }
  if (expect.engagement !== undefined) {
    // `screen:team` also names the screen's verdict; `screen` alone only the rule.
    const decided = o.engagementRule ? [o.engagementRule, o.engagementVerdict].filter(Boolean).join(':') : null;
    const actual = expect.engagement.includes(':') ? decided : (o.engagementRule ?? null);
    push('engagement', actual === expect.engagement, expect.engagement, decided);
  }
  const lead = expect.lead;
  if (lead) {
    const brief = o.lead ?? null;
    if (lead.submitted !== undefined) {
      push('lead.submitted', (brief?.status === 'submitted') === lead.submitted, lead.submitted, brief?.status ?? 'no brief');
    }
    if (lead.kind !== undefined) push('lead.kind', brief?.kind === lead.kind, lead.kind, brief?.kind ?? null);
    for (const service of lead.services ?? []) {
      push('lead.services', !!brief?.services.includes(service), service, brief?.services ?? []);
    }
    if (lead.contact?.telegram !== undefined) {
      const norm = (nick: string | null | undefined) => (nick ?? '').trim().replace(/^@/, '').toLowerCase();
      push('lead.contact.telegram', !!brief && norm(brief.contact.telegram) === norm(lead.contact.telegram), lead.contact.telegram, brief?.contact.telegram ?? null);
    }
    if (lead.contact?.phone !== undefined) {
      const tail = lead.contact.phone.replace(/\D/g, '').slice(-9);
      const actual = brief?.contact.phone ?? null;
      push('lead.contact.phone', !!actual && actual.replace(/\D/g, '').endsWith(tail), lead.contact.phone, actual);
    }
    for (const [key, want] of Object.entries(lead.answers ?? {})) {
      const actual = brief?.answers[key] ?? null;
      push(`lead.answers.${key}`, !!actual && actual.toLowerCase().includes(want.toLowerCase()), want, actual);
    }
    if (lead.updateSent !== undefined) {
      push('lead.updateSent', !!o.leadUpdate === lead.updateSent, lead.updateSent, o.leadUpdate ? 'sent' : 'none');
    }
  }
  if (expect.skipped !== undefined) push('skipped', (o.status === 'skipped') === expect.skipped, expect.skipped, o.status);
  if (expect.drafted !== undefined) push('drafted', (o.status === 'drafted') === expect.drafted, expect.drafted, o.status);
  if (expect.followUp !== undefined) push('followUp', o.followUp === expect.followUp, expect.followUp, o.followUp ?? 'no reminder');
  if (expect.teamQuestionAsked !== undefined) {
    const asked = o.teamQuestion ? `№${o.teamQuestion.number}` : 'none';
    push('teamQuestionAsked', !!o.teamQuestion === expect.teamQuestionAsked, expect.teamQuestionAsked, asked);
  }
  if (expect.teamNoticeSent !== undefined) {
    push('teamNoticeSent', !!o.teamNotice === expect.teamNoticeSent, expect.teamNoticeSent, o.teamNotice ? 'sent' : 'none');
  }
  if (expect.welcome !== undefined) {
    const sent = o.messages.some((m) => m.kind === 'welcome');
    push('welcome', sent === expect.welcome, expect.welcome, sent);
  }
  const team = expect.teamAnswer;
  if (team) {
    const t = o.teamTurn ?? null;
    if (team.action !== undefined) push('teamAnswer.action', t?.action === team.action, team.action, t?.action ?? 'not a team answer');
    if (team.relayed !== undefined) push('teamAnswer.relayed', (t?.relayed ?? false) === team.relayed, team.relayed, t?.relayed ?? false);
    const scopes = (t?.kept ?? []).map((k) => k.scope);
    if (team.kept?.store !== undefined) {
      push('teamAnswer.kept.store', scopes.includes('store') === team.kept.store, team.kept.store, scopes);
    }
    if (team.kept?.contact !== undefined) {
      push('teamAnswer.kept.contact', scopes.includes('contact') === team.kept.contact, team.kept.contact, scopes);
    }
  }
  return results;
}

/** «replied, handed_off or silent». */
const allowed = (statuses: string[]) => `${statuses.slice(0, -1).join(', ')} or ${statuses.at(-1)}`;

/**
 * Checked on every turn, whatever the scenario says: the turn was answered
 * (a reply held for the team's approval in hybrid mode counts: `drafted`;
 * or silent, when the turn expects silence or allows it with `silentOk`;
 * skipped, when it expects that, or for the team's answer when nothing was
 * left for the agent to pass on), didn't fail into a handoff (unless that
 * exact reason is expected), and the sent reply has no style problems left.
 */
export function implicitChecks(o: TurnOutcome, expect: OutcomeExpect): AssertionResult[] {
  const reason = o.handoff?.reason;
  const silenceOk = expect.silent === true || expect.silentOk === true || expect.followUp === 'silent';
  const skipOk = expect.skipped === true || (!!o.teamTurn && !o.teamTurn.followUp);
  return [
    {
      field: 'implicit.answered',
      pass:
        o.status === 'replied' ||
        o.status === 'drafted' ||
        o.status === 'handed_off' ||
        (o.status === 'silent' && silenceOk) ||
        (o.status === 'skipped' && skipOk),
      expected: allowed(['replied', 'drafted', 'handed_off', ...(silenceOk ? ['silent'] : []), ...(skipOk ? ['skipped'] : [])]),
      actual: o.status,
    },
    {
      field: 'implicit.noFailureHandoff',
      pass: !reason || !FAILURE_HANDOFFS.has(reason) || expect.handoffReason === reason,
      expected: 'no failure handoff',
      actual: reason ?? null,
    },
    {
      field: 'implicit.style',
      pass: o.finalStyle.length === 0,
      expected: 'no style problems',
      actual: o.finalStyle.map((s) => s.match),
    },
  ];
}
