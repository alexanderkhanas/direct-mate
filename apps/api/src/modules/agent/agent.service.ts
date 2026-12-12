import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APICallError, isStepCount, RetryError, ToolLoopAgent, type ModelMessage } from 'ai';
import { CustomerMediaService, LoadedImage } from '../customer-media/customer-media.service';
import { ReplyModeration } from './guards/reply-moderation.service';
import { AgentModelFactory } from './model.factory';
import type { TurnPlan } from './profiles/agent-profile';
import { AgentProfileRegistry } from './profiles/profile-registry';
import { AgentStoreSettingsService } from './store-settings.service';
import { HANDOFF_TOOL } from './tools';
import { collectEffects } from './turn-facts';
import type {
  AgentHandoff,
  AgentHistoryEntry,
  AgentSilence,
  AgentStepRecord,
  AgentTurnInput,
  AgentTurnResult,
  AgentUsage,
  AttemptReport,
  StagedEffect,
} from './agent.types';

// Where they always were for callers (the turn runner); they live apart so a profile can use them.
export { trailingCustomerText, trailingCustomerWords } from './customer-text';

const DEFAULT_MAX_STEPS = 6;
const DEFAULT_TIMEOUT_MS = 45_000;

/**
 * Ends the loop once a handoff has its reply. Models call tools first and write after, so stopping on the handoff
 * call itself sent the customer only the handoff line, losing the size or products already found. A reply written
 * with the call ends it there; otherwise the model gets one more step, where the handoff's result asks for it.
 */
export function repliedAfterHandoff({
  steps,
}: {
  steps: ReadonlyArray<{ text: string; toolCalls: ReadonlyArray<{ toolName: string }> }>;
}): boolean {
  const at = steps.findIndex((s) => s.toolCalls.some((c) => c.toolName === HANDOFF_TOOL));
  return at >= 0 && (steps.length > at + 1 || steps[at].text.trim().length > 0);
}
const PHOTO_UNAVAILABLE = "(a photo from this message couldn't be opened; ask them to send it again if you need it)";
/** How the history marks a manager's message unless the profile words it its own way (`TurnPlan.managerMarker`). */
const SHOP_MANAGER_MARKER = 'The next message was written by a human manager of the shop.';

interface Outcome {
  reply: string | null;
  effects: StagedEffect[];
  handoff: AgentHandoff | null;
  /** Only on a turn that sends nothing on purpose. */
  silence?: AgentSilence;
  /** Only on a turn that waits for the agency's team: nothing is sent, the effects stay. */
  waiting?: AgentSilence;
}

/**
 * One customer turn: the model reads the conversation, calls tools, and
 * writes a reply that has to pass the grounding and style guards.
 *
 * The store's agent profile (`profiles/`, `store_configs.agent_profile`)
 * supplies the prompt, the tools, the turn context, the guards and the
 * correction text; this service runs the turn the same way for every profile.
 * A store whose profile this build can't run hands off (`agent_error`): it is
 * never answered by another profile.
 *
 * - Both guards pass → the reply and its staged effects go back to the caller.
 * - A guard fails → one retry, with the exact problems fed back.
 * - Still ungrounded → handoff with no text: an invented price or size is
 *   never sent. Still only a style slip → sent, and flagged in `attempts`.
 * - The model hands off, writes nothing, hits the step cap, errors or times
 *   out → handoff. This method doesn't throw; the caller announces handoffs.
 *
 * Customer photos in the history go to the model as images. If the provider
 * refuses one, the attempt re-runs without them and the model is told the
 * photo couldn't be opened, so it asks for it again instead of handing off.
 *
 * It never sends, writes conversation state or touches Instagram — that is the
 * turn runner's job (Phase 3). Its only writes are the profile's state tools
 * (the shop's order draft, through `update_order_draft`).
 */
