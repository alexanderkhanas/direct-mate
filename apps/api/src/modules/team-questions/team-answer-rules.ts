import { redact } from '../onboarding/history/redact';
import type { TeamFactScope } from './entities/team-fact.entity';
import type { TeamQuestionAbout } from './entities/team-question.entity';

/**
 * The rules code keeps over the reader's choice of scope (docs/agency-agent/stage-3c-plan.md §2). The reader decides
 * by the three signals; code only ever narrows a fact to the lead, never widens it: the opposite mistake would tell
 * other clients about one client's terms.
 */

/** What identifies a lead: usernames, names, Telegram nicks, phones (the customer's record and their lead briefs). */
export interface ContactIdentity {
  names: string[];
  phones: string[];
}

/** «для всіх», «всім клієнтам», «загальне правило»: the team said outright that it holds for every client. */
const FOR_EVERYONE =
  /(?<!\p{L})(?:для\s+(?:всіх|усіх)|(?:всім|усім)\s+клієнт\p{L}*|для\s+(?:всіх|усіх)\s+клієнт\p{L}*|загальн\p{L}*\s+правил\p{L}*)(?!\p{L})/iu;

/** «тільки для неї», «лише для нього», «як виняток», «цьому клієнту»: the team said outright that it is for this lead. */
const FOR_THIS_ONE =
  /(?<!\p{L})(?:(?:тільки|лише)\s+для\s+(?:неї|нього|цього|цієї|них)|як\s+виняток|(?:цьому|цій)\s+клієнт\p{L}*)(?!\p{L})/iu;

export function saysForEveryone(text: string): boolean {
  return FOR_EVERYONE.test(text);
}

export function saysForThisOne(text: string): boolean {
  return FOR_THIS_ONE.test(text);
}

/** A leading «№12» or «#12»: the team named the question its answer is for («/answer №12 так, ведемо»). */
export function leadingNumber(text: string): number | null {
  const match = /^\s*(?:№|#)\s*(\d{1,6})(?!\d)/.exec(text);
  return match ? Number(match[1]) : null;
}

/** The line names the lead: their username, name or nick (as `redact` finds them, declined forms too), or their phone. */
export function namesContact(text: string, contact: ContactIdentity): boolean {
  const names = contact.names.filter((n) => n.trim().replace(/^@/, '').length >= 3);
  if (names.length > 0 && redact(text, names) !== redact(text)) return true;
  const digits = text.replace(/\D/g, '');
  return contact.phones.some((phone) => {
    const tail = phone.replace(/\D/g, '').slice(-9);
    return tail.length === 9 && digits.includes(tail);
  });
}

/**
 * The scope a line from the team's answer is kept with. The reader's `contact` stands. Its `store` is narrowed to the
 * lead when the question was about the contact and the team didn't say «для всіх» (signal 2), when the team said
 * «тільки для неї» about a one-line answer (signal 1; in a longer answer the phrase may be about one part of it, which
 * the reader splits), or when the line still names the lead (the rewrite missed: `redact.ts` as the backstop).
 */
export function scopeFor(
  keep: { scope: TeamFactScope; text: string },
  ctx: { about: TeamQuestionAbout | null; teamText: string; contact: ContactIdentity | null; lines: number },
): { scope: TeamFactScope; narrowed?: 'about_contact' | 'team_said' | 'names_contact' } {
  if (keep.scope === 'contact') return { scope: 'contact' };
  // The line itself still names the lead: never for everyone, whatever was said.
  if (ctx.contact !== null && namesContact(keep.text, ctx.contact)) return { scope: 'contact', narrowed: 'names_contact' };
  const forEveryone = saysForEveryone(ctx.teamText);
  if (ctx.about === 'contact' && !forEveryone) return { scope: 'contact', narrowed: 'about_contact' };
  if (ctx.lines === 1 && saysForThisOne(ctx.teamText) && !forEveryone) return { scope: 'contact', narrowed: 'team_said' };
  return { scope: 'store' };
}
