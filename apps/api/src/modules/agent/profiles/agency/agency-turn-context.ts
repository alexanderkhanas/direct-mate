import type { LeadBriefView } from '../../../leads/lead-brief.service';
import { localTime } from '../../prompt/turn-context';
import { describeBrief, KIND_LABELS } from './agency-brief';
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

/**
 * The agency's per-turn context, appended after the history as a system message: the brief so far and what is
 * missing, whether it (or an earlier one) already went to the team, the «що входить» texts already sent, and a
 * campaign code word in their message. Kept out of the prompt so the prompt stays cacheable.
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
}): string {
  const { brief, earlier, config } = opts;
  const date = (d: Date | null) => dayOf(d, opts.timezone);
  const lines = ['Context for this turn (the contact does not see this):'];
  lines.push(`- Agency's local time: ${localTime(opts.now, opts.timezone)}.`);
  lines.push(`- ${describeBrief(brief, config)}`);
  if (brief?.status === 'submitted') {
    lines.push(
      `- This brief went to the team on ${date(brief.submittedAt)}. Answer their questions, save anything new with ` +
        "update_brief, and don't ask the questions again.",
    );
  }
  if (earlier) {
    const services = earlier.services.map((key) => findService(config, key)?.title ?? key).join(', ') || 'no service named';
    lines.push(
      `- Their earlier request went to the team on ${date(earlier.submittedAt)} (${KIND_LABELS[earlier.kind ?? 'client']}; ` +
        `${services})${earlier.summary ? `: ${earlier.summary}` : ''}. Don't ask again what it already holds.`,
    );
  }
  if (brief && brief.detailsSent.length > 0) {
    lines.push(`- «Що входить» already sent in this conversation: ${brief.detailsSent.join(', ')}. Don't send those again.`);
  }
  for (const code of campaignCodesIn(opts.trailingWords, config)) {
    lines.push(`- Their message contains the campaign code word «${code}»: explain that campaign's offer.`);
  }
  for (const note of opts.notes) lines.push(`- ${note}`);
  return lines.join('\n');
}
