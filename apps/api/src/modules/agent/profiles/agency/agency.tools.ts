import { tool } from 'ai';
import { z } from 'zod';
import type { AgentSilence, StagedEffect } from '../../agent.types';
import { HANDOFF_TOOL, inOrder, serialQueue } from '../../tools';
import type { ToolScope } from '../../tools/tool-deps';
import type { BriefPatch, LeadBriefService } from '../../../leads/lead-brief.service';
import {
  briefForModel,
  changesBetween,
  labelFor,
  missingFor,
  nickInWords,
  phoneInWords,
  requiredOpen,
  RESERVED_ANSWER_KEYS,
} from './agency-brief';
import { findService, type AgencyConfig } from './agency-config';

export const STAY_SILENT_TOOL = 'stay_silent';

/** Why the agent sends nothing, as it says it (`silent_reason` in the trace). */
export const SILENCE_REASONS = ['team', 'client_in_work', 'personal', 'no_words', 'spam'] as const;

/** The only reasons the agency agent may hand off for. */
export const AGENCY_HANDOFF_REASONS = ['customer_asked_for_human', 'lost_context', 'needs_person'] as const;

export const AGENCY_AFTER_HANDOFF_NOTE =
  'Handoff recorded. Now write your reply to the contact: answer what you can and say what the team will pick up. ' +
  "Don't write that the team will reply: that line is added automatically.";

export interface AgencyToolDeps {
  briefs: Pick<LeadBriefService, 'current' | 'update'>;
}

export interface AgencyToolContext {
  scope: ToolScope;
  config: AgencyConfig;
  /** Everything the contact typed or dictated in this conversation's history: a nick or phone must be in it. */
  contactWords: string;
}

/**
 * The agency agent's tools for one turn, closed over this store and conversation. The three that read or write the
 * brief run one at a time in call order, like the shop's order tools.
 */
export function buildAgencyTools(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  const serial = serialQueue();
  return {
    update_brief: inOrder(updateBriefTool(deps, ctx), serial),
    send_service_details: inOrder(sendServiceDetailsTool(deps, ctx), serial),
    submit_lead: inOrder(submitLeadTool(deps, ctx), serial),
    [STAY_SILENT_TOOL]: staySilentTool(),
    [HANDOFF_TOOL]: agencyHandoffTool(),
  };
}

/**
 * One optional field per answer key, so the model sees the store's keys. Not `z.record`: its key schema becomes JSON
 * Schema `propertyNames`, which OpenAI drops with a warning on every call. Loose, so an unknown key still reaches
 * `execute` and gets a clear error instead of vanishing.
 */
function answersSchema(config: AgencyConfig, answerKeys: readonly string[]) {
  const shape = Object.fromEntries(
    answerKeys.map((key) => {
      const question = config.qualification.find((q) => q.key === key);
      return [key, z.string().max(300).optional().describe(question ? `${question.label}: ${question.ask}` : labelFor(key, config))];
    }),
  );
  return z.object(shape).loose();
}

