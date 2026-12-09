import type { AgencySettingsDraft } from '../../onboarding/historyImport';
import { cid, LEN, MAX, type AgencyDraft } from './draft';
import type { SectionId } from './sections';

/**
 * The draft of the agency's settings from its Direct (`AgencySettingsDraft`, made by the read of the Direct) in
 * Settings. When a section opens, what the draft has for it and the settings lack goes into its fields, unsaved and
 * marked as suggested (`mergeSuggestions`; the notes and the tone through their own cards); the owner edits or removes
 * it, and the Save keeps it and settles the part, so nothing from this draft is suggested there again. Reply examples
 * are offered one by one (each is its own record, saved when added). `draftItems` says where each item stands, for
 * the draft's own page.
 *
 * An item's id is the API's (`DRAFT_ITEM` in settings-draft.ts): a list's item by its place, a single block by name.
 */

export type DraftBlock = 'services' | 'includes' | 'declined' | 'questions' | 'call' | 'notes' | 'tone' | 'examples' | 'jobSeekerReply' | 'vendorReply';

/** The section each block is offered in, in the order they are shown there. */
export const SECTION_BLOCKS: Partial<Record<SectionId, DraftBlock[]>> = {
  services: ['services', 'includes', 'declined'],
  conversation: ['questions', 'call'],
  knowledge: ['notes', 'tone', 'examples'],
  contacts: ['jobSeekerReply', 'vendorReply'],
};

export const blockSection = (block: DraftBlock): SectionId =>
  (Object.entries(SECTION_BLOCKS).find(([, blocks]) => blocks.includes(block))?.[0] as SectionId | undefined) ?? 'services';

/** What can be done with an item now. */
export type ItemState =
  | 'add'
  /** It would replace what the field holds (a reply, the tone, «Що входить»). */
  | 'replace'
  /** The settings already have it. */
  | 'present'
  /** «Що входить» of a service the settings don't have yet. */
  | 'no_service'
  /** The list is full. */
  | 'full'
  /** Only shown: no field takes it (the call). */
  | 'info'
  /** The field isn't on screen to take it. */
  | 'unavailable';

export interface DraftItem {
  id: string;
  block: DraftBlock;
  /** The item's text: a service's name, a question, a line. */
  text: string;
  /** What else it says: a declined service's reply, a question's short name, a service's summary. */
  detail?: string;
  /** A service's other names. */
  aliases?: string[];
  /** A service's prices as the team quoted them: shown, never applied. */
  prices?: string[];
  /** «Що входить»: the service it belongs to. */
  service?: string;
  /** An example: the contact's message. */
  contact?: string;
  count?: number;
  state: ItemState;
  rejected: boolean;
}

/** What the settings hold now, as the fields show them; null when not known (not loaded, or no field on screen). */
export interface CurrentSettings {
  form: AgencyDraft;
  notes: string | null;
  tone: string | null;
  examples: Array<{ customerMessage: string; managerReply: string }> | null;
}

