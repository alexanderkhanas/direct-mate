import { ConversationTracesService, type PersistAgentTurnInput } from './conversation-traces.service';
import type { AgentTurnResult } from '../agent/agent.types';

const BASE: PersistAgentTurnInput = {
  traceId: 'tr1',
  source: 'instagram',
  mode: 'live',
  tenantId: 't1',
  conversationId: 'c1',
  customerId: 'u1',
  startedAt: new Date(),
  inboundMessageText: 'Оль, завтра зйомка?',
  inboundMediaRef: null,
  decision: 'reply',
  handoffReason: null,
  history: [{ role: 'customer', text: 'Оль, завтра зйомка?' }],
  messages: [],
  agentResult: null,
  error: null,
};

const AGENT: AgentTurnResult = {
  reply: 'Так.',
  effects: [],
  handoff: null,
  attempts: [{ text: 'Так.', grounding: [], style: [] }],
  steps: [],
  model: 'mock',
  usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
  durationMs: 1,
};

function setup() {
  const repo = { insert: jest.fn(async (_row: Record<string, unknown>) => undefined) };
  return { service: new ConversationTracesService(repo as never), repo };
}

describe('ConversationTracesService.persistAgentTurn and engagement', () => {
  it('records a silence the rules decided with no agent call: the rule, and the screen in the guard results', async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({
      ...BASE,
      decision: 'silent',
      silentReason: 'team',
      engagement: { rule: 'screen', verdict: 'team', screen: { model: 'mini', ms: 512 } },
    });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'silent',
        silentReason: 'team',
        engagementRule: 'screen',
        guardResults: { engagement: { rule: 'screen', verdict: 'team', model: 'mini', ms: 512 } },
        model: null,
        usage: null,
      }),
    );
  });

  it('records the background the screen and the agent were given, and the read on first contact (stage 5a)', async () => {
    const { service, repo } = setup();
    const background = { id: 'bg-1', kind: 'client', stage: 'offer_made', source: 'first_contact', readAt: '2026-12-06T10:00:00.000Z' };
    await service.persistAgentTurn({
      ...BASE,
      agentResult: AGENT,
      engagement: { rule: 'screen', verdict: 'client', screen: { model: 'mini', ms: 300 }, background, firstContact: { status: 'read', ms: 2100 } },
    });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        guardResults: expect.objectContaining({
          engagement: { rule: 'screen', verdict: 'client', model: 'mini', ms: 300, background, firstContact: { status: 'read', ms: 2100 } },
        }),
      }),
    );
  });

  it('keeps why the agency settings do not parse, as the agent\'s own silence did before', async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({
      ...BASE,
      decision: 'silent',
      silentReason: 'config_invalid',
      engagement: { rule: 'config_invalid', detail: 'services: Too small' },
    });
    expect(repo.insert.mock.calls[0][0]).toMatchObject({
      engagementRule: 'config_invalid',
      guardResults: { engagement: { rule: 'config_invalid', detail: 'services: Too small' } },
    });
  });

  it('adds the rule next to the guard results of an answered turn', async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({ ...BASE, agentResult: AGENT, engagement: { rule: 'replied_before' } });
    expect(repo.insert.mock.calls[0][0]).toMatchObject({
      engagementRule: 'replied_before',
      guardResults: { attempts: AGENT.attempts, effects: [], engagement: { rule: 'replied_before' } },
    });
  });

  it("writes a shop's turn as before: no rule, guard results without engagement", async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({ ...BASE, agentResult: AGENT });
    const row = repo.insert.mock.calls[0][0];
    expect(row.engagementRule).toBeNull();
    expect(row.guardResults).toEqual({ attempts: AGENT.attempts, effects: [] });

    await service.persistAgentTurn({ ...BASE, decision: 'error', error: 'boom' });
    expect(repo.insert.mock.calls[1][0].guardResults).toBeNull();
  });
});

describe('ConversationTracesService.persistAgentTurn and hybrid mode (stage 6)', () => {
  it("keeps a held reply's trace as a draft, with the agent's steps and usage and the reply as drafted", async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({
      ...BASE,
      decision: 'draft',
      agentResult: AGENT,
      messages: [{ kind: 'reply', text: 'Так.' }],
      draft: { id: 'd1', round: 1 },
    });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'draft',
        outboundReply: 'Так.',
        model: 'mock',
        guardResults: expect.objectContaining({ draft: { id: 'd1', round: 1 }, effects: [] }),
      }),
    );
  });

  it("records the send of an approved draft without the agent's usage: who approved it, and the draft's own trace", async () => {
    const { service, repo } = setup();
    await service.persistAgentTurn({
      ...BASE,
      messages: [{ kind: 'reply', text: 'Так.' }],
      approval: { draftId: 'd1', by: 'Оля', round: 1, draftTraceId: 'tr0' },
      teamQuestions: { told: { note: 'Клієнт погодив монтаж.', recorded: true } },
    });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'reply',
        outboundReply: 'Так.',
        model: null,
        usage: null,
        guardResults: {
          approval: { draftId: 'd1', by: 'Оля', round: 1, draftTraceId: 'tr0' },
          teamQuestions: { told: { note: 'Клієнт погодив монтаж.', recorded: true } },
        },
      }),
    );
  });
});
