import { scrubAttachments, scrubText, type KnownPersonalData } from './scrub-text';
import type { MessageAttachment } from '../conversations/entities/message.entity';

const known: KnownPersonalData = { names: ['olena_k', 'Іваненко Олена'], phones: ['+380671234567'] };
const none: KnownPersonalData = { names: [], phones: [] };

describe('scrubText', () => {
  it.each([
    // The known phone however it is written, even without the operator's 0.
    ['Мій номер 67 123 45 67', 'Мій номер [телефон]'],
    ['+38 (067) 123-45-67', '[телефон]'],
    // The known name in either order and declined, then merged into one token.
    ['Олена Іваненко, Київ, відділення 25', "[ім'я], Київ, відділення [номер]"],
    ['Дякую, Олено!', 'Дякую!'],
    ['Мій інст @olena_k', "Мій інст [ім'я]"],
    // What the records don't know, by the patterns.
    ['Отримувач: Петренко Ігор, 050 111 22 33', "Отримувач: [ім'я], [телефон]"],
    ['пишіть на olena@gmail.com', 'пишіть на [email]'],
  ])('%s', (input, expected) => {
    expect(scrubText(input, known)).toBe(expected);
  });

  it.each(['Є чорна худі M? Ціна 1 200 грн', 'Доставка Новою Поштою, 1-2 дні', 'Розмір 42-44, зріст 175'])(
    'leaves %s',
    (text) => {
      expect(scrubText(text, known)).toBe(text);
    },
  );

  it('runs again without changing anything', () => {
    const once = scrubText('Олена Іваненко, 0671234567, вул. Шевченка 12, кв. 5', known);
    expect(scrubText(once, known)).toBe(once);
    expect(scrubText(once, none)).toBe(once);
  });
});

describe('scrubAttachments', () => {
  const prefix = '/uploads/customer-media/t1/';
  const at = '2026-12-05T03:30:00.000Z';

  it('scrubs transcripts and quotes, and drops our copies of the customer’s own files', () => {
    const attachments: MessageAttachment[] = [
      { type: 'customer_audio', mediaId: 'a', url: `${prefix}voice.mp3`, transcript: 'Іваненко Олена, 0671234567', seconds: 4 },
      { type: 'customer_photo', mediaId: 'b', url: `${prefix}photo.jpg` },
      { type: 'quoted_message', mediaId: 'c', quotedText: 'Мій номер 067 123 45 67' },
      { type: 'story_reply', mediaId: 'd', url: '/uploads/content-media/t1/story.jpg' },
      // Another store's folder is never this store's to delete.
      { type: 'customer_photo', mediaId: 'e', url: '/uploads/customer-media/t2/photo.jpg' },
    ];
    const result = scrubAttachments(attachments, known, prefix, at);
    expect(result.changed).toBe(true);
    expect(result.files).toEqual([`${prefix}voice.mp3`, `${prefix}photo.jpg`]);
    expect(result.attachments).toEqual([
      { type: 'customer_audio', mediaId: 'a', transcript: "[ім'я], [телефон]", seconds: 4, removedAt: at },
      { type: 'customer_photo', mediaId: 'b', removedAt: at },
      { type: 'quoted_message', mediaId: 'c', quotedText: 'Мій номер [телефон]' },
      { type: 'story_reply', mediaId: 'd', url: '/uploads/content-media/t1/story.jpg' },
      { type: 'customer_photo', mediaId: 'e', url: '/uploads/customer-media/t2/photo.jpg' },
    ]);
    // The original is left as it was.
    expect(attachments[1].url).toBe(`${prefix}photo.jpg`);
  });

  it('reports nothing changed when there is nothing to take out', () => {
    const attachments: MessageAttachment[] = [{ type: 'story_reply', mediaId: 'd', url: '/uploads/content-media/t1/story.jpg' }];
    expect(scrubAttachments(attachments, known, prefix, at)).toEqual({ attachments, files: [], changed: false });
    expect(scrubAttachments(null, known, prefix, at)).toEqual({ attachments: null, files: [], changed: false });
  });
});
