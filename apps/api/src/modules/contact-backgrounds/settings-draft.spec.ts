import type { AgencyNotes } from './background-kinds';
import type { DraftNotes } from './contact-backgrounds.service';
import { cleanDraft, DRAFT_INPUT_MAX_CHARS, DRAFT_INSTRUCTIONS, hasDraftItem, notesText, type draftSchema } from './settings-draft';
import type { z } from 'zod';

const NOTES: AgencyNotes = {
  services: [
    { name: 'Ведення TikTok', prices: ['від 15 000 грн на місяць'], about: 'Знімаємо й монтуємо відео, ведемо сторінку' },
    { name: 'Консультація', prices: [] },
  ],
  includes: [{ service: 'Ведення TikTok', text: '12 відео на місяць\nсценарії' }],
  questions: ['Чим займається ваш бізнес?', 'Чи є вже акаунт?'],
  declined: [{ what: 'Сайти', reply: 'Сайти не робимо' }],
  call: 'Дзвінок у Zoom на 20 хвилин',
  jobSeekerReply: null,
  vendorReply: null,
  terms: ['Працюємо за договором', 'Передоплата 50%'],
  example: { contact: 'А що входить?', agency: 'Сценарії, зйомка й монтаж' },
};

const row = (over: Partial<DraftNotes> = {}): DraftNotes => ({
  kind: 'client',
  lastMessageAt: new Date('2026-11-12T10:00:00Z'),
  notes: NOTES,
  ...over,
});

describe('notesText', () => {
  it('writes a block per conversation, newest first as given, with every part the notes hold', () => {
    const { text, used } = notesText([row(), row({ kind: 'vendor', notes: { ...NOTES, services: [], vendorReply: 'Надішліть портфоліо' } })], 'Europe/Kyiv');
    expect(used).toBe(2);
    expect(text.split('\n\n')[0].split('\n')).toEqual([
      '### Conversation 1 (a prospective client; last message 12 листопада 2026 р.)',
      'Services: Ведення TikTok — від 15 000 грн на місяць; Консультація',
      // How the agency described a service, for its «Коротко»; none for one it only named.
      'About Ведення TikTok: Знімаємо й монтуємо відео, ведемо сторінку',
      'Includes (Ведення TikTok): 12 відео на місяць / сценарії',
      'Questions: Чим займається ваш бізнес? | Чи є вже акаунт?',
      'Declined: Сайти — «Сайти не робимо»',
      'Call: Дзвінок у Zoom на 20 хвилин',
      'Terms: Працюємо за договором | Передоплата 50%',
      'Example: Контакт: А що входить? || Агенція: Сценарії, зйомка й монтаж',
    ]);
    expect(text).toContain('### Conversation 2 (a vendor;');
    expect(text).toContain('Vendor reply: Надішліть портфоліо');
    // Notes read before the terms were collected have none: no line.
    const { terms: _none, ...older } = NOTES;
    expect(notesText([row({ notes: older })], 'Europe/Kyiv').text).not.toContain('Terms:');
  });

  it('stops at its size, keeping the newest conversations', () => {
    const big = { ...NOTES, includes: [{ service: 'X', text: 'а'.repeat(5000) }] };
    const { text, used } = notesText(Array.from({ length: 40 }, () => row({ notes: big })), 'Europe/Kyiv');
    expect(used).toBeLessThan(40);
    expect(text.length).toBeLessThanOrEqual(DRAFT_INPUT_MAX_CHARS);
  });

  it('the instructions keep the agency\'s wording and invent nothing', () => {
    expect(DRAFT_INSTRUCTIONS).toContain("in the agency's own wording");
    expect(DRAFT_INSTRUCTIONS).toContain('Never invent a service, a price, a term or a reply.');
    // «Коротко» from how the agency described the service, never made up from its name.
    expect(DRAFT_INSTRUCTIONS).toContain('never from the name alone');
  });
});

