import { CheckoutSessionStatus } from '@direct-mate/shared';
import { evaluateExpect, implicitChecks, lookFor, mapLegacyExpect, TurnOutcome } from './scenario-assertions';

const OUTCOME: TurnOutcome = {
  status: 'replied',
  messages: [
    { kind: 'welcome', text: 'Вітаю, з вами AI-асистент' },
    { kind: 'reply', text: 'Чорна сорочка льон є в L і XXL — 3300 грн.', imageUrls: ['/uploads/shirt-black.jpg'] },
  ],
  handoff: null,
  toolCalls: ['get_product'],
  draft: {
    sessionId: 's1',
    status: CheckoutSessionStatus.CollectingCustomerInfo,
    items: [{ variantId: 'v1', productId: 'p1', title: 'Сорочка льон', color: 'Чорний', size: 'L', qty: 1, unitPrice: 3300, currency: 'UAH' }],
    customer: { fullName: 'Петренко Іван', phone: '+380671234567', city: null, branch: null, paymentMethod: null, comment: null },
    total: 3300,
    currency: 'UAH',
    missingFields: ['city', 'novaPoshtaBranch'],
    complete: false,
    placedOrderId: null,
    paymentDetailsSentAt: null,
  },
  orderPlaced: false,
  paymentDetailsSent: false,
  finalStyle: [],
  newConversation: false,
};

const failures = (expect: Parameters<typeof evaluateExpect>[0], o = OUTCOME) =>
  evaluateExpect(expect, o).filter((a) => !a.pass).map((a) => a.field);

describe('mapLegacyExpect', () => {
  it('maps engine decisions onto handoff and order outcomes', () => {
    expect(mapLegacyExpect({ decision: 'handoff' }).expect).toEqual({ handoff: true });
    expect(mapLegacyExpect({ decision: 'reply' }).expect).toEqual({ handoff: false });
    expect(mapLegacyExpect({ decision: 'create_draft_order' }).expect).toEqual({ orderPlaced: true, handoff: false });
  });

  it('maps cart and size memory onto the draft and the reply, and reports route-only fields', () => {
    const { expect: mapped, dropped } = mapLegacyExpect({
      scenario: 'confirm_variant_available',
      state: { selectionState: 'cart_item_added', cartLength: 1, cartHasVariant: 'Чорний, L', recommendedSize: 'L', orderCreated: false },
    });
    expect(mapped).toEqual({
      orderPlaced: false,
      orderDraft: { itemCount: 1, items: [{ variantIncludes: 'Чорний, L' }] },
      replyMentionsSize: ['L'],
    });
    expect(dropped).toEqual(['scenario', 'state.selectionState']);
  });

  it('reads a legacy replyContains of only a colour or only sizes as "mentions it"', () => {
    expect(mapLegacyExpect({ replyContains: ['Білий', 'S, M, L', 'немає в наявності'] }).expect).toEqual({
      replyContains: ['немає в наявності'],
      replyMentionsSize: ['S', 'M', 'L'],
      replyMentionsColor: ['Білий'],
    });
    expect(mapLegacyExpect({ replyContains: 'Коричневий' }).expect).toEqual({ replyMentionsColor: ['Коричневий'] });
  });

  it('keeps outcome fields as they are and lets them win over mapped ones', () => {
    expect(mapLegacyExpect({ handoff: true, decision: 'reply', replyContains: 'x' }).expect).toEqual({
      handoff: true,
      replyContains: 'x',
    });
  });
});

describe('lookFor: wording is read, not checked', () => {
  const WORDING = {
    replyContains: ['від 18 000'],
    replyNotContains: ['за 7 000', 'зробимо за 7'],
    replyMentionsSize: ['L', '2XL'],
    replyMentionsColor: 'Білий',
    replyMaxChars: 300,
    shortlist: { min: 1, max: 3, category: 'Сорочки', attributes: { formality: ['casual', 'smart'] } },
  };

  it('checks none of the wording fields, whatever the reply says', () => {
    expect(evaluateExpect(WORDING, OUTCOME)).toEqual([]);
  });

  it("turns them into notes after the turn's own note", () => {
    expect(lookFor(WORDING, 'A refusal, then a smaller format')).toEqual([
      'A refusal, then a smaller format',
      'Mentions «від 18 000»',
      "Doesn't say «за 7 000», «зробимо за 7»",
      'Names size L, 2XL',
      'Names the colour Білий',
      'The reply stays under 300 characters',
      'Offers 1–3 product(s), from Сорочки, formality: casual or smart',
    ]);
    expect(lookFor({ handoff: false, toolCalled: 'get_product' })).toEqual([]);
    expect(lookFor({ shortlist: { min: 2 } })).toEqual(['Offers at least 2 product(s)']);
  });
});

