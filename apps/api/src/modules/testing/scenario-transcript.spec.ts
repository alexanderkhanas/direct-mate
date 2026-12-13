import type { ScenarioTurnLog } from './scenario-runner.service';
import { flagLine, isFlagged, renderTranscript, type ScenarioRunLog } from './scenario-transcript';

const turn = (over: Partial<ScenarioTurnLog>): ScenarioTurnLog => ({
  turnIndex: 0,
  conversationId: 'c1',
  message: 'Скільки коштує ведення тікток?',
  status: 'replied',
  messages: [],
  handoff: null,
  toolCalls: [],
  attempts: [{ attempt: 1, grounding: [], style: [] } as never],
  draft: null,
  orderPlaced: false,
  paymentDetailsSent: false,
  shortlist: [],
  assertions: [],
  lookFor: [],
  legacyDropped: [],
  model: 'gpt-test',
  usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 } as never,
  durationMs: 3200,
  traceId: 't1',
  ...over,
});

const ANSWERED = turn({
  engagement: { rule: 'screen', verdict: 'client' },
  toolCalls: [{ attempt: 1, toolName: 'update_brief', input: { kind: 'client', services: ['tiktok'] } }],
  messages: [
    { kind: 'welcome', text: 'Вітаю! Я AI-асистент агенції.' },
    { kind: 'reply', text: 'Ведення TikTok — від 18 000 грн на місяць.\nЧим займається ваш бізнес?' },
  ],
  lookFor: ['Mentions «від 18 000»'],
});

const SILENCED = turn({
  turnIndex: 1,
  message: 'Є новини?',
  advanceHours: 30,
  status: 'silent',
  silentReason: 'client_in_work',
  engagement: { rule: 'screen', verdict: 'client_in_work' },
  usage: null,
  model: null,
  assertions: [{ field: 'silent', pass: false, expected: false, actual: 'silent' }],
});

const RUNS: ScenarioRunLog[] = [
  {
    scenario: 'demo_agency_price_opener',
    name: 'demo-agency — a price opener',
    description: 'The price first, then the first questions.',
    tenantId: 'tenant-1',
    flaky: false,
    expectedFailure: null,
    timestamp: '2026-12-05T10:00:00Z',
    turns: [ANSWERED],
  },
  {
    scenario: 'demo_agency_lead_writes_again',
    name: 'demo-agency — a lead writes again',
    tenantId: 'tenant-1',
    flaky: false,
    expectedFailure: null,
    timestamp: '2026-12-05T10:01:00Z',
    turns: [ANSWERED, SILENCED],
  },
];

describe('renderTranscript', () => {
  const md = renderTranscript(RUNS, { label: 'demo-agency', startedAt: '2026-12-05T10:00:00.000Z' });

  it('opens with the totals and lists what is flagged, by scenario and turn', () => {
    expect(md.startsWith('# Simulator run: demo-agency\n')).toBe(true);
    expect(md).toContain('2 scenario(s), 3 turn(s) · 1 flagged · gpt-test · tokens in 2000 (cached 1600) / out 100');
    expect(md).toContain('**Flagged**\n- demo_agency_lead_writes_again: turn 2 (silent)');
  });

  it("writes each turn: the contact's words, what decided it, the tools, the replies, the notes and flags", () => {
    expect(md).toContain('## demo_agency_price_opener\n\n**demo-agency — a price opener**\n\nThe price first, then the first questions.');
    expect(md).toContain('**Contact**\n> Скільки коштує ведення тікток?');
    expect(md).toContain('*decided by screen (client) · replied · 3.2 s*');
    expect(md).toContain('- `update_brief` {"kind":"client","services":["tiktok"]}');
    expect(md).toContain(
      '**Agent**\n> *welcome:* Вітаю! Я AI-асистент агенції.\n>\n> Ведення TikTok — від 18 000 грн на місяць.\n> Чим займається ваш бізнес?',
    );
    expect(md).toContain('**Look for**\n- Mentions «від 18 000»');
  });

  it('shows a silent turn with its reason, the time gap and its flag', () => {
    expect(md).toContain('### Turn 2 (30 h later)');
    expect(md).toContain('*decided by screen (client_in_work) · silent: client_in_work · 3.2 s*');
    expect(md).toContain('⚑ silent: expected false, got silent');
  });
});

describe('renderTranscript: what happened before the agent joined (stage 5a)', () => {
  it('shows the background the scenario seeded, before its turns', () => {
    const md = renderTranscript(
      [
        {
          ...RUNS[0],
          scenario: 'demo_agency_background_returning_lead',
          background: {
            kind: 'client',
            stage: 'call_planned',
            waitingOn: 'contact',
            summary: 'Кавʼярня, хочуть TikTok.',
            agreed: ['Від 18 000 грн на місяць'],
            lastMessageDaysAgo: 40,
          },
        },
      ],
      { label: 'demo-agency', startedAt: '2026-12-06T10:00:00.000Z' },
    );
    const at = md.indexOf('Before the agent joined');
    expect(md.slice(at).split('\n').slice(0, 3)).toEqual([
      'Before the agent joined (seeded, last message 40 days ago): client, call_planned, waiting on contact',
      '- Summary: Кавʼярня, хочуть TikTok.',
      '- Said or settled: Від 18 000 грн на місяць',
    ]);
    expect(at).toBeLessThan(md.indexOf('### Turn 1'));
    expect(renderTranscript(RUNS, { label: 'x', startedAt: '' })).not.toContain('Before the agent joined');
  });
});

