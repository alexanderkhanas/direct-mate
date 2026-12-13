import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConversationTrace, ConversationTraceError, TraceSource } from './entities/conversation-trace.entity';
import type { AgentHistoryEntry, AgentTurnResult } from '../agent/agent.types';

/** One v2 agent turn, as the turn runner records it. */
export interface PersistAgentTurnInput {
  traceId: string;
  source: TraceSource;
  /** live | demo | dry_run. */
  mode: string;
  tenantId: string;
  conversationId: string;
  customerId: string;
  startedAt: Date;
  inboundMessageText: string | null;
  inboundMediaRef: Record<string, unknown> | null;
  decision: 'reply' | 'handoff' | 'create_draft_order' | 'error' | 'silent' | 'draft';
  handoffReason: string | null;
  /** Why a `silent` turn sent nothing. */
  silentReason?: string | null;
  /**
   * The agency agent's engagement decision (`EngagementService`): its rule goes to `engagement_rule`, and the rule,
   * the screen's verdict, model and time to `guard_results.engagement`, also on a silent turn with no agent call.
   */
  engagement?: {
    rule: string;
    verdict?: string;
    screen?: { model: string; ms: number; error?: string };
    /** Why the agency settings don't parse (`config_invalid`). */
    detail?: string;
    /** The contact's background the screen and the agent were given (stage 5a): its id, kind, stage, source, read time. */
    background?: { id: string; kind: string; stage: string | null; source: string; readAt: string };
    /** The read on first contact this turn did (stage 5a). */
    firstContact?: { status: string; ms: number; error?: string };
  } | null;
  /**
   * The agency agent's question to its team this turn (`number` null in a dry run, which records none), the team's
   * answers it passed on (stage 3c), and what it told the team about a current client (`recorded` false in a dry run,
   * stage 3e): to `guard_results.teamQuestions`. The scrub clears guard results.
   */
  teamQuestions?: {
    asked?: { number: number | null; about: string; question: string };
    relayed?: number[];
    told?: { note: string; recorded: boolean };
  } | null;
  /** Hybrid mode (stage 6): the reply was held as this draft (decision `draft`); to `guard_results.draft`. */
  draft?: { id: string; round: number } | null;
  /**
   * Hybrid mode: an approved draft was committed by this trace, which has no agent steps of its own: who approved it,
   * and the trace of the turn that drafted it. To `guard_results.approval`.
   */
  approval?: { draftId: string; by: string | null; round: number; draftTraceId: string | null } | null;
  /**
   * A reminder turn (stage 7): the contact hadn't answered the agent's message from `quietSince`. To
   * `guard_results.followUp`, on any decision.
   */
  followUp?: { id: string; quietSince: string } | null;
  history: AgentHistoryEntry[];
  messages: Array<{ kind: string; text: string; imageUrls?: string[] }>;
  agentResult: AgentTurnResult | null;
  error: string | null;
}

@Injectable()
export class ConversationTracesService {
  private readonly logger = new Logger(ConversationTracesService.name);

  constructor(
    @InjectRepository(ConversationTrace)
    private readonly repo: Repository<ConversationTrace>,
  ) {}

  /** Trace rows for one conversation, newest first. Used by the admin UI. */
  async listForConversation(
    tenantId: string,
    conversationId: string,
  ): Promise<ConversationTrace[]> {
    return this.repo.find({
      where: { tenantId, conversationId },
      order: { startedAt: 'DESC' },
    });
  }

  /** Recent error traces for an admin, optionally scoped to a tenant. */
  async listErrors(opts: {
    tenantId?: string;
    sinceMs?: number;
    limit?: number;
  }): Promise<ConversationTrace[]> {
    const qb = this.repo
      .createQueryBuilder('t')
      .where('t.decision = :decision', { decision: 'error' });
    if (opts.tenantId) {
      qb.andWhere('t.tenant_id = :tenantId', { tenantId: opts.tenantId });
    }
    if (opts.sinceMs && opts.sinceMs > 0) {
      qb.andWhere('t.started_at >= :since', {
        since: new Date(Date.now() - opts.sinceMs),
      });
    }
    return qb.orderBy('t.started_at', 'DESC').limit(opts.limit ?? 100).getMany();
  }

  /**
   * Agent turns fill agent_steps, guard_results, model and usage.
   * `traceSteps` gets a readable line per tool call and `outboundReply` the
   * sent text. Best-effort: a trace failure is logged, never thrown, so it
   * can't fail the turn.
   */
  async persistAgentTurn(input: PersistAgentTurnInput): Promise<void> {
    try {
      const agent = input.agentResult;
      const steps = (agent?.steps ?? []).flatMap((s) =>
        s.toolCalls.map((c) => `[${s.attempt}] ${c.toolName} ${JSON.stringify(c.input)}`),
      );
      const engagement = input.engagement
        ? {
            rule: input.engagement.rule,
            ...(input.engagement.verdict && { verdict: input.engagement.verdict }),
            ...(input.engagement.screen && input.engagement.screen),
            ...(input.engagement.detail && { detail: input.engagement.detail }),
            ...(input.engagement.background && { background: input.engagement.background }),
            ...(input.engagement.firstContact && { firstContact: input.engagement.firstContact }),
          }
        : null;
      await this.repo.insert({
        traceId: input.traceId,
        source: input.source,
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        customerId: input.customerId,
        inboundMessageText: input.inboundMessageText,
        inboundMediaRef: input.inboundMediaRef as any,
        startedAt: input.startedAt,
        completedAt: new Date(),
        durationMs: Date.now() - input.startedAt.getTime(),
        decision: input.decision,
        handoffReason: input.handoffReason,
        silentReason: input.silentReason ?? null,
        engagementRule: engagement?.rule ?? null,
        traceSteps: [`mode: ${input.mode}`, ...steps],
        recentMessages: input.history.map((h) => ({
          role: h.role,
          text: h.text,
          ...(h.role === 'customer' && h.images && { images: h.images }),
        })) as any,
        outboundReply: input.messages.map((m) => m.text).join('\n\n---\n\n') || null,
        error: input.error ? ({ name: 'AgentTurnError', message: input.error } as ConversationTraceError) : null,
        agentSteps: (agent?.steps ?? null) as any,
        guardResults: agent
          ? ({
              attempts: agent.attempts,
              effects: agent.effects,
              ...(agent.silence && { silence: agent.silence }),
              ...(engagement && { engagement }),
              ...(input.teamQuestions && { teamQuestions: input.teamQuestions }),
              ...(input.draft && { draft: input.draft }),
              ...(input.followUp && { followUp: input.followUp }),
            } as any)
          : engagement || input.approval || input.followUp
            ? ({
                ...(engagement && { engagement }),
                ...(input.approval && { approval: input.approval }),
                ...(input.approval && input.teamQuestions && { teamQuestions: input.teamQuestions }),
                ...(input.followUp && { followUp: input.followUp }),
              } as any)
            : null,
        model: agent?.model ?? null,
        usage: agent
          ? ({ ...agent.usage, durationMs: agent.durationMs, ...(agent.images && { images: agent.images }) } as any)
          : null,
      });
    } catch (err) {
      this.logger.error(
        `Failed to persist agent turn trace (traceId=${input.traceId}, conversationId=${input.conversationId})`,
        (err as Error).stack,
      );
    }
  }
}