export function updateBriefTool(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  const { config } = ctx;
  const answerKeys = [...config.qualification.map((q) => q.key), ...RESERVED_ANSWER_KEYS];
  return tool({
    description:
      'Save what the contact told you into their brief, the record the team receives: who they are (kind), the ' +
      'services it is about (keys from the services sheet), their answers (keys from «What to find out»; city, ' +
      'portfolio or details for anything else), their Telegram nick, phone or name exactly as they wrote them, when ' +
      'a call suits them, and a short summary for the team. Pass only what they actually said, as soon as they say ' +
      'it. Returns the brief and what is still missing.',
    inputSchema: z.object({
      kind: z.enum(['client', 'job_seeker', 'vendor']).optional(),
      services: z.array(z.string()).max(6).optional().describe('Service keys from the services sheet.'),
      answers: answersSchema(config, answerKeys)
        .optional()
        .describe('Keys from «What to find out», or city, portfolio, details. Their words, briefly.'),
      contact: z
        .object({
          telegram: z.string().max(64).optional().describe('Their Telegram nick exactly as they wrote it.'),
          phone: z.string().max(32).optional().describe('Their phone number exactly as they wrote it.'),
          name: z.string().max(80).optional(),
          instagramOk: z
            .boolean()
            .optional()
            .describe('true when they asked to be contacted here in Instagram instead of Telegram or phone.'),
        })
        .optional(),
      preferredCallTime: z.string().max(120).optional().describe('When a call suits them, in their words.'),
      referral: z
        .boolean()
        .optional()
        .describe('true for another agency, or someone recommending the agency to a client.'),
      summary: z
        .string()
        .max(500)
        .optional()
        .describe('One or two sentences in Ukrainian for the team: who they are and what they want.'),
    }),
    execute: async ({ kind, services, answers, contact, preferredCallTime, referral, summary }) => {
      const errors: string[] = [];
      const serviceKeys: string[] = [];
      for (const ref of services ?? []) {
        const found = findService(config, ref);
        if (found) serviceKeys.push(found.key);
        else errors.push(`No service «${ref}»; use the keys: ${config.services.map((s) => s.key).join(', ')}.`);
      }
      const unknown = Object.keys(answers ?? {}).filter((k) => !answerKeys.includes(k));
      if (unknown.length > 0) errors.push(`No question ${unknown.join(', ')}; use the keys: ${answerKeys.join(', ')}.`);

      const patch: BriefPatch = {};
      if (contact?.telegram?.trim()) {
        const nick = nickInWords(contact.telegram, ctx.contactWords);
        if (nick) patch.contact = { ...patch.contact, telegram: nick };
        else errors.push(`«${contact.telegram}» isn't a Telegram nick they wrote. Ask them for it; save it exactly as they type it.`);
      }
      if (contact?.phone?.trim()) {
        const phone = phoneInWords(contact.phone, ctx.contactWords);
        if (phone) patch.contact = { ...patch.contact, phone };
        else errors.push(`«${contact.phone}» isn't a phone number they wrote. Ask them for it; save it exactly as they type it.`);
      }
      if (errors.length > 0) return { ok: false, error: errors.join(' ') };

      if (contact?.name?.trim()) patch.contact = { ...patch.contact, name: contact.name };
      if (contact?.instagramOk !== undefined) patch.contact = { ...patch.contact, instagramOk: contact.instagramOk };
      if (kind) patch.kind = kind;
      if (serviceKeys.length > 0) patch.services = serviceKeys;
      const given = Object.fromEntries(
        Object.entries(answers ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1].trim()),
      );
      if (Object.keys(given).length > 0) patch.answers = given;
      if (preferredCallTime?.trim()) patch.preferredCallTime = preferredCallTime;
      if (referral !== undefined) patch.referral = referral;
      if (summary?.trim()) patch.summary = summary;
      if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to save.' };

      const before = await deps.briefs.current(ctx.scope);
      const brief = await deps.briefs.update(ctx.scope, patch);
      // A brief already with the team: what this adds goes to the team as an addition to the request.
      const changes = before?.status === 'submitted' && before.id === brief.id ? changesBetween(before, brief) : null;
      if (!changes) return { ok: true, brief: briefForModel(brief, config) };
      const staged: StagedEffect = { type: 'lead_update', briefId: brief.id, changes };
      return {
        ok: true,
        brief: briefForModel(brief, config),
        staged,
        note: 'The brief is already with the team: this reaches them as an addition to the request when your reply is sent.',
      };
    },
  });
}

export function sendServiceDetailsTool(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  return tool({
    description:
      "Send the agency's own «що входить» list for one service, word for word, as a separate message after your " +
      'reply. Use it when they ask what a service includes. Once per service in a conversation.',
    inputSchema: z.object({ service: z.string().describe('The service key from the services sheet.') }),
    execute: async ({ service }) => {
      const found = findService(ctx.config, service);
      if (!found) {
        return { ok: false, error: `No service «${service}»; use the keys: ${ctx.config.services.map((s) => s.key).join(', ')}.` };
      }
      if (!found.includesText) {
        return {
          ok: false,
          error: 'This service has no «що входить» list. Say what the services sheet says about it, or offer the call.',
        };
      }
      const brief = await deps.briefs.current(ctx.scope);
      if (brief?.detailsSent.includes(found.key)) {
        return { ok: false, error: 'This list was already sent in this conversation: point back to it instead.' };
      }
      const staged: StagedEffect = { type: 'send_text', purpose: 'service_details', key: found.key, text: found.includesText };
      return {
        ok: true,
        staged,
        note: "The list goes out word for word as its own message after your reply. Don't repeat it in your reply.",
      };
    },
  });
}