@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly models: AgentModelFactory,
    private readonly storeSettings: AgentStoreSettingsService,
    private readonly media: CustomerMediaService,
    private readonly moderation: ReplyModeration,
    private readonly profiles: AgentProfileRegistry,
  ) {}

  async runTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
    const started = Date.now();
    const steps: AgentStepRecord[] = [];
    const attempts: AttemptReport[] = [];
    const usage: AgentUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    let modelId = 'unresolved';
    let images: AgentTurnResult['images'];
    const result = (outcome: Outcome, error?: string): AgentTurnResult => ({
      ...outcome,
      attempts,
      steps,
      model: modelId,
      usage,
      ...(images && { images }),
      durationMs: Date.now() - started,
      ...(error && { error }),
    });

    try {
      const settings = await this.storeSettings.load(input.tenantId);
      const profile = this.profiles.get(settings.profile);
      // Never a fallback: another kind of store answered by the shop agent is worse than a handoff.
      if (!profile) throw new Error(`Agent profile "${settings.profile}" has no implementation in this build`);
      const resolved = this.models.resolve({ turn: input.modelOverride, store: settings.modelOverride });
      modelId = resolved.modelId;

      const scope = {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        customerId: input.customerId,
      };
      const [prepared, photos] = await Promise.all([
        profile.prepare(input, settings, scope),
        this.loadPhotos(input.history),
      ]);
      // The profile ended the turn before any model call (an agency store with an invalid config).
      if ('silentBeforeModel' in prepared) {
        return result({ reply: null, effects: [], handoff: null, silence: prepared.silentBeforeModel });
      }
      const plan = prepared;

      const agent = new ToolLoopAgent({
        model: resolved.model,
        instructions: plan.instructions,
        tools: plan.tools,
        stopWhen: [isStepCount(this.maxSteps()), repliedAfterHandoff, ...(plan.stopWhen ?? [])],
        allowSystemInMessages: true,
        providerOptions: resolved.providerOptions,
        ...(resolved.temperature != null && { temperature: resolved.temperature }),
      });

      const withPhotos = (loaded: Map<string, LoadedImage | null>): ModelMessage[] => [
        ...toModelMessages(input.history, loaded, plan.managerMarker),
        { role: 'system', content: plan.turnContext },
      ];
      let messages = withPhotos(photos);
      const loadedCount = [...photos.values()].filter(Boolean).length;
      images = photos.size > 0 ? { inContext: loadedCount, unavailable: photos.size - loadedCount, rejected: false } : undefined;

      const check = async (text: string): Promise<AttemptReport> => {
        const { grounding, style } = await plan.check(text, steps);
        // Only a reply that could be sent is worth a moderation call.
        if (text && grounding.length === 0) {
          const flagged = await this.moderation.flaggedCategories(text);
          if (flagged.length > 0) grounding.push({ kind: 'unsafe', value: flagged.join(', ') });
        }
        return { text, grounding, style };
      };
      const timeout = { totalMs: this.timeoutMs() };
      const generate = async (after: ModelMessage[] = []) => {
        try {
          return await agent.generate({ messages: [...messages, ...after], timeout });
        } catch (err) {
          if (!images || images.inContext === 0 || images.rejected || !isRequestRejection(err)) throw err;
          this.logger.warn(
            `Provider refused the request with ${images.inContext} customer photo(s) in conversation ` +
              `${input.conversationId}; running the turn without them: ${err instanceof Error ? err.message : err}`,
          );
          images = { inContext: 0, unavailable: photos.size, rejected: true };
          messages = withPhotos(new Map([...photos.keys()].map((url) => [url, null])));
          return agent.generate({ messages: [...messages, ...after], timeout });
        }
      };

      const first = await generate();
      this.record(first, 1, steps, usage);
      const firstOutcome = await this.evaluate(first, steps, check, attempts, false, plan);
      if (firstOutcome) return result(firstOutcome);

      const second = await generate([
        ...first.responseMessages,
        { role: 'system', content: plan.correction(attempts[0]) },
      ]);
      this.record(second, 2, steps, usage);
      return result((await this.evaluate(second, steps, check, attempts, true, plan))!);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Agent turn failed for conversation ${input.conversationId}: ${message}`);
      return result({ reply: null, effects: [], handoff: { reason: 'agent_error', summaryForManager: null } }, message);
    }
  }

  /** The turn's outcome, or null when the attempt failed a guard and may be retried. */
  private async evaluate(
    attempt: { text: string; finishReason: string },
    steps: AgentStepRecord[],
    check: (text: string) => Promise<AttemptReport>,
    attempts: AttemptReport[],
    final: boolean,
    plan: Pick<TurnPlan, 'silence' | 'waiting'>,
  ): Promise<Outcome | null> {
    const text = attempt.text.trim();
    // The model chose to send nothing (the agency's stay_silent): no reply, no effects. A handoff beats it.
    const silent = plan.silence?.(steps) ?? null;
    if (silent && !collectEffects(steps).handoff) {
      attempts.push({ text, grounding: [], style: [] });
      return { reply: null, effects: [], handoff: null, silence: silent };
    }
    // The turn asked the agency's team (stage 3f): nothing goes out until it answers, whatever the model wrote, and
    // the question (with a brief or a message to the team from the same turn) is kept for the runner to commit. The
    // text isn't checked: it is never sent, and the trace keeps it. A handoff beats it.
    const waiting = plan.waiting?.(steps) ?? null;
    if (waiting) {
      const { effects, handoff } = collectEffects(steps);
      if (!handoff) {
        attempts.push({ text, grounding: [], style: [] });
        return { reply: null, effects, handoff: null, waiting };
      }
    }
    const report = await check(text);
    attempts.push(report);
    const { effects, handoff } = collectEffects(steps);

    if (handoff) {
      // Whatever the model wrote before handing off goes out only if grounded.
      return { reply: text && report.grounding.length === 0 ? text : null, effects, handoff };
    }
    if (!text) {
      const reason = attempt.finishReason === 'tool-calls' ? 'step_limit' : 'empty_reply';
      return { reply: null, effects: [], handoff: { reason, summaryForManager: null } };
    }
    if (report.grounding.length === 0 && report.style.length === 0) {
      return { reply: text, effects, handoff: null };
    }
    if (!final) return null;
    if (report.grounding.length > 0) {
      return { reply: null, effects: [], handoff: { reason: 'ungrounded_reply', summaryForManager: null } };
    }
    return { reply: text, effects, handoff: null };
  }

  private record(
    result: {
      steps: ReadonlyArray<{
        text: string;
        finishReason: string;
        toolCalls: ReadonlyArray<{ toolName: string; input: unknown }>;
        toolResults: ReadonlyArray<{ toolName: string; output: unknown }>;
        performance?: { responseTimeMs: number; toolExecutionMs: Readonly<Record<string, number>> };
        usage?: {
          inputTokens: number | undefined;
          outputTokens: number | undefined;
          inputTokenDetails?: { cacheReadTokens?: number | undefined };
          outputTokenDetails?: { reasoningTokens?: number | undefined };
        };
      }>;
      totalUsage: {
        inputTokens: number | undefined;
        outputTokens: number | undefined;
        inputTokenDetails?: { cacheReadTokens?: number | undefined };
      };
    },
    attempt: number,
    steps: AgentStepRecord[],
    usage: AgentUsage,
  ): void {
    for (const step of result.steps) {
      steps.push({
        attempt,
        text: step.text,
        finishReason: step.finishReason,
        toolCalls: step.toolCalls.map((c) => ({ toolName: c.toolName, input: c.input })),
        toolResults: step.toolResults.map((r) => ({ toolName: r.toolName, output: r.output })),
        ...(step.performance && {
          modelMs: Math.round(step.performance.responseTimeMs),
          toolMs: Math.round(Object.values(step.performance.toolExecutionMs ?? {}).reduce((a, b) => a + b, 0)),
        }),
        ...(step.usage && {
          inputTokens: step.usage.inputTokens ?? 0,
          cachedInputTokens: step.usage.inputTokenDetails?.cacheReadTokens ?? 0,
          outputTokens: step.usage.outputTokens ?? 0,
          reasoningTokens: step.usage.outputTokenDetails?.reasoningTokens ?? 0,
        }),
      });
    }
    usage.inputTokens += result.totalUsage.inputTokens ?? 0;
    usage.outputTokens += result.totalUsage.outputTokens ?? 0;
    usage.cachedInputTokens += result.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0;
  }

  /** Our copies of the customer photos in the history; null where one is gone. */
  private async loadPhotos(history: AgentHistoryEntry[]): Promise<Map<string, LoadedImage | null>> {
    const urls = [...new Set(history.flatMap((e) => (e.role === 'customer' ? e.images ?? [] : [])))];
    const loaded = await Promise.all(urls.map((url) => this.media.load(url)));
    return new Map(urls.map((url, i) => [url, loaded[i]]));
  }

  private maxSteps(): number {
    return this.config.get<number>('agent.maxSteps') || DEFAULT_MAX_STEPS;
  }

  private timeoutMs(): number {
    return this.config.get<number>('agent.timeoutMs') || DEFAULT_TIMEOUT_MS;
  }
}

/**
 * `photos`: the loaded bytes of each customer photo URL in the history; null or missing sends a note instead.
 * `managerMarker`: the system line before a manager's message (the profile's wording, else the shop's).
 */
export function toModelMessages(
  history: AgentHistoryEntry[],
  photos: Map<string, LoadedImage | null> = new Map(),
  managerMarker: string = SHOP_MANAGER_MARKER,
): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (const entry of history) {
    const text = entry.text.trim();
    if (!text) continue;
    switch (entry.role) {
      case 'customer': {
        if (!entry.images?.length) {
          messages.push({ role: 'user', content: text });
          break;
        }
        const files = entry.images.map((url) => photos.get(url)).filter((p): p is LoadedImage => !!p);
        const missing = files.length < entry.images.length ? ` ${PHOTO_UNAVAILABLE}` : '';
        messages.push({
          role: 'user',
          content: [
            { type: 'text', text: text + missing },
            ...files.map((f) => ({ type: 'file' as const, data: f.data, mediaType: f.mediaType })),
          ],
        });
        break;
      }
      case 'bot':
        messages.push({ role: 'assistant', content: text });
        break;
      case 'manager':
        // Same side of the conversation as the bot, but the model should know
        // a person said it (a promise a manager made still stands).
        messages.push({ role: 'system', content: managerMarker });
        messages.push({ role: 'assistant', content: text });
        break;
      case 'note':
        messages.push({ role: 'system', content: text });
        break;
    }
  }
  return messages;
}

/**
 * The provider refused the request itself — an image it can't read, too
 * large, unsupported. Not auth, rate limits or outages: those fail the turn.
 */
function isRequestRejection(err: unknown): boolean {
  const cause = RetryError.isInstance(err) ? err.lastError : err;
  return APICallError.isInstance(cause) && [400, 413, 415, 422].includes(cause.statusCode ?? 0);
}
