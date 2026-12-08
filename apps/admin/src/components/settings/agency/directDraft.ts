import type { AgencySettingsDraft } from '../../onboarding/historyImport';
import { cid, emptyPrice, LEN, MAX, type AgencyDraft } from './draft';
import type { SectionId } from './sections';

/**
 * The draft of the agency's settings from its Direct (`AgencySettingsDraft`, made by the read of the Direct) as Settings
 * offers it item by item («З вашого Direct»): what each item is, where it goes, and whether it can go there.
 * «Додати» puts an item into its field unsaved, as if the owner typed it, and the field's own Save keeps it; nothing is
 * saved by the click, except a reply example (each example is its own record, saved when added). Prices never go in:
 * the draft quotes them as text from conversations months apart, so the owner types the current one.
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
 * Puts a config item into the form (`update` edits a copy). A service goes in with its names and summary and one empty
 * price for the owner to fill; another name a different service already uses is left out (the settings refuse a name
 * used twice).
 */
export function applyToForm(draft: AgencySettingsDraft, id: string, form: AgencyDraft): void {
  const [block, place] = id.split(':') as [DraftBlock, string | undefined];
  const at = Number(place);
  switch (block) {
    case 'services': {
      const s = draft.services[at];
      if (!s || findService(form, [s.name])) return;
      const taken = new Set(form.services.flatMap((x) => [x.title, ...x.aliases]).map(norm));
      const title = clip(s.name, LEN.serviceTitle);
      const aliases = [...new Map(s.aliases.map((a) => [norm(a), clip(a, LEN.alias)])).entries()]
        .filter(([key]) => key && key !== norm(title) && !taken.has(key))
        .map(([, alias]) => alias)
        .slice(0, MAX.aliases);
      form.services.push({ _cid: cid(), title, aliases, prices: [emptyPrice()], summary: clip(s.summary ?? '', LEN.summary) });
      return;
    }
    case 'includes': {
      const inc = draft.includes[at];
      const service = inc && findService(form, [inc.service]);
      if (service) service.includesText = clip(inc.text, LEN.includesText);
      return;
    }
    case 'declined': {
      const d = draft.declined[at];
      if (!d || form.notOffered.some((n) => same(n.what, d.what))) return;
      form.notOffered.push({ _cid: cid(), what: clip(d.what, LEN.what), ...(d.reply && { reply: clip(d.reply, LEN.reply) }) });
      return;
    }
    case 'questions': {
      const q = draft.questions[at];
      if (!q || form.qualification.some((x) => same(x.ask, q.text))) return;
      form.qualification.push({ _cid: cid(), label: clip(q.label || shortLabel(q.text), LEN.label), ask: clip(q.text, LEN.ask), required: false });
      return;
    }
    case 'jobSeekerReply':
      if (draft.jobSeekerReply) form.hiring.reply = clip(draft.jobSeekerReply.text, LEN.hiringReply);
      return;
    case 'vendorReply':
      if (draft.vendorReply) form.vendor.reply = clip(draft.vendorReply.text, LEN.vendorReply);
      return;
    default:
      return;
  }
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