describe('cleanDraft', () => {
  const out = (over: Partial<z.infer<typeof draftSchema>> = {}): z.infer<typeof draftSchema> => ({
    services: [
      {
        name: 'Ведення TikTok',
        aliases: ['тікток', 'тікток', 'тт'],
        prices: ['від 15 000 грн на місяць'],
        priceText: 'від 15 000 грн на місяць\n  Пакет «Старт»: 12 відео   — 15 000 грн\n\n\n\nОплата за курсом НБУ',
        summary: 'Ведемо TikTok під ключ: сценарії, зйомка, монтаж.',
        count: 14.6,
      },
      { name: 'Зйомка за день', aliases: [], prices: ['від 9 000 грн'], priceText: ' ', summary: ' ', count: 40 },
      { name: '  ', aliases: [], prices: [], priceText: '', summary: '', count: 1 },
    ],
    includes: [{ service: 'Ведення TikTok', text: '12 відео на місяць / сценарії / монтаж', count: 6 }],
    questions: [
      { text: 'Чим займається ваш бізнес?', label: 'Ніша', count: 9 },
      { text: '', label: 'Порожнє', count: 1 },
    ],
    declined: [{ what: 'Сайти', reply: 'Не робимо, але маємо партнерів', count: 3 }],
    call: { text: 'Дзвінок у Zoom на 20 хвилин з керівником', count: 5 },
    jobSeekerReply: { text: '', count: 0 },
    vendorReply: { text: 'Надішліть портфоліо на @taptap.jobs', count: 2 },
    notes: [{ text: 'Працюємо за договором', count: 7 }, { text: ' ', count: 1 }, { text: 'Мінімальний термін — 3 місяці', count: 40 }],
    tone: 'Пишемо на «ви», коротко й тепло.',
    examples: [
      { contact: 'А що входить?', agency: 'Сценарії, зйомка й монтаж' },
      { contact: 'Скільки?', agency: 'Від 15 000 грн' },
    ],
    ...over,
  });

  it('cleans, caps and orders what the model grouped, and keeps a list\'s lines', () => {
    const draft = cleanDraft(out(), 20, new Date('2026-12-06T10:00:00Z'));
    expect(draft.draftedAt).toBe('2026-12-06T10:00:00.000Z');
    expect(draft.conversations).toBe(20);
    // Counts are whole and never more than the conversations read; the most shown service first.
    expect(draft.services).toEqual([
      { name: 'Зйомка за день', aliases: [], prices: ['від 9 000 грн'], priceText: '', summary: '', count: 20 },
      {
        name: 'Ведення TikTok',
        aliases: ['тікток', 'тт'],
        prices: ['від 15 000 грн на місяць'],
        priceText: 'від 15 000 грн на місяць\nПакет «Старт»: 12 відео — 15 000 грн\nОплата за курсом НБУ',
        summary: 'Ведемо TikTok під ключ: сценарії, зйомка, монтаж.',
        count: 15,
      },
    ]);
    expect(draft.includes).toEqual([{ service: 'Ведення TikTok', text: '12 відео на місяць\nсценарії\nмонтаж', count: 6 }]);
    expect(draft.questions).toEqual([{ text: 'Чим займається ваш бізнес?', label: 'Ніша', count: 9 }]);
    expect(draft.call).toEqual({ text: 'Дзвінок у Zoom на 20 хвилин з керівником', count: 5 });
    expect(draft.jobSeekerReply).toBeNull();
    expect(draft.vendorReply).toEqual({ text: 'Надішліть портфоліо на [акаунт]', count: 2 });
    // Lines for the agency's notes, in the model's order, counts capped like the rest.
    expect(draft.notes).toEqual([
      { text: 'Працюємо за договором', count: 7 },
      { text: 'Мінімальний термін — 3 місяці', count: 20 },
    ]);
    expect(draft.tone).toBe('Пишемо на «ви», коротко й тепло.');
    // An example that names a price is wrong for the next client: dropped.
    expect(draft.examples).toEqual([{ contact: 'А що входить?', agency: 'Сценарії, зйомка й монтаж' }]);
  });

  it('an empty tone is none', () => {
    expect(cleanDraft(out({ tone: ' ' }), 3, new Date()).tone).toBeNull();
  });

  it('caps each text at the length of the setting it fills', () => {
    const long = (n: number) => 'а'.repeat(n);
    const draft = cleanDraft(
      out({
        questions: [{ text: long(250), label: long(60), count: 1 }],
        declined: [{ what: long(120), reply: long(450), count: 1 }],
        jobSeekerReply: { text: long(600), count: 1 },
        services: [{ name: 'Зйомка', aliases: [], prices: [], priceText: long(900), summary: long(500), count: 1 }],
      }),
      3,
      new Date(),
    );
    expect(draft.questions[0].text).toHaveLength(200);
    expect(draft.questions[0].label).toHaveLength(40);
    expect(draft.declined[0].what).toHaveLength(80);
    expect(draft.declined[0].reply).toHaveLength(400);
    expect(draft.jobSeekerReply!.text).toHaveLength(500);
    expect(draft.services[0].summary).toHaveLength(400);
    expect(draft.services[0].priceText).toHaveLength(800);
  });
});

describe('hasDraftItem', () => {
  const draft = cleanDraft(
    {
      services: [{ name: 'Зйомка', aliases: [], prices: [], priceText: '', summary: '', count: 1 }],
      includes: [],
      questions: [{ text: 'Яка ніша?', label: 'Ніша', count: 1 }],
      declined: [],
      call: { text: '', count: 0 },
      jobSeekerReply: { text: '', count: 0 },
      vendorReply: { text: 'Надішліть прайс', count: 1 },
      notes: [],
      tone: 'Коротко',
      examples: [],
    },
    1,
    new Date(),
  );

  it('names a list item by its place and a single block by its name', () => {
    expect(hasDraftItem(draft, 'services:0')).toBe(true);
    expect(hasDraftItem(draft, 'questions:0')).toBe(true);
    expect(hasDraftItem(draft, 'vendorReply')).toBe(true);
    expect(hasDraftItem(draft, 'tone')).toBe(true);
  });

  it('an item the draft lacks, or a name it never uses, is no item', () => {
    expect(hasDraftItem(draft, 'services:1')).toBe(false);
    expect(hasDraftItem(draft, 'includes:0')).toBe(false);
    expect(hasDraftItem(draft, 'call')).toBe(false);
    expect(hasDraftItem(draft, 'jobSeekerReply')).toBe(false);
    expect(hasDraftItem(draft, 'cities:0')).toBe(false);
    expect(hasDraftItem(draft, 'services:0;drop')).toBe(false);
  });
});
