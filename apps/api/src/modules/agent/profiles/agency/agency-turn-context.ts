import { KIND_WORDS, LABEL_ONLY, STAGE_WORDS, type ContactBackgroundView } from '../../../contact-backgrounds/background-kinds';
import type { LeadBriefView } from '../../../leads/lead-brief.service';
import { localTime } from '../../prompt/turn-context';
import { describeBrief, KIND_LABELS, requiredOpen } from './agency-brief';
import { campaignCodesIn, findService, type AgencyConfig } from './agency-config';

/** «3 грудня» in the store's timezone (Kyiv when the tenant's is invalid). */
function dayOf(d: Date | null, timezone: string): string {
  if (!d) return 'an earlier day';
  const format = (timeZone: string) => new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone }).format(d);
  try {
    return format(timezone);
  } catch {
    return format('Europe/Kyiv');
  }
}

/** «3 грудня 2025 р.» in the store's timezone: a background may be from another year. */
function dayWithYear(d: Date, timezone: string): string {
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(d);
  try {
    return format(timezone);
  } catch {
    return format('Europe/Kyiv');
  }
}

/**
 * The contact's earlier conversation with the agency, from before the agent answered there (stage 5a): who they looked
 * like, how far it went, the summary, what was said or settled and what was left open. Background, not facts: the
 * prompt's «Before you joined» says how to use it. A label-only kind (team, personal, spam, unclear) says who they
 * looked like and no more.
 */
export function backgroundLines(background: ContactBackgroundView, timezone: string): string[] {
  const when =
    `read on ${dayWithYear(background.readAt, timezone)}` +
    (background.lastMessageAt ? `; their last message then was on ${dayWithYear(background.lastMessageAt, timezone)}` : '');
  if (LABEL_ONLY.has(background.kind)) {
    return [
      `- Before you joined: this contact's earlier Instagram conversation with the agency (${when}) looked like ` +
        `${KIND_WORDS[background.kind]}; nothing more was kept.`,
    ];
  }
  const parts = [
    `- Before you joined (see «Before you joined»): this contact's earlier Instagram conversation with the agency (${when}). ` +
      `They looked like ${KIND_WORDS[background.kind]}.`,
  ];
  if (background.stage) parts.push(`Where it stood: ${STAGE_WORDS[background.stage]}.`);
  if (background.summary) parts.push(`Summary: «${background.summary}».`);
  if (background.agreed.length > 0) parts.push(`Said or settled then: ${background.agreed.map((a) => `«${a}»`).join('; ')}.`);
  if (background.open.length > 0) parts.push(`Left open: ${background.open.map((o) => `«${o}»`).join('; ')}.`);
  return [parts.join(' ')];
}

/** What the turn context says about the team (stage 3c): the open question, new answers, this contact's facts. */
export interface TeamContext {
  /** The team can be asked (and, since 3e, told) this turn. */
  canAsk: boolean;
  open: { about: 'agency' | 'contact'; question: string } | null;
  /** The team's answers not yet passed on to the contact. */
  answers: Array<{ question: string; answer: string }>;
  /** What the team told the agent about this contact, in any of their conversations, and when. */
  contactFacts: Array<{ text: string; keptAt: Date }>;
}

/**
 * The team's part of the context, in lines. Question numbers stay out: they are the team's, not the contact's. Each
 * fact carries the day the team said it, so «завтра» in it is read against that day, not today.
 */
function teamLines(team: TeamContext, date: (d: Date | null) => string): string[] {
  const lines: string[] = [];
  if (team.open) {
    lines.push(
      `- You asked the team (about ${team.open.about === 'contact' ? 'this contact' : 'the agency'}): «${team.open.question}». ` +
        "No answer yet: don't ask again. You didn't tell the contact when you asked, so unless you've said so since, they " +
        "don't know you're checking: answer what else they write, " +
        "with a few words that you'll write about the rest soon; if they ask about it, tell them you're checking with " +
        'the team and will write as soon as you know.',
    );
  }
  for (const a of team.answers) {
    lines.push(
      `- The team answered your question «${a.question}»: «${a.answer}». Tell the contact now, in your own words, exactly ` +
        "what the answer says, answer anything else in their messages you haven't answered yet, then carry on.",
    );
  }
  if (team.contactFacts.length > 0) {
    const facts = team.contactFacts.map((f) => `«${f.text}» (said on ${date(f.keptAt)})`).join('; ');
    lines.push(
      `- What the team told you about this contact: ${facts}. A relative day in a fact («сьогодні», «завтра», «у ` +
        "п'ятницю») counts from the day it was said, not from today; a date that has passed may be out of date, so ask " +
        'the team again rather than repeat it.',
    );
  }
  if (!team.canAsk && !team.open) {
    lines.push(
      "- You can't ask the team now, nor pass anything on to it: for what the sheet, the notes and the team's facts " +
        "don't answer, say the team will answer it and offer to pass it on; for what a current client sends the team " +
        'to act on, hand off (needs_person) so a person picks it up.',
    );
  }
  return lines;
}

/**
 * The agency's per-turn context, appended after the history as a system message: the brief so far and what is
 * missing, whether it (or an earlier one) already went to the team, what their conversation before the agent joined
 * showed (stage 5a), the «що входить» texts already sent, a campaign code word in their message, and the team's
 * question, answers and facts about this contact. Kept out of the prompt so the prompt stays cacheable.
 */