/** Text compared as a person reads it: case, quotes, punctuation and spacing don't count. */
export const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[«»"'“”„`’.,!?;:…\-–—()[\]/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && norm(a) === norm(b);

/** A service of the form named as the draft names one: its title or another name matches one of the draft's. */
export function findService(form: AgencyDraft, names: string[]): AgencyDraft['services'][number] | undefined {
  const wanted = new Set(names.map(norm).filter(Boolean));
  return form.services.find((s) => [s.title, ...s.aliases].some((n) => wanted.has(norm(n))));
}

/** A single value: there already, to replace, or to add. */
const single = (current: string | null | undefined, text: string): ItemState =>
  current == null ? 'unavailable' : same(current, text) ? 'present' : current.trim() ? 'replace' : 'add';

/** Every item of the draft with what can be done with it against the settings as they are now. */
export function draftItems(draft: AgencySettingsDraft, current: CurrentSettings): DraftItem[] {
  const rejected = new Set(draft.rejected ?? []);
  const { form } = current;
  const items: DraftItem[] = [];
  const push = (item: Omit<DraftItem, 'rejected'>) => items.push({ ...item, rejected: rejected.has(item.id) });

  draft.services.forEach((s, i) =>
    push({
      id: `services:${i}`,
      block: 'services',
      text: s.name,
      detail: s.summary || undefined,
      aliases: s.aliases,
      prices: s.prices,
      count: s.count,
      // By its name only: another name it shares with a different service (both said «тікток») mustn't hide a new one.
      state: findService(form, [s.name]) ? 'present' : form.services.length >= MAX.services ? 'full' : 'add',
    }),
  );
  draft.includes.forEach((inc, i) => {
    const service = findService(form, [inc.service]);
    push({
      id: `includes:${i}`,
      block: 'includes',
      text: inc.text,
      service: inc.service,
      count: inc.count,
      state: !service ? 'no_service' : single(service.includesText ?? '', inc.text),
    });
  });
  draft.declined.forEach((d, i) =>
    push({
      id: `declined:${i}`,
      block: 'declined',
      text: d.what,
      detail: d.reply || undefined,
      count: d.count,
      state: form.notOffered.some((n) => same(n.what, d.what)) ? 'present' : form.notOffered.length >= MAX.notOffered ? 'full' : 'add',
    }),
  );
  draft.questions.forEach((q, i) =>
    push({
      id: `questions:${i}`,
      block: 'questions',
      text: q.text,
      detail: q.label || undefined,
      count: q.count,
      state: form.qualification.some((x) => same(x.ask, q.text)) ? 'present' : form.qualification.length >= MAX.questions ? 'full' : 'add',
    }),
  );
  if (draft.call) push({ id: 'call', block: 'call', text: draft.call.text, count: draft.call.count, state: 'info' });
  (draft.notes ?? []).forEach((n, i) =>
    push({
      id: `notes:${i}`,
      block: 'notes',
      text: n.text,
      count: n.count,
      state: current.notes == null ? 'unavailable' : norm(current.notes).includes(norm(n.text)) ? 'present' : 'add',
    }),
  );
  if (draft.tone) push({ id: 'tone', block: 'tone', text: draft.tone, state: single(current.tone, draft.tone) });
  draft.examples.forEach((e, i) =>
    push({
      id: `examples:${i}`,
      block: 'examples',
      text: e.agency,
      contact: e.contact,
      state:
        current.examples == null
          ? 'unavailable'
          : current.examples.some((x) => same(x.customerMessage, e.contact) && same(x.managerReply, e.agency))
            ? 'present'
            : 'add',
    }),
  );
  if (draft.jobSeekerReply) {
    push({ id: 'jobSeekerReply', block: 'jobSeekerReply', text: draft.jobSeekerReply.text, count: draft.jobSeekerReply.count, state: single(form.hiring.reply, draft.jobSeekerReply.text) });
  }
  if (draft.vendorReply) {
    push({ id: 'vendorReply', block: 'vendorReply', text: draft.vendorReply.text, count: draft.vendorReply.count, state: single(form.vendor.reply, draft.vendorReply.text) });
  }
  return items;
}

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max).trimEnd() : text);

/** A question's short name when the draft has none (older drafts): its first words, up to the label's length. */
export function shortLabel(question: string): string {
  const text = question.replace(/[?？!.…]+$/u, '').trim();
  if (text.length <= LEN.label) return text;
  const cut = text.slice(0, LEN.label + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 10 ? cut.slice(0, space) : cut.slice(0, LEN.label)).trim();
}

/**
 * The parts of the agency settings' form the draft prefills, each a section of Settings (the notes and the tone, the
 * other two parts, prefill their own cards: `noteLinesToAdd`, `toneToSuggest`).
 */
export type FormPart = 'services' | 'conversation' | 'contacts';
export const FORM_PARTS: readonly FormPart[] = ['services', 'conversation', 'contacts'];
export const isFormPart = (id: string): id is FormPart => (FORM_PARTS as readonly string[]).includes(id);

