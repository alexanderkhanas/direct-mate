import type { LeadChanges } from '../agent/agent.types';
import type { LeadBriefView } from './lead-brief.service';

/**
 * What `after` adds to `before` (the same brief): answers new or changed, services added, a new call time, a new
 * Telegram nick or phone. Null when nothing the team would want to hear changed; the summary doesn't count.
 */
export function changesBetween(before: LeadBriefView, after: LeadBriefView): LeadChanges | null {
  const changes: LeadChanges = {};
  const answers = Object.entries(after.answers).filter(([k, v]) => v && before.answers[k] !== v);
  if (answers.length > 0) changes.answers = Object.fromEntries(answers);
  const services = after.services.filter((s) => !before.services.includes(s));
  if (services.length > 0) changes.services = services;
  if (after.preferredCallTime && after.preferredCallTime !== before.preferredCallTime) {
    changes.preferredCallTime = after.preferredCallTime;
  }
  if (after.contact.telegram && after.contact.telegram !== before.contact.telegram) changes.telegram = after.contact.telegram;
  if (after.contact.phone && after.contact.phone !== before.contact.phone) changes.phone = after.contact.phone;
  return Object.keys(changes).length > 0 ? changes : null;
}

/** Several additions as one, the later word winning. */
export function mergeChanges(changes: LeadChanges[]): LeadChanges {
  const merged: LeadChanges = {};
  for (const c of changes) {
    if (c.answers) merged.answers = { ...merged.answers, ...c.answers };
    if (c.services) merged.services = [...new Set([...(merged.services ?? []), ...c.services])];
    if (c.preferredCallTime) merged.preferredCallTime = c.preferredCallTime;
    if (c.telegram) merged.telegram = c.telegram;
    if (c.phone) merged.phone = c.phone;
  }
  return merged;
}