export function buildAgencyTurnContext(opts: {
  now: Date;
  timezone: string;
  brief: LeadBriefView | null;
  earlier: LeadBriefView | null;
  config: AgencyConfig;
  notes: string[];
  /** What the contact wrote since the last reply. */
  trailingWords: string;
  team?: TeamContext;
  /** The contact's earlier conversation, from before the agent joined (stage 5a). */
  background?: ContactBackgroundView | null;
  /** Hybrid mode (stage 6): the reply drafted for these messages and what the team said about it, oldest first. */
  review?: { draft: string; feedback: string[] } | null;
  /** Hybrid mode: what the team said about earlier drafts in this conversation, oldest first. */
  earlierFeedback?: string[];
  /** A reminder turn (stage 7): when the agent's unanswered message went. */
  followUp?: { quietSince: Date } | null;
}): string {
  const { brief, earlier, config } = opts;
  const date = (d: Date | null) => dayOf(d, opts.timezone);
  const lines = ['Context for this turn (the contact does not see this):'];
  lines.push(`- Agency's local time: ${localTime(opts.now, opts.timezone)}.`);
  lines.push(`- ${describeBrief(brief, config)}`);
  if (brief?.status === 'submitted') {
    const open = requiredOpen(brief, config);
    lines.push(
      `- This brief went to the team on ${date(brief.submittedAt)}. ` +
        (open.length > 0
          ? `Required questions still open: ${open.join(', ')}. Ask them, at most ${config.style.questionsPerMessage} ` +
            'at a time, unless they would rather leave it for the call; each answer you save with update_brief reaches ' +
            'the team as an addition.'
          : "Nothing required is open: answer their questions, save anything new with update_brief, and don't ask more."),
    );
  }
  if (earlier) {
    const services = earlier.services.map((key) => findService(config, key)?.title ?? key).join(', ') || 'no service named';
    lines.push(
      `- Their earlier request went to the team on ${date(earlier.submittedAt)} (${KIND_LABELS[earlier.kind ?? 'client']}; ` +
        `${services})${earlier.summary ? `: ${earlier.summary}` : ''}. Don't ask again what it already holds.`,
    );
  }
  if (opts.background) lines.push(...backgroundLines(opts.background, opts.timezone));
  if (brief && brief.detailsSent.length > 0) {
    lines.push(`- «Що входить» already sent in this conversation: ${brief.detailsSent.join(', ')}. Don't send those again.`);
  }
  for (const code of campaignCodesIn(opts.trailingWords, config)) {
    lines.push(`- Their message contains the campaign code word «${code}»: explain that campaign's offer.`);
  }
  if (opts.team) lines.push(...teamLines(opts.team, date));
  for (const note of opts.notes) lines.push(`- ${note}`);
  if (opts.earlierFeedback?.length) lines.push(earlierFeedbackLine(opts.earlierFeedback));
  if (opts.followUp) lines.push(followUpLine(opts.followUp.quietSince, opts.now, opts.timezone));
  if (opts.review) lines.push(...reviewLines(opts.review));
  return lines.join('\n');
}

/**
 * A reminder turn (stage 7): nothing new from the contact, so the agent is told why it runs and what the turn is for.
 * The rules are the prompt's «Reminding a quiet contact».
 */
function followUpLine(quietSince: Date, now: Date, timezone: string): string {
  const hours = Math.max(1, Math.round((now.getTime() - quietSince.getTime()) / 3_600_000));
  return (
    `- This turn is a reminder. The contact hasn't answered your last message (${localTime(quietSince, timezone)}, ` +
    `about ${hours} h ago) and wrote nothing new. Follow «Reminding a quiet contact»: one short message that picks up ` +
    'where you left off, or stay_silent with reason no_reminder.'
  );
}

/**
 * What the team said about the agent's earlier drafts here: one line, each text flattened, so none can pass for another
 * line of the context. Before the review of the current draft, which is the freshest.
 */
function earlierFeedbackLine(feedback: string[]): string {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const said = feedback.map((f, i) => (feedback.length > 1 ? `${i + 1}) «${flat(f)}»` : `«${flat(f)}»`)).join(' ');
  return (
    `- What the team said about your earlier drafts in this conversation${feedback.length > 1 ? ', oldest first' : ''}: ${said}. ` +
    'It still holds for this reply, as «When the team reviews your reply» says.'
  );
}

/**
 * The team's feedback on the drafted reply, last in the context so it is the freshest thing the agent reads. Each
 * text is flattened to one line, so it can't pass for another line of the context.
 */
function reviewLines(review: { draft: string; feedback: string[] }): string[] {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const said = review.feedback.map((f, i) => (review.feedback.length > 1 ? `${i + 1}) «${flat(f)}»` : `«${flat(f)}»`)).join(' ');
  return [
    `- The team read the reply you drafted for these messages and asked for changes. It was NOT sent: the contact hasn't seen it. Your draft: «${flat(review.draft)}».`,
    `- The team's feedback${review.feedback.length > 1 ? ', oldest first (the last one is about your latest draft)' : ''}: ${said}. ` +
      'Write the reply again as «When the team reviews your reply» says.',
  ];
}
