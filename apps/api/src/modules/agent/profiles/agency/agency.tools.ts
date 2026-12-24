import { tool } from 'ai';
import { z } from 'zod';
import type { AgentSilence, StagedEffect } from '../../agent.types';
import { HANDOFF_TOOL, inOrder, serialQueue } from '../../tools';
import type { ToolScope } from '../../tools/tool-deps';
import type { BriefPatch, LeadBriefService } from '../../../leads/lead-brief.service';
import { changesBetween } from '../../../leads/lead-changes';
import type { TeamQuestionsService } from '../../../team-questions/team-questions.service';
import {
  briefForModel,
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
export const SILENCE_REASONS = ['team', 'personal', 'no_words', 'spam', 'no_reminder'] as const;
/** A reminder turn (stage 7) where nothing waits on the contact: the agent sends no reminder. */
export const NO_REMINDER = 'no_reminder';

/**
 * The only reasons the agency agent may hand off for. `complaint` is a silent handoff (stage 3e): the runner sends the
 * contact nothing, not even the announce line (runner flag `silentHandoffs`).
 */
export const AGENCY_HANDOFF_REASONS = ['customer_asked_for_human', 'lost_context', 'needs_person', 'complaint'] as const;

/** After a `complaint` handoff the agent writes nothing: a person answers a complaint, not the AI. */
export const COMPLAINT_HANDOFF_NOTE =
  'Handoff recorded. Write nothing: for a complaint the contact gets no reply from you, a person from the team answers.';

export const AGENCY_AFTER_HANDOFF_NOTE =
  'Handoff recorded. Now write your reply to the contact: answer what you can and say what the team will pick up. ' +
  "Don't write that the team will reply: that line is added automatically.";

export const ASK_TEAM_TOOL = 'ask_team';
export const TELL_TEAM_TOOL = 'tell_team';
/** Why a turn that asked the team sends nothing (stage 3f): the trace's `silent_reason`. */
export const WAITING_FOR_TEAM = 'waiting_for_team';

/** What a question to the team is about: the agency (a service, price, term) or this contact (their own arrangement). */
export const TEAM_QUESTION_ABOUT = ['agency', 'contact'] as const;

/** When the team can't be asked, the agent answers as before 3c. */
const ANSWER_AS_BEFORE =
  'Say the team will answer that, and offer to pass it on (through the brief) or a manager if they want one now. ' +
  "Don't say you are checking with the team.";

export interface AgencyToolDeps {
  briefs: Pick<LeadBriefService, 'current' | 'update'>;
  team: Pick<TeamQuestionsService, 'askCheck' | 'tellCheck'>;
}

export interface AgencyToolContext {
  scope: ToolScope;
  config: AgencyConfig;
  /** Everything the contact typed or dictated in this conversation's history: a nick or phone must be in it. */
  contactWords: string;
  /** The turn runner lets the agent ask or tell its team this turn (`AgentTurnInput.canAskTeam`). */
  canAskTeam: boolean;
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
    [ASK_TEAM_TOOL]: askTeamTool(deps, ctx),
    [TELL_TEAM_TOOL]: tellTeamTool(deps, ctx),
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
            .describe(
              'true when they asked to be contacted here in Instagram instead of Telegram or phone, or when they are a ' +
                'current client of the agency (the team reaches them here).',
            ),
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
      skip: z
        .array(z.string())
        .max(20)
        .optional()
        .describe('Keys of «What to find out» the team said not to ask in this conversation.'),
    }),
    execute: async ({ kind, services, answers, contact, preferredCallTime, referral, summary, skip }) => {
      const errors: string[] = [];
      const serviceKeys: string[] = [];
      for (const ref of services ?? []) {
        const found = findService(config, ref);
        if (found) serviceKeys.push(found.key);
        else errors.push(`No service «${ref}»; use the keys: ${config.services.map((s) => s.key).join(', ')}.`);
      }
      const unknown = Object.keys(answers ?? {}).filter((k) => !answerKeys.includes(k));
      if (unknown.length > 0) errors.push(`No question ${unknown.join(', ')}; use the keys: ${answerKeys.join(', ')}.`);
      const questionKeys = config.qualification.map((q) => q.key);
      const unknownSkip = (skip ?? []).filter((k) => !questionKeys.includes(k));
      if (unknownSkip.length > 0) {
        errors.push(`No question ${unknownSkip.join(', ')} to skip; use the keys: ${questionKeys.join(', ')}.`);
      }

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
      if (skip?.length) patch.skip = [...new Set(skip)];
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

/**
 * Asks the agency's team in Telegram (stage 3c). Stages the question; the runner sends it (live) or records it (demo).
 * Since stage 3f the check is silent: a turn whose question went through sends the contact nothing (`waitingFrom`),
 * and the reply comes once the team answers. Refused when the runner says the team can't be asked this turn, when a
 * question is already open in this conversation (or was asked earlier in this turn), and past the daily limits: then
 * the agent answers as before.
 */
export function askTeamTool(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  // One question per turn, across both attempts and parallel calls: claimed before the check, freed on a refusal.
  let askedThisTurn = false;
  return tool({
    description:
      "Ask the agency's team in Telegram what you can't answer yourself: a service, price or term that the services " +
      "sheet, the store notes and what the team told you don't hold; something the contact says someone at the agency " +
      'promised or arranged; a request to confirm or change what a manager arranged. Write the team one short, ' +
      'self-contained question in Ukrainian. Then write nothing to the contact in this turn: they get one reply once ' +
      "the team answers, with the answer and whatever else you would say. Don't tell them you are checking. Only about " +
      "the agency's work or this contact's own arrangement, one question at a time.",
    inputSchema: z.object({
      about: z
        .enum(TEAM_QUESTION_ABOUT)
        .describe(
          'agency: a service, a price, a term, a city, how the agency works (the answer may hold for every client). ' +
            "contact: this contact's own arrangement, a promise to them, their dates, their price, an exception.",
        ),
      question: z.string().trim().min(5).max(300).describe('The question for the team, in Ukrainian.'),
    }),
    execute: async ({ about, question }) => {
      if (!ctx.canAskTeam) return { ok: false, error: `The team can't be asked right now. ${ANSWER_AS_BEFORE}` };
      if (askedThisTurn) {
        return { ok: false, error: 'You already asked the team in this turn: one question at a time.' };
      }
      askedThisTurn = true;
      const check = await deps.team.askCheck(ctx.scope);
      if (!check.ok) {
        askedThisTurn = false;
        return {
          ok: false,
          error:
            check.reason === 'open'
              ? "You already asked the team and are waiting for the answer. Don't ask again. Answer what else they " +
                "wrote; if they ask about it, tell them you're checking with the team and will write as soon as you know."
              : `Today's questions to the team are used up. ${ANSWER_AS_BEFORE}`,
        };
      }
      const staged: StagedEffect = { type: 'ask_team', about, question: question.trim() };
      return {
        ok: true,
        staged,
        note:
          'The question goes to the team. Write nothing more to the contact in this turn: nothing is sent now, and ' +
          "your reply comes once the team answers. Don't answer it yourself.",
      };
    },
  });
}

/**
 * Tells the agency's team in Telegram what a current client sent that the team must act on but that needs no answer
 * from the agent (stage 3e): edits, an approval to publish, materials, a reply to what a manager asked. Stages the
 * message; the runner sends it (live) or records it (demo). One per turn, 5 a day per conversation, 50 live a day per
 * store; refused, the agent hands off so a person still hears about it.
 */
export function tellTeamTool(deps: AgencyToolDeps, ctx: AgencyToolContext) {
  let toldThisTurn = false;
  return tool({
    description:
      "Pass on to the agency's team in Telegram what a current client sent that the team must see or act on, when " +
      'they need no answer from you: edits to a draft, an approval to publish, materials or files, a choice between ' +
      "options, a reply to what a manager asked. Write one short note in Ukrainian: what the team needs to know or do. " +
      'Then tell the client in a sentence that the team has it. For a question that needs an answer, use ask_team.',
    inputSchema: z.object({
      note: z.string().trim().min(5).max(300).describe('What the team needs to know or do, in Ukrainian.'),
    }),
    execute: async ({ note }) => {
      const handOff =
        "Don't say you passed anything on: hand off (needs_person) with a summary of what they sent, so a person picks it up.";
      if (!ctx.canAskTeam) return { ok: false, error: `The team can't get a message right now. ${handOff}` };
      if (toldThisTurn) return { ok: false, error: 'You already passed a message to the team in this turn: put it all in one note.' };
      toldThisTurn = true;
      const check = await deps.team.tellCheck(ctx.scope);
      if (!check.ok) {
        toldThisTurn = false;
        return { ok: false, error: `Today's messages to the team are used up. ${handOff}` };
      }
      const staged: StagedEffect = { type: 'tell_team', note: note.trim() };
      return {
        ok: true,
        staged,
        note: 'The message goes to the team when your reply is sent. Tell the client in a sentence that the team has it.',
      };
    },
  });
}

export function staySilentTool() {
  return tool({
    description:
      "Send nothing: the message isn't for you. The agency's team, actors or partners talking about work (team); " +
      'friends, memes or small talk (personal); a reaction, sticker, emoji or mention with nothing to answer ' +
      "(no_words); spam, scams or another business's bot (spam). A current client is answered, never silenced. On a " +
      'reminder turn, when nothing waits on the contact (no_reminder). It ends the turn: write nothing with it.',
    inputSchema: z.object({ reason: z.enum(SILENCE_REASONS) }),
    execute: async ({ reason }) => ({ ok: true, silent: { reason } }),
  });
}

export function agencyHandoffTool() {
  return tool({
    description:
      'Pass the conversation to a person from the agency. Only when: they ask for a person, or say yes after you ' +
      'offered that the team answers (customer_asked_for_human); you can\'t follow the conversation even after ' +
      'asking once what they mean (lost_context); they need what only a person can decide: a contract, moving or ' +
      'cancelling a call, stopping the work (needs_person); they complain: unhappy with the work, the deadlines, the ' +
      'service or a payment, or accuse the agency (complaint). Never for anything else: not for a request for a lower ' +
      'price, impatience («ну що там?») or a question you have no answer to (ask the team with ask_team). After a ' +
      'complaint handoff write nothing: a person answers it. After any other, you write your reply.',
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
      note: reason === 'complaint' ? COMPLAINT_HANDOFF_NOTE : AGENCY_AFTER_HANDOFF_NOTE,
    }),
  });
}

/**
 * The turn waits for the team (stage 3f), when an `ask_team` call in it staged a question: nothing goes to the contact
 * until the team answers. A refused question doesn't count: then the agent answers as before.
 */
export function waitingFrom(steps: Array<{ toolResults: Array<{ toolName: string; output: unknown }> }>): AgentSilence | null {
  const asked = steps.some((step) =>
    step.toolResults.some(
      (r) => r.toolName === ASK_TEAM_TOOL && (r.output as { staged?: { type?: string } } | null)?.staged?.type === 'ask_team',
    ),
  );
  return asked ? { reason: WAITING_FOR_TEAM } : null;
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
