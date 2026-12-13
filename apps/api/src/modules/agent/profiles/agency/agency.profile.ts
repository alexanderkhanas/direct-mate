import { Injectable, Logger } from '@nestjs/common';
import { hasToolCall } from 'ai';
import { ContactBackgroundsService } from '../../../contact-backgrounds/contact-backgrounds.service';
import { LeadBriefService } from '../../../leads/lead-brief.service';
import { TeamQuestionsService } from '../../../team-questions/team-questions.service';
import type { AgentTurnInput } from '../../agent.types';
import { allCustomerWords, trailingCustomerWords } from '../../customer-text';
import { checkStyle } from '../../guards/style.guard';
import type { AgentStoreSettings } from '../../store-settings.service';
import type { ToolScope } from '../../tools/tool-deps';
import type { AgentProfile, SilentBeforeModel, TurnPlan } from '../agent-profile';
import { configTexts, parseAgencyConfig, readyConfig } from './agency-config';
import { agencyCorrectionMessage } from './agency-correction';
import { buildAgencyPrompt } from './agency-prompt';
import { buildAgencyTurnContext } from './agency-turn-context';
import { checkAgencyGrounding, checkUnpromptedAi } from './agency.guard';
import { AiQuestionCheck } from './ai-question';
import { buildAgencyTools, silenceFrom, STAY_SILENT_TOOL, waitingFrom } from './agency.tools';

/** How the history marks a message a person from the agency wrote. */
export const AGENCY_MANAGER_MARKER = "The next message was written by a person from the agency's team, not by you.";

/**
 * An SMM or video-production agency's first-line manager (docs/agency-agent): answers about services and prices,
 * qualifies a lead into a brief, hands it to the team, asks the team what it can't answer (stage 3c), and stays
 * silent when a message isn't for it. It knows what the contact's conversation before it joined showed (stage 5a). Its store's `flow_config.agency` is parsed strictly on every turn; an invalid one
 * ends the turn silent before any model call, and so does one whose services are all drafts. The agent sees only the
 * ready services (`readyConfig`).
 */
@Injectable()
export class AgencyProfile implements AgentProfile {
  readonly id = 'agency';
  private readonly logger = new Logger(AgencyProfile.name);

  constructor(
    private readonly briefs: LeadBriefService,
    private readonly team: TeamQuestionsService,
    /** What happened before the agent joined (stage 5a); absent in fixtures that don't need it. */
    private readonly backgrounds?: ContactBackgroundsService,
    /** Whether the contact raised being an AI (3d); absent in fixtures, where a mention then passes. */
    private readonly aiQuestion?: AiQuestionCheck,
  ) {}

  async prepare(input: AgentTurnInput, settings: AgentStoreSettings, scope: ToolScope): Promise<TurnPlan | SilentBeforeModel> {
    const parsed = parseAgencyConfig(settings.agencyConfig);
    if (!parsed.ok) {
      this.logger.warn(
        `The agency config of tenant ${scope.tenantId} is invalid, so the turn stays silent: ${parsed.errors.slice(0, 3).join('; ')}`,
      );
      return { silentBeforeModel: { reason: 'config_invalid', detail: parsed.errors.slice(0, 10).join('; ') } };
    }
    // A service the owner saved without its prices or summary is a draft the agent doesn't see.
    const config = readyConfig(parsed.config);
    if (config.services.length === 0) {
      this.logger.warn(`Every service of tenant ${scope.tenantId} is a draft (no prices or summary), so the turn stays silent`);
      return { silentBeforeModel: { reason: 'no_ready_services' } };
    }
    const [brief, earlier, team, background] = await Promise.all([
      this.briefs.current(scope),
      this.briefs.earlierSubmitted(scope),
      this.team.forTurn(scope),
      this.backgrounds ? this.backgrounds.forContact(scope.tenantId, scope.customerId) : Promise.resolve(null),
    ]);
    const contactWords = allCustomerWords(input.history);
    const trailingWords = trailingCustomerWords(input.history);
    const submittedBefore = brief?.status === 'submitted';
    const canAskTeam = input.canAskTeam === true;
    // The agency's own words, for the unprompted-AI check: an «AI-відео» service on its sheet is its business (3d),
    // a draft one too.
    const agencyTexts = [settings.knowledgeDoc ?? '', ...configTexts(parsed.config)].join('\n');

    // Asked at most once a turn, whichever attempt needs it: the contact's words don't change between attempts.
    let raised: Promise<boolean> | null = null;
    const contactRaisedAi = () => (raised ??= this.aiQuestion ? this.aiQuestion.contactRaised(input.history) : Promise.resolve(true));

    return {
      instructions: buildAgencyPrompt(settings, config),
      tools: buildAgencyTools({ briefs: this.briefs, team: this.team }, { scope, config, contactWords, canAskTeam }),
      turnContext: buildAgencyTurnContext({
        now: input.now ?? new Date(),
        timezone: settings.timezone,
        brief,
        earlier,
        config,
        notes: input.notes ?? [],
        trailingWords,
        background,
        review: input.teamFeedback ?? null,
        earlierFeedback: input.earlierTeamFeedback ?? [],
        followUp: input.followUp ?? null,
        team: {
          canAsk: canAskTeam,
          open: team.open,
          answers: team.answers.map((a) => ({ question: a.question, answer: a.answer })),
          contactFacts: team.contactFacts,
        },
      }),
      check: async (text, steps) => {
        // The agent's reply brings up being an AI: a small model reads whether the contact raised it, once per turn.
        const unprompted = checkUnpromptedAi(text, { announceAi: config.style.announceAi, agencyTexts });
        const aiStyle = unprompted.length > 0 && !(await contactRaisedAi()) ? unprompted : [];
        return {
          grounding: checkAgencyGrounding(text, steps, {
            config,
            knowledgeDoc: settings.knowledgeDoc,
            contactWords,
            trailingWords,
            submittedBefore,
            // What the team wrote about the drafted reply (hybrid mode) is its word too: a price it names may be said.
            teamTexts: [
              ...team.answers.map((a) => a.answer),
              ...team.contactFacts.map((f) => f.text),
              ...(input.teamFeedback?.feedback ?? []),
              ...(input.earlierTeamFeedback ?? []),
            ],
            teamAsked: !!team.open || team.answers.length > 0,
          }),
          style: [
            ...checkStyle(text, {
              disallowedPhrases: settings.disallowedPhrases,
              maxChars: config.style.maxReplyChars,
              allowRules: config.style.allowRules,
            }),
            ...aiStyle,
          ],
        };
      },
      correction: agencyCorrectionMessage,
      silence: silenceFrom,
      // A turn that asked the team sends nothing until it answers (stage 3f).
      waiting: waitingFrom,
      stopWhen: [hasToolCall(STAY_SILENT_TOOL)],
      managerMarker: AGENCY_MANAGER_MARKER,
    };
  }
}