/**
 * What the draft put into the form, by key: a list item by its client id (a service, a decline, a question), a field
 * by its path (`hiring.reply`, `vendor.reply`), a service's «Що входить» as `includes:<service id>`. `quotes`: a
 * suggested service's prices as the conversations quoted them, shown beside its «Ціни» to compare.
 */
export interface Suggestion {
  part: FormPart;
  quotes?: string[];
}

/** A service's prices for its «Ціни»: the draft's current text, or (older drafts) every quote. */
export function priceTextOf(service: AgencySettingsDraft['services'][number]): string {
  return clip(service.priceText?.trim() || service.prices.join('; '), LEN.prices);
}

const blankService = (s: AgencyDraft['services'][number]) =>
  !s.title.trim() && !s.prices.trim() && !s.summary.trim() && s.aliases.length === 0 && !s.includesText?.trim();
const blankQuestion = (q: AgencyDraft['qualification'][number]) => !q.label.trim() && !q.ask.trim();

/**
 * Puts what the draft has for one part of the form and the form lacks into it (`form` is edited in place) and returns
 * what went in. Nothing that's there is touched: a service the form names already, a filled reply, a «Що входить»
 * already written. The blank starter row of an empty store (one service, one question) gives way to what comes in.
 * Not for a part settled with this draft, nor for an item rejected in it.
 */
export function mergeSuggestions(draft: AgencySettingsDraft, part: FormPart, form: AgencyDraft): Array<[string, Suggestion]> {
  if (draft.settled?.includes(part)) return [];
  const rejected = new Set(draft.rejected ?? []);
  const added: Array<[string, Suggestion]> = [];
  const open = (id: string) => !rejected.has(id);

  if (part === 'services') {
    const services = draft.services.map((s, i) => [s, i] as const).filter(([s, i]) => open(`services:${i}`) && !findService(form, [s.name]));
    if (services.length > 0) form.services = form.services.filter((s) => !blankService(s));
    for (const [s] of services) {
      if (form.services.length >= MAX.services) break;
      // Another name a different service already uses is left out: the settings refuse a name used twice.
      const taken = new Set(form.services.flatMap((x) => [x.title, ...x.aliases]).map(norm));
      const title = clip(s.name, LEN.serviceTitle);
      const aliases = [...new Map(s.aliases.map((a) => [norm(a), clip(a, LEN.alias)])).entries()]
        .filter(([key]) => key && key !== norm(title) && !taken.has(key))
        .map(([, alias]) => alias)
        .slice(0, MAX.aliases);
      const service = { _cid: cid(), title, aliases, prices: priceTextOf(s), summary: clip(s.summary ?? '', LEN.summary) };
      form.services.push(service);
      added.push([service._cid, { part, quotes: s.prices }]);
    }
    draft.includes.forEach((inc, i) => {
      const service = open(`includes:${i}`) ? findService(form, [inc.service]) : undefined;
      if (!service || service.includesText?.trim()) return;
      service.includesText = clip(inc.text, LEN.includesText);
      added.push([`includes:${service._cid}`, { part }]);
    });
    draft.declined.forEach((d, i) => {
      if (!open(`declined:${i}`) || form.notOffered.length >= MAX.notOffered || form.notOffered.some((n) => same(n.what, d.what))) return;
      const item = { _cid: cid(), what: clip(d.what, LEN.what), ...(d.reply && { reply: clip(d.reply, LEN.reply) }) };
      form.notOffered.push(item);
      added.push([item._cid, { part }]);
    });
  }

  if (part === 'conversation') {
    const questions = draft.questions.filter((q, i) => open(`questions:${i}`) && !form.qualification.some((x) => same(x.ask, q.text)));
    if (questions.length > 0) form.qualification = form.qualification.filter((q) => !blankQuestion(q));
    for (const q of questions) {
      if (form.qualification.length >= MAX.questions) break;
      const item = { _cid: cid(), label: clip(q.label || shortLabel(q.text), LEN.label), ask: clip(q.text, LEN.ask), required: false };
      form.qualification.push(item);
      added.push([item._cid, { part }]);
    }
  }

  if (part === 'contacts') {
    if (draft.jobSeekerReply && open('jobSeekerReply') && !form.hiring.reply.trim()) {
      form.hiring.reply = clip(draft.jobSeekerReply.text, LEN.hiringReply);
      added.push(['hiring.reply', { part }]);
    }
    if (draft.vendorReply && open('vendorReply') && !form.vendor.reply.trim()) {
      form.vendor.reply = clip(draft.vendorReply.text, LEN.vendorReply);
      added.push(['vendor.reply', { part }]);
    }
  }
  return added;
}

