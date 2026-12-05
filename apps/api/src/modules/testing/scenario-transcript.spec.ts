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

describe('flags', () => {
  it('a run is flagged when any turn has a fact that differs', () => {
    expect(isFlagged(RUNS[0])).toBe(false);
    expect(isFlagged(RUNS[1])).toBe(true);
    expect(flagLine({ field: 'engagement', pass: false, expected: 'screen:team', actual: 'screen:client' })).toBe(
      '⚑ engagement: expected screen:team, got screen:client',
    );
  });
});