export function submitLeadTool(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  return tool({
    description:
      'Hand the brief to the team, who then contact them. Only once the brief has their Telegram nick or phone, or ' +
      'they asked to be contacted here in Instagram; for a vendor, the brief itself is enough. Call it once: after ' +
      'that the brief is with the team.',
    inputSchema: z.object({}),
    execute: async () => {
      const brief = await deps.briefs.current(ctx.scope);
      if (!brief) return { ok: false, error: 'There is no brief yet: save what they told you with update_brief first.' };
      if (brief.status === 'submitted') {
        return { ok: false, error: 'This brief already went to the team. Tell them the team has their request.' };
      }
      const { beforeSubmit } = missingFor(brief, ctx.config);
      if (beforeSubmit.includes('contact')) {
        return {
          ok: false,
          error: 'The brief has no contact. Ask for their Telegram nick or phone, save it with update_brief, then submit.',
        };
      }
      const staged: StagedEffect = { type: 'submit_lead', briefId: brief.id };
      const open = requiredOpen(brief, ctx.config);
      const n = ctx.config.style.questionsPerMessage;
      return {
        ok: true,
        staged,
        note:
          'The brief goes to the team when your reply is sent. Say the team will write to them to agree the call time.' +
          (open.length > 0
            ? ` Then, in the same reply, ask the required questions still open (${open.join(', ')}), at most ${n} ` +
              'at a time: answers you save with update_brief reach the team as additions.'
            : ''),
        notFoundOut: missingFor(brief, ctx.config).stillToAsk,
      };
    },
  });
}

export function staySilentTool() {
  return tool({
    description:
      "Send nothing: the message isn't for you. The agency's team, actors or partners talking about work (team); a " +
      'current client agreeing on work in progress or approving content (client_in_work); friends, memes or small ' +
      'talk (personal); a reaction, sticker, emoji or mention with nothing to answer (no_words); spam, scams or ' +
      "another business's bot (spam). It ends the turn: write nothing with it.",
    inputSchema: z.object({ reason: z.enum(SILENCE_REASONS) }),
    execute: async ({ reason }) => ({ ok: true, silent: { reason } }),
  });
}

export function agencyHandoffTool() {
  return tool({
    description:
      'Pass the conversation to a person from the agency. Only when: they ask for a person, or say yes after you ' +
      'offered that the team answers (customer_asked_for_human); you can\'t follow the conversation even after ' +
      'asking once what they mean (lost_context); they need what only a person can decide: a complaint, a dispute ' +
      'about work or payment, a contract, moving or cancelling a call (needs_person). Never for anything else: not ' +
      'for a request for a lower price, and not for a question you have no answer to. After this call you write ' +
      'your reply.',
    inputSchema: z.object({
      reason: z.enum(AGENCY_HANDOFF_REASONS),
      summaryForManager: z
        .string()
        .min(1)
        .max(500)
        .describe('One or two sentences in Ukrainian for the team: who they are and what they need.'),
    }),
    execute: async ({ reason, summaryForManager }) => ({
      ok: true,
      handoff: { reason, summaryForManager },
      note: AGENCY_AFTER_HANDOFF_NOTE,
    }),
  });
}

/** The turn's silence, when the model called stay_silent in it. */
export function silenceFrom(steps: Array<{ toolResults: Array<{ toolName: string; output: unknown }> }>): AgentSilence | null {
  for (const step of steps) {
    for (const result of step.toolResults) {
      if (result.toolName !== STAY_SILENT_TOOL) continue;
      const reason = (result.output as { silent?: { reason?: string } } | null)?.silent?.reason;
      if (reason) return { reason };
    }
  }
  return null;
}