const listOf = (form: AgencyDraft): Array<{ _cid: string }> => [...form.services, ...form.notOffered, ...form.qualification];

/** Whether what the draft put in under `key` is still in the form (the owner may have removed it or emptied it). */
export function suggestionAlive(key: string, form: AgencyDraft): boolean {
  if (key === 'hiring.reply') return !!form.hiring.reply.trim();
  if (key === 'vendor.reply') return !!form.vendor.reply.trim();
  if (key.startsWith('includes:')) return !!form.services.find((s) => s._cid === key.slice('includes:'.length))?.includesText?.trim();
  return listOf(form).some((item) => item._cid === key);
}

/** Takes out what the draft put in under `key` (`form` is edited in place): the item, or the field it filled. */
export function removeSuggestion(key: string, form: AgencyDraft): void {
  if (key === 'hiring.reply') form.hiring.reply = '';
  else if (key === 'vendor.reply') form.vendor.reply = '';
  else if (key.startsWith('includes:')) {
    const service = form.services.find((s) => s._cid === key.slice('includes:'.length));
    if (service) delete service.includesText;
  } else {
    form.services = form.services.filter((s) => s._cid !== key);
    form.notOffered = form.notOffered.filter((n) => n._cid !== key);
    form.qualification = form.qualification.filter((q) => q._cid !== key);
  }
}

/** The draft's lines for «Нотатки агенції» the notes don't hold yet; none once the notes were saved with them. */
export function noteLinesToAdd(draft: AgencySettingsDraft, doc: string): string[] {
  if (draft.settled?.includes('notes')) return [];
  const rejected = new Set(draft.rejected ?? []);
  const have = norm(doc);
  return (draft.notes ?? []).filter((n, i) => !rejected.has(`notes:${i}`) && !have.includes(norm(n.text))).map((n) => n.text);
}

/** How many of the draft's notes lines `value` holds that `base` (the saved notes) doesn't: what AI added, unsaved. */
export function noteLinesAdded(draft: AgencySettingsDraft, base: string, value: string): number {
  const before = norm(base);
  const now = norm(value);
  return (draft.notes ?? []).filter((n) => !before.includes(norm(n.text)) && now.includes(norm(n.text))).length;
}

/** The draft's tone, for an empty tone field only; none once the tone was saved with it. */
export function toneToSuggest(draft: AgencySettingsDraft, current: string): string | null {
  if (draft.settled?.includes('tone') || (draft.rejected ?? []).includes('tone') || current.trim()) return null;
  return draft.tone?.trim() || null;
}

/** The heading the agency team's numbered answers sit under (`TEAM_HEADING`, notes-facts.ts in the API). */
const TEAM_HEADING = '# Відповіді команди';

/** A line added to the notes: «- …», at the end of the owner's text, before the team's answers. */
export function addNoteLine(doc: string, text: string): string {
  const line = `- ${text}`;
  const lines = doc.split('\n');
  const team = lines.findIndex((l) => l.trim() === TEAM_HEADING);
  if (team === -1) {
    const before = doc.replace(/\s+$/, '');
    return before ? `${before}\n${line}` : line;
  }
  const before = lines.slice(0, team).join('\n').replace(/\s+$/, '');
  return `${before ? `${before}\n` : ''}${line}\n\n${lines.slice(team).join('\n')}`;
}