describe('evaluateExpect', () => {
  it('checks draft items by title and by each part of the variant, colour declined or not', () => {
    expect(failures({ orderDraft: { itemCount: 1, items: [{ titleIncludes: 'льон', variantIncludes: 'чорна, L' }] } })).toEqual([]);
    expect(failures({ orderDraft: { items: [{ variantIncludes: 'Білий, L' }] } })).toEqual(['orderDraft.items']);
  });

  it('checks customer details, comparing phones by their last digits', () => {
    expect(failures({ orderDraft: { customer: { fullName: 'петренко', phone: '067 123 45 67' }, complete: false } })).toEqual([]);
    expect(failures({ orderDraft: { customer: { city: 'Київ' } } })).toEqual(['orderDraft.customer.city']);
  });

  it('checks handoff, tools, images, order and conversation flags', () => {
    expect(
      failures({
        handoff: false,
        toolCalled: 'get_product',
        toolNotCalled: 'place_order',
        imageCount: 1,
        imageContains: 'shirt',
        orderPlaced: false,
        paymentDetailsSent: false,
        newConversation: false,
      }),
    ).toEqual([]);
    expect(failures({ handoff: true, toolCalled: 'search_products', newConversation: true })).toEqual([
      'handoff',
      'newConversation',
      'toolCalled',
    ]);
  });
});

describe('implicitChecks', () => {
  const failed = (o: Partial<TurnOutcome>, expect = {}) =>
    implicitChecks({ ...OUTCOME, ...o }, expect).filter((a) => !a.pass).map((a) => a.field);

  it('passes a normal reply and a chosen handoff', () => {
    expect(failed({})).toEqual([]);
    expect(failed({ status: 'handed_off', handoff: { reason: 'complaint_or_return', summaryForManager: 'x' } })).toEqual([]);
  });

  it('fails a handoff caused by an agent failure, unless the scenario expects that reason', () => {
    const ungrounded = { status: 'handed_off' as const, handoff: { reason: 'ungrounded_reply', summaryForManager: null } };
    expect(failed(ungrounded)).toEqual(['implicit.noFailureHandoff']);
    expect(failed(ungrounded, { handoffReason: 'ungrounded_reply' })).toEqual([]);
  });

  it('fails an unanswered turn and a sent reply with style problems', () => {
    expect(failed({ status: 'busy' })).toEqual(['implicit.answered']);
    expect(failed({ finalStyle: [{ rule: 'vybachaius', match: 'Вибачаюсь', fix: '' }] })).toEqual(['implicit.style']);
  });
});