describe('flags', () => {
  it('a run is flagged when any turn has a fact that differs', () => {
    expect(isFlagged(RUNS[0])).toBe(false);
    expect(isFlagged(RUNS[1])).toBe(true);
    expect(flagLine({ field: 'engagement', pass: false, expected: 'screen:team', actual: 'screen:client' })).toBe(
      '⚑ engagement: expected screen:team, got screen:client',
    );
  });
});

describe('renderTranscript: asking the team (stage 3c)', () => {
  const ASKING = turn({
    message: 'Скільки коштує ведення LinkedIn?',
    toolCalls: [{ attempt: 1, toolName: 'ask_team', input: { about: 'agency', question: 'Чи ведемо LinkedIn?' } }],
    messages: [{ kind: 'reply', text: 'Уточню в команди й повернуся з відповіддю.' }],
    teamQuestion: { number: 12, question: 'Чи ведемо LinkedIn?', text: '❓ Питання №12 від AI-агента\nAI-агент питає: Чи ведемо LinkedIn?' },
  });
  const ANSWER = turn({
    turnIndex: 1,
    message: '/answer так, від 14 000 грн',
    team: {
      message: '/answer так, від 14 000 грн',
      reply: '✅ №12 · Олена: передаю відповідь.\n💾 Для всіх клієнтів, факт №7: «Ведення LinkedIn — від 14 000 грн.»',
      action: 'answered',
      kept: [{ number: 7, scope: 'store', text: 'Ведення LinkedIn — від 14 000 грн.' }],
      followUp: true,
    },
    messages: [{ kind: 'reply', text: 'Так, LinkedIn ведемо: від 14 000 грн.' }],
    relayed: [12],
  });
  const TAKEN = turn({
    turnIndex: 2,
    message: '/answer я сам напишу',
    status: 'skipped',
    usage: null,
    model: null,
    team: { message: '/answer я сам напишу', reply: '👤 №13 · Олена: чат ваш.', action: 'taken', kept: [], followUp: false },
  });
  const SECOND = turn({ turnIndex: 3, secondContact: true, message: 'А LinkedIn ведете?' });
  const md = renderTranscript(
    [{ scenario: 'demo_agency_team', name: 'team', tenantId: 't', flaky: false, expectedFailure: null, timestamp: '', turns: [ASKING, ANSWER, TAKEN, SECOND] }],
    { label: 'demo-agency', startedAt: '2026-12-05T10:00:00.000Z' },
  );

  it("shows the question as the team would get it, the team's answer, the bot's line and the follow-up turn", () => {
    expect(md).toContain('Question to the team (recorded, not sent):\n```\n❓ Питання №12 від AI-агента');
    expect(md).toContain('### Turn 2 (the team, in Telegram)\n\n**Team**\n> /answer так, від 14 000 грн');
    expect(md).toContain('**Bot (Telegram)**\n> ✅ №12 · Олена: передаю відповідь.');
    expect(md).toContain('*answered · follow-up turn · replied · 3.2 s*');
    expect(md).toContain("**Passed on the team's answer:** №12");
  });

  it('shows a team answer with no follow-up turn, and a turn from the second contact', () => {
    expect(md).toContain('*taken · no follow-up turn · 3.2 s*');
    expect(md).toContain('### Turn 4 (second contact)');
  });
});

describe('renderTranscript: current clients (stage 3e)', () => {
  const TOLD = turn({
    message: 'Все супер, публікуйте 👍',
    engagement: { rule: 'screen', verdict: 'client_in_work' },
    toolCalls: [{ attempt: 1, toolName: 'tell_team', input: { note: 'Клієнт погодив монтаж: можна публікувати.' } }],
    messages: [{ kind: 'reply', text: 'Дякуємо! Передали команді 🙌' }],
    teamNotice: {
      note: 'Клієнт погодив монтаж: можна публікувати.',
      text: '📌 Клієнт пише: Олена @olena.cafe\nКлієнт погодив монтаж: можна публікувати.\n💬 «Все супер, публікуйте 👍»',
    },
  });
  const COMPLAINT = turn({
    turnIndex: 1,
    message: 'Ви вже вдруге зриваєте терміни!',
    status: 'handed_off',
    handoff: { reason: 'complaint', summaryForManager: 'Незадоволена зірваними термінами.' },
  });
  const md = renderTranscript(
    [{ scenario: 'demo_agency_client', name: 'client', tenantId: 't', flaky: false, expectedFailure: null, timestamp: '', turns: [TOLD, COMPLAINT] }],
    { label: 'demo-agency', startedAt: '2026-12-05T10:00:00.000Z' },
  );

  it('shows the message to the team as the team would get it', () => {
    expect(md).toContain('*decided by screen (client_in_work) · replied · 3.2 s*');
    expect(md).toContain('Message to the team (recorded, not sent):\n```\n📌 Клієнт пише: Олена @olena.cafe');
  });

  it('shows a complaint as a handoff with no message from the agent', () => {
    const complaint = md.slice(md.indexOf('### Turn 2'));
    expect(complaint).toContain('**Handoff:** complaint — Незадоволена зірваними термінами.');
    expect(complaint).not.toContain('**Agent**');
  });
});

