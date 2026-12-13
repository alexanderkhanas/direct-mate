/**
 * The sections of an agency store's Settings page, in menu order, each at `/settings/<id>`. Grouped by the owner's
 * question (is it on, what we sell, how it leads a client, what it knows and how it sounds, whom it answers, when the
 * team steps in, the account), not by where a value is stored: the agency settings' fields are spread over five of
 * them and saved together.
 */
export const SECTION_IDS = ['launch', 'services', 'conversation', 'knowledge', 'contacts', 'team', 'account'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export const DEFAULT_SECTION: SectionId = 'launch';

/**
 * The agency config's paths each section shows: an error at a path (or under it) marks the section in the menu and
 * «Показати» opens it; an unsaved change there names it in the save bar. Moving a card to another section moves its
 * paths here too. A path under none of them (a parent like `style`, a key the form doesn't show) marks no section and
 * is listed in the save bar.
 */
export const SECTION_PATHS: Record<SectionId, string[]> = {
  launch: [],
  services: ['services', 'campaigns', 'notOffered', 'cities'],
  conversation: ['qualification', 'style.questionsPerMessage', 'call', 'links', 'engagement.replyDelaySeconds', 'engagement.replyDelayMinutes', 'engagement.followUp'],
  knowledge: ['style.maxReplyChars', 'style.allowRules', 'style.announceAi'],
  contacts: ['engagement.neverAnswer', 'hiring', 'vendor'],
  team: ['engagement.managerPauseHours'],
  account: [],
};

export const isSectionId = (value: string | undefined): value is SectionId => (SECTION_IDS as readonly string[]).includes(value ?? '');

/** The section that shows the field at `path`, or null. */
export function sectionOf(path: string): SectionId | null {
  for (const id of SECTION_IDS) {
    if (SECTION_PATHS[id].some((prefix) => path === prefix || path.startsWith(`${prefix}.`))) return id;
  }
  return null;
}

/**
 * The section to show: the one in the address; else «Акаунт» for the subscription links (`/settings#subscription`)
 * and the payment return (`?subscription=success`); else the first.
 */
export function resolveSection(param: string | undefined, location: { hash: string; search: string }): SectionId {
  if (isSectionId(param)) return param;
  if (location.hash === '#subscription' || new URLSearchParams(location.search).get('subscription') === 'success') return 'account';
  return DEFAULT_SECTION;
}