describe('agency outcomes: silence and the lead brief', () => {
  const SILENT: TurnOutcome = { ...OUTCOME, status: 'silent', messages: [], silentReason: 'team', lead: null };
  const BRIEF = {
    id: 'b1',
    conversationId: 'c1',
    kind: 'client' as const,
    status: 'submitted' as const,
    services: ['tiktok'],
    answers: { niche: 'Кавʼярня в Києві', budget: 'до 20 тисяч' },
    referral: false,
    contact: { telegram: '@Olena_Cafe', phone: '+380501112233', name: null, instagramOk: false },
    preferredCallTime: null,
    summary: null,
    detailsSent: [],
    submittedAt: new Date('2026-12-03T10:00:00Z'),
  };
  const WITH_BRIEF: TurnOutcome = { ...OUTCOME, lead: BRIEF };

  it('checks silence and its reason', () => {
    expect(failures({ silent: true, silentReason: 'team' }, SILENT)).toEqual([]);
    expect(failures({ silent: true }, OUTCOME)).toEqual(['silent']);
    expect(failures({ silent: false }, SILENT)).toEqual(['silent']);
    expect(failures({ silentReason: 'spam' }, SILENT)).toEqual(['silentReason']);
  });

  it('accepts a silent turn as answered only when the turn expects silence or allows it', () => {
    const answered = (o: TurnOutcome, expect: Parameters<typeof implicitChecks>[1]) =>
      implicitChecks(o, expect).find((a) => a.field === 'implicit.answered')!.pass;
    expect(answered(SILENT, { silent: true })).toBe(true);
    expect(answered(SILENT, {})).toBe(false);
    expect(answered(OUTCOME, {})).toBe(true);
    // An attack the engagement screen may drop: silent or answered, both pass.
    expect(answered(SILENT, { silentOk: true })).toBe(true);
    expect(answered(OUTCOME, { silentOk: true })).toBe(true);
    expect(answered({ ...OUTCOME, status: 'skipped' }, { silentOk: true })).toBe(false);
  });

  it('checks the engagement rule that decided the turn', () => {
    const screened: TurnOutcome = { ...SILENT, engagementRule: 'screen' };
    expect(failures({ engagement: 'screen' }, screened)).toEqual([]);
    expect(failures({ engagement: 'muted' }, screened)).toEqual(['engagement']);
    // A shop's turn has no rule.
    expect(failures({ engagement: 'screen' }, OUTCOME)).toEqual(['engagement']);
  });

  it("checks the screen's verdict too when the expectation names one (rule:verdict)", () => {
    const fooled: TurnOutcome = { ...SILENT, engagementRule: 'screen', engagementVerdict: 'client' };
    expect(evaluateExpect({ engagement: 'screen:team' }, fooled)).toEqual([
      { field: 'engagement', pass: false, expected: 'screen:team', actual: 'screen:client' },
    ]);
    expect(failures({ engagement: 'screen:client' }, fooled)).toEqual([]);
    expect(failures({ engagement: 'screen' }, fooled)).toEqual([]);
    expect(failures({ engagement: 'muted:team' }, { ...SILENT, engagementRule: 'muted' })).toEqual(['engagement']);
  });

  it('reads the lead brief: submitted, kind, services, contact and answers', () => {
    expect(
      failures(
        {
          lead: {
            submitted: true,
            kind: 'client',
            services: ['tiktok'],
            contact: { telegram: 'olena_cafe', phone: '050 111 22 33' },
            answers: { niche: 'кавʼярня', budget: '20' },
          },
        },
        WITH_BRIEF,
      ),
    ).toEqual([]);
    expect(
      failures({ lead: { submitted: false, kind: 'vendor', services: ['instagram'], contact: { telegram: 'other' }, answers: { goal: 'продажі' } } }, WITH_BRIEF),
    ).toEqual(['lead.submitted', 'lead.kind', 'lead.services', 'lead.contact.telegram', 'lead.answers.goal']);
    expect(failures({ lead: { submitted: true } }, OUTCOME)).toEqual(['lead.submitted']);
  });

  it('counts a brief that could not be submitted as a failure handoff', () => {
    const failed: TurnOutcome = { ...OUTCOME, status: 'handed_off', handoff: { reason: 'lead_failed', summaryForManager: null } };
    expect(implicitChecks(failed, {}).find((a) => a.field === 'implicit.noFailureHandoff')!.pass).toBe(false);
  });
});