describe('renderTranscript: hybrid mode (stage 6)', () => {
  const CARD = '📝 Чернетка відповіді · контакт без імені\n\nКлієнт:\n«Скільки коштує тікток?»\n\nAI-агент відповість:\n«Ведення TikTok — від 18 000 грн на місяць.»';
  const HELD = turn({
    status: 'drafted',
    engagement: { rule: 'screen', verdict: 'client' },
    held: { round: 0, card: CARD },
  });
  const REWORKED = turn({
    turnIndex: 1,
    message: 'коротше, і ціну не називай',
    status: 'drafted',
    review: { feedback: 'коротше, і ціну не називай', reply: '✏️ Переробляю. Нова чернетка буде за хвилину.' },
    held: { round: 1, card: CARD.replace('Чернетка відповіді', 'Чернетка відповіді, варіант 2') },
  });
  const APPROVED = turn({
    turnIndex: 2,
    message: '«Надіслати»',
    review: { approved: true, reply: 'Схвалено' },
    messages: [{ kind: 'reply', text: 'Вартість рахуємо після короткого брифу.' }],
    model: null,
    usage: null,
  });
  const md = renderTranscript(
    [{ scenario: 'demo_agency_hybrid', name: 'hybrid', tenantId: 't', flaky: false, expectedFailure: null, timestamp: '', turns: [HELD, REWORKED, APPROVED] }],
    { label: 'demo-agency', startedAt: '2026-12-10T10:00:00.000Z' },
  );

  it('shows a held reply with the card the team would get, and that nothing was sent', () => {
    const first = md.slice(md.indexOf('### Turn 1'), md.indexOf('### Turn 2'));
    expect(first).toContain('*decided by screen (client) · drafted · 3.2 s*');
    expect(first).toContain("*Held for the team's approval: nothing sent.*");
    expect(first).toContain('The card:\n```\n📝 Чернетка відповіді · контакт без імені');
    expect(first).not.toContain('**Agent**');
  });

  it("shows the team's reply to the card, the bot's answer and the rework as the next variant", () => {
    const second = md.slice(md.indexOf('### Turn 2'), md.indexOf('### Turn 3'));
    expect(second).toContain('### Turn 2 (the team, in Telegram)');
    expect(second).toContain('**Team** (a reply to the card)\n> коротше, і ціну не називай');
    expect(second).toContain('**Bot (Telegram)**\n> ✏️ Переробляю. Нова чернетка буде за хвилину.');
    expect(second).toContain("*Held for the team's approval (variant 2): nothing sent.*");
    expect(second).not.toContain('**Contact**');
  });

  it('shows the approval and what the contact gets', () => {
    const third = md.slice(md.indexOf('### Turn 3'));
    expect(third).toContain('**Team** taps «Надіслати»');
    expect(third).toContain('**Agent**\n> Вартість рахуємо після короткого брифу.');
  });
});

describe('renderTranscript: a reminder to a quiet lead (stage 7)', () => {
  const SENT = turn({
    message: '(нагадування: клієнт мовчить)',
    advanceHours: 4,
    followUp: 'sent',
    engagement: { rule: 'replied_before' },
    messages: [{ kind: 'reply', text: 'Підкажіть, будь ласка, для якої ніші плануєте ролики?' }],
  });
  const SILENT = turn({ turnIndex: 1, message: '(нагадування: клієнт мовчить)', followUp: 'silent', status: 'silent', silentReason: 'no_reminder', messages: [] });
  const md = renderTranscript(
    [{ scenario: 'demo_agency_reminder', name: 'reminder', tenantId: 't', flaky: false, expectedFailure: null, timestamp: '', turns: [SENT, SILENT] }],
    { label: 'demo-agency', startedAt: '2026-12-13T10:00:00.000Z' },
  );

  it('shows a reminder turn as the reminder, not as the contact writing, with how it ended', () => {
    const first = md.slice(md.indexOf('### Turn 1'), md.indexOf('### Turn 2'));
    expect(first).toContain('### Turn 1 (4 h later)');
    expect(first).toContain("**Reminder** (the contact didn't answer; the reminder ended: sent)");
    expect(first).not.toContain('**Contact**');
    expect(first).toContain('**Agent**\n> Підкажіть, будь ласка, для якої ніші плануєте ролики?');
    const second = md.slice(md.indexOf('### Turn 2'));
    expect(second).toContain('the reminder ended: silent');
    expect(second).toContain('silent: no_reminder');
  });
});
