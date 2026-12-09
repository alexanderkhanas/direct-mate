import { SCREEN_VERDICTS, type ScreenVerdict } from '../conversations/engagement/engagement-rules';

/**
 * What a read of a contact's earlier conversation concludes (stage 5a): who they looked like, how far it went, whose
 * move it was. `kind` is the engagement screen's verdicts, so the screen reads the same words, plus `no_words` (the
 * contact never wrote a word: reactions, stickers, attachments), which needs no model call.
 */
export const BACKGROUND_KINDS = [...SCREEN_VERDICTS, 'no_words'] as const;
export type BackgroundKind = ScreenVerdict | 'no_words';

export const BACKGROUND_STAGES = ['new', 'talking', 'offer_made', 'call_planned', 'moved', 'in_work', 'closed'] as const;
export type BackgroundStage = (typeof BACKGROUND_STAGES)[number];

export const WAITING_ON = ['agency', 'contact', 'nobody'] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

export type LastFrom = 'contact' | 'agency';
export type BackgroundSource = 'batch' | 'first_contact';

/**
 * Kinds that keep the label only: no summary, nothing settled or open, no stage. What the agency's team, friends or
 * spammers said isn't the agent's business, and a private chat shouldn't be summarised.
 */
export const LABEL_ONLY: ReadonlySet<BackgroundKind> = new Set(['team', 'personal', 'spam', 'unclear', 'no_words']);

/** Who the contact looked like, for the screen and the agent (English, as their instructions are). */
export const KIND_WORDS: Record<BackgroundKind, string> = {
  client: 'a prospective client',
  client_in_work: 'a current client of the agency (work for them was under way)',
  job_seeker: 'a job seeker',
  vendor: 'a vendor offering their own services to the agency',
  team: "the agency's own team, an actor or a contractor talking about work",
  personal: 'a personal contact (friends, family, small talk)',
  spam: 'spam',
  unclear: 'hard to tell who',
  no_words: 'someone who never wrote a word (reactions, stickers or attachments only)',
};

/** How far it went, for the screen and the agent. */
export const STAGE_WORDS: Record<BackgroundStage, string> = {
  new: 'nobody from the agency had answered',
  talking: 'questions and answers, nothing offered yet',
  offer_made: 'the agency had named a price or sent what a service includes',
  call_planned: 'a call or a meeting had been offered or agreed',
  moved: 'they had moved on to Telegram, a phone or email',
  in_work: 'the work for them was under way',
  closed: 'it had ended (declined by either side, or finished)',
};

/**
 * What the agency's own messages in one conversation showed about how it works (stage 5a, step 2), in its words: the
 * services it named with the prices it quoted and how it described each (`about`: what the service is, one sentence,
 * for the service's «Коротко»; missing on notes read before it was kept), a «що входить» list it sent, the questions
 * it asked, what it declined and how, how it offered a call, its replies to a job seeker or a vendor, its general terms
 * (contract, payment, minimum term, how the work goes: for the agency's notes), and one exchange that shows its manner.
 * Personal data cleaned out.
 * The import groups every conversation's notes into a draft of the agency's settings.
 */
export interface AgencyNotes {
  services: Array<{ name: string; prices: string[]; about?: string }>;
  includes: Array<{ service: string; text: string }>;
  questions: string[];
  declined: Array<{ what: string; reply: string }>;
  call: string | null;
  jobSeekerReply: string | null;
  vendorReply: string | null;
  /** Missing on notes read before the terms were collected. */
  terms?: string[];
  example: { contact: string; agency: string } | null;
}

/** One contact's background as the screen, the agent and the admin read it. */
export interface ContactBackgroundView {
  id: string;
  externalUserId: string;
  username: string | null;
  kind: BackgroundKind;
  stage: BackgroundStage | null;
  waitingOn: WaitingOn | null;
  lastFrom: LastFrom | null;
  summary: string | null;
  agreed: string[];
  open: string[];
  lastMessageAt: Date | null;
  readAt: Date;
  source: BackgroundSource;
  messagesRead: number;
}

/** What the trace records of the background a turn was given. */
export interface BackgroundTrace {
  id: string;
  kind: BackgroundKind;
  stage: BackgroundStage | null;
  source: BackgroundSource;
  readAt: string;
}

export function backgroundTrace(view: ContactBackgroundView): BackgroundTrace {
  return { id: view.id, kind: view.kind, stage: view.stage, source: view.source, readAt: view.readAt.toISOString() };
}