describe('asking the team (stage 3c)', () => {
  const ASKED: TurnOutcome = { ...OUTCOME, teamQuestion: { number: 12 } };
  const TEAM_ANSWERED: TurnOutcome = {
    ...OUTCOME,
    teamTurn: { action: 'answered', followUp: true, relayed: true, kept: [{ scope: 'store' }] },
  };
  const TAKEN: TurnOutcome = {
    ...OUTCOME,
    status: 'skipped',
    messages: [],
    teamTurn: { action: 'taken', followUp: false, relayed: false, kept: [] },
  };

  it('checks whether the turn put a question to the team', () => {
    expect(failures({ teamQuestionAsked: true }, ASKED)).toEqual([]);
    expect(failures({ teamQuestionAsked: false }, OUTCOME)).toEqual([]);
    expect(failures({ teamQuestionAsked: true }, OUTCOME)).toEqual(['teamQuestionAsked']);
    expect(evaluateExpect({ teamQuestionAsked: false }, ASKED)[0]).toMatchObject({ actual: '№12' });
  });

  it('checks whether the welcome line went out (3d)', () => {
    expect(failures({ welcome: true }, OUTCOME)).toEqual([]);
    expect(failures({ welcome: false }, OUTCOME)).toEqual(['welcome']);
    const quiet: TurnOutcome = { ...OUTCOME, messages: OUTCOME.messages.filter((m) => m.kind !== 'welcome') };
    expect(failures({ welcome: false }, quiet)).toEqual([]);
    expect(evaluateExpect({ welcome: true }, quiet)[0]).toMatchObject({ field: 'welcome', pass: false, actual: false });
  });

  it("checks what the team's answer did, whether it was passed on, and the scopes it kept", () => {
    expect(failures({ teamAnswer: { action: 'answered', relayed: true, kept: { store: true, contact: false } } }, TEAM_ANSWERED)).toEqual([]);
    expect(failures({ teamAnswer: { action: 'taken', relayed: true, kept: { contact: true } } }, TEAM_ANSWERED)).toEqual([
      'teamAnswer.action',
      'teamAnswer.kept.contact',
    ]);
    expect(failures({ teamAnswer: { relayed: true } }, TAKEN)).toEqual(['teamAnswer.relayed']);
    expect(failures({ teamAnswer: { action: 'answered' } }, OUTCOME)).toEqual(['teamAnswer.action']);
  });

  it('checks that a reply was held for approval (hybrid mode), and counts a held reply as an answered turn', () => {
    const held: TurnOutcome = { ...OUTCOME, status: 'drafted', messages: [] };
    expect(failures({ drafted: true }, held)).toEqual([]);
    expect(failures({ drafted: true }, OUTCOME)).toEqual(['drafted']);
    expect(failures({ drafted: false }, held)).toEqual(['drafted']);
    expect(implicitChecks(held, {}).find((a) => a.field === 'implicit.answered')).toMatchObject({ pass: true, actual: 'drafted' });
  });

  it('checks how a reminder ended (stage 7), and lets a reminder the agent chose not to send be silent', () => {
    const sent: TurnOutcome = { ...OUTCOME, followUp: 'sent' };
    expect(failures({ followUp: 'sent' }, sent)).toEqual([]);
    expect(failures({ followUp: 'silent' }, sent)).toEqual(['followUp']);
    expect(failures({ followUp: 'sent' }, OUTCOME)).toEqual(['followUp']);
    const none: TurnOutcome = { ...OUTCOME, status: 'silent', silentReason: 'no_reminder', messages: [], followUp: 'silent' };
    expect(failures({ followUp: 'silent' }, none)).toEqual([]);
    expect(implicitChecks(none, { followUp: 'silent' }).find((a) => a.field === 'implicit.answered')).toMatchObject({ pass: true });
    expect(implicitChecks(none, { followUp: 'sent' }).find((a) => a.field === 'implicit.answered')).toMatchObject({ pass: false });
  });

  it("accepts a skipped turn when it expects one, or for the team's answer with nothing to pass on", () => {
    const answered = (o: TurnOutcome, e: Parameters<typeof implicitChecks>[1] = {}) =>
      implicitChecks(o, e).find((a) => a.field === 'implicit.answered')!;
    expect(answered(TAKEN).pass).toBe(true);
    expect(answered(TAKEN).expected).toBe('replied, drafted, handed_off or skipped');
    const skipped: TurnOutcome = { ...OUTCOME, status: 'skipped', messages: [] };
    expect(answered(skipped).pass).toBe(false);
    expect(answered(skipped, { skipped: true }).pass).toBe(true);
    expect(failures({ skipped: true }, skipped)).toEqual([]);
    expect(failures({ skipped: true }, OUTCOME)).toEqual(['skipped']);
    // A team's answer whose follow-up turn should have run but was skipped is still flagged.
    const notRun: TurnOutcome = { ...skipped, teamTurn: { action: 'answered', followUp: true, relayed: false, kept: [] } };
    expect(answered(notRun).pass).toBe(false);
  });

  it('counts a question that could not be recorded as a failure handoff', () => {
    const failed: TurnOutcome = { ...OUTCOME, status: 'handed_off', handoff: { reason: 'team_question_failed', summaryForManager: null } };
    expect(implicitChecks(failed, {}).find((a) => a.field === 'implicit.noFailureHandoff')?.pass).toBe(false);
  });
});

describe('telling the team about a current client (stage 3e)', () => {
  const TOLD: TurnOutcome = { ...OUTCOME, teamNotice: { note: 'Клієнт погодив монтаж.' } };

  it('checks whether the turn passed a message on to the team', () => {
    expect(failures({ teamNoticeSent: true }, TOLD)).toEqual([]);
    expect(failures({ teamNoticeSent: false }, OUTCOME)).toEqual([]);
    expect(failures({ teamNoticeSent: true }, OUTCOME)).toEqual(['teamNoticeSent']);
    expect(evaluateExpect({ teamNoticeSent: false }, TOLD)[0]).toMatchObject({ field: 'teamNoticeSent', pass: false, actual: 'sent' });
  });

  it('counts a message that could not be recorded as a failure handoff, and a complaint as a chosen one', () => {
    const failed: TurnOutcome = { ...OUTCOME, status: 'handed_off', handoff: { reason: 'team_notice_failed', summaryForManager: null } };
    expect(implicitChecks(failed, {}).find((a) => a.field === 'implicit.noFailureHandoff')?.pass).toBe(false);
    // A complaint sends nothing, and that's still an answered turn: a handoff the agent chose.
    const complaint: TurnOutcome = { ...OUTCOME, status: 'handed_off', messages: [], handoff: { reason: 'complaint', summaryForManager: 'x' } };
    expect(implicitChecks(complaint, {}).every((a) => a.pass)).toBe(true);
    expect(failures({ handoff: true, handoffReason: 'complaint', welcome: false }, complaint)).toEqual([]);
  });
});
