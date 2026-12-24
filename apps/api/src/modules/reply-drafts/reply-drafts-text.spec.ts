import {
  asksToRemember,
  cardButtons,
  cardText,
  clockTime,
  cutMessage,
  extraLines,
  feedbackAnswer,
  MAX_REWORKS,
  sinceLabel,
  type DraftCopy,
} from './reply-drafts-text';

const LINK = 'https://platform.directmate.app/conversations/c1';
const DRAFT: DraftCopy = {
  contact: { fullName: 'Олена', username: 'olena.cafe' },
  contactWords: 'Скільки коштує ведення тіктоку?\n\nІ які терміни?',
  reply: 'Вітаю! Вартість залежить від задачі.\nРозкажіть, будь ласка, про ваш бізнес.',
  extras: ['Разом із відповіддю команда отримає заявку.'],
  round: 0,
};

describe('the draft card', () => {
  it('shows who wrote, what they wrote, the reply, what goes with it, how to change it, and the link', () => {
    expect(cardText(DRAFT, { is: 'pending' }, LINK)).toBe(
      [
        '📝 Чернетка відповіді · Олена @olena.cafe',
        '',
        'Клієнт:',
        '«Скільки коштує ведення тіктоку?\nІ які терміни?»',
        '',
        'AI-агент відповість:',
        '«Вітаю! Вартість залежить від задачі.\nРозкажіть, будь ласка, про ваш бізнес.»',
        '',
        'Разом із відповіддю команда отримає заявку.',
        '',
        'Щоб змінити, натисніть «Переробити» або дайте відповідь на це повідомлення.',
        LINK,
      ].join('\n'),
    );
  });

  it('numbers a rework, and leaves out what there is none of', () => {
    const text = cardText({ ...DRAFT, contactWords: '  ', extras: [], round: 2, contact: { fullName: null, username: null } }, { is: 'pending' }, null);
    expect(text.startsWith('📝 Чернетка відповіді, варіант 3 · контакт без імені\n\nAI-агент відповість:')).toBe(true);
    expect(text).not.toContain('Клієнт:');
    expect(text.endsWith('Щоб змінити, натисніть «Переробити» або дайте відповідь на це повідомлення.')).toBe(true);
  });

  it('never calls the AI agent a bot', () => {
    expect(cardText(DRAFT, { is: 'pending' }, LINK)).not.toMatch(/бот/i);
  });

  it('says where the draft is in its last line before the link', () => {
    const last = (state: Parameters<typeof cardText>[1]) => cardText(DRAFT, state, LINK).split('\n').slice(-2)[0];
    expect(last({ is: 'approved', by: 'Оля', at: '14:32' })).toBe('✅ Схвалено (Оля) · надішлю о 14:32');
    expect(last({ is: 'approved', by: null, at: null })).toBe('✅ Схвалено · надсилаю');
    expect(last({ is: 'sent', by: 'Оля', at: '14:32' })).toBe('✅ Надіслано о 14:32 · схвалено: Оля');
    expect(last({ is: 'rework', by: 'Оля', feedback: 'коротше,\nі без ціни' })).toBe('✏️ Переробляю за відгуком (Оля): «коротше, і без ціни»');
    expect(last({ is: 'replaced' })).toBe('✏️ Замінено новою чернеткою ↓');
    expect(last({ is: 'reworked', into: 'question' })).toContain('запитав команду');
    expect(last({ is: 'reworked', into: 'handoff' })).toContain('передав розмову менеджеру');
    expect(last({ is: 'reworked', into: 'silence' })).toBe('✏️ Після відгуку AI-агент нічого не надсилає клієнту.');
    expect(last({ is: 'skipped', by: 'Макс' })).toBe('🚫 Не надіслано (Макс). AI-агент відповість, коли клієнт напише знову.');
    expect(last({ is: 'stale', reason: 'contact_wrote' })).toBe('↩️ Клієнт написав ще: готую нову чернетку.');
    expect(last({ is: 'stale', reason: 'team_answered' })).toContain('Команда відповіла на питання AI-агента');
    expect(last({ is: 'cancelled', reason: 'manager' })).toBe('👤 Менеджер відповів у Direct: чернетку скасовано.');
    expect(last({ is: 'cancelled', reason: 'paused' })).toBe('⏸ AI-агент на паузі: не надіслано.');
    expect(last({ is: 'cancelled', reason: 'mode' })).toBe('ℹ️ Режим роботи змінено: чернетку скасовано.');
    expect(last({ is: 'expired' })).toContain('минуло 24 години');
    expect(last({ is: 'failed' })).toBe('⚠️ Не вдалося надіслати. Напишіть клієнту в Direct.');
    expect(last({ is: 'partly' })).toBe('⏸ AI-агент на паузі: клієнт отримав лише частину цієї відповіді. Решту не надіслано.');
  });

  it('keeps all three buttons while it waits, «Не надсилати» until an approved reply goes, and none after', () => {
    const id = '11111111-1111-1111-1111-111111111111';
    expect(cardButtons(id, { is: 'pending' })).toEqual([
      [
        { text: '✅ Надіслати', data: `rd:a:${id}` },
        { text: '✏️ Переробити', data: `rd:r:${id}` },
      ],
      [{ text: '🚫 Не надсилати', data: `rd:x:${id}` }],
    ]);
    expect(cardButtons(id, { is: 'approved', by: null, at: '14:32' })).toEqual([[{ text: '🚫 Не надсилати', data: `rd:x:${id}` }]]);
    expect(cardButtons(id, { is: 'approved', by: null, at: null })).toBeUndefined();
    expect(cardButtons(id, { is: 'sent', by: null, at: '14:32' })).toBeUndefined();
    // Telegram refuses callback data over 64 bytes.
    expect(Buffer.byteLength(`rd:a:${id}`)).toBeLessThanOrEqual(64);
  });
});

describe('what goes with a reply', () => {
  it('lists it in the order it happens, one line each', () => {
    expect(
      extraLines({
        welcomeLine: true,
        serviceTexts: ['Що входить у TikTok:\n— 12 відео'],
        lead: true,
        leadUpdate: true,
        teamNote: 'Клієнт погодив монтаж.',
        answers: [3, 7],
      }),
    ).toEqual([
      'У відповіді: те, що команда відповіла на питання №3, №7.',
      'Перед відповіддю піде вітальний рядок.',
      'Окремим повідомленням: «Що входить у TikTok:» і далі за списком.',
      'Разом із відповіддю команда отримає заявку.',
      'Картку заявки вже оновлено тим, що додав контакт.',
      'Разом із відповіддю команда отримає повідомлення: «Клієнт погодив монтаж.».',
    ]);
    expect(extraLines({ welcomeLine: false, serviceTexts: [], lead: false, leadUpdate: false, teamNote: null, answers: [] })).toEqual([]);
  });
});

describe('small things', () => {
  it("formats the send time in the store's timezone, falling back to Kyiv for a zone it doesn't know", () => {
    const at = new Date('2026-12-10T12:32:00Z');
    expect(clockTime(at, 'Europe/Kyiv')).toBe('14:32');
    expect(clockTime(at, 'Europe/London')).toBe('12:32');
    expect(clockTime(at, 'Nowhere/Else')).toBe('14:32');
  });

  it('cuts a card under the Telegram limit, and names the variant in the rework limit', () => {
    expect(cutMessage('я'.repeat(5000)).length).toBeLessThan(4096);
    expect(feedbackAnswer.limit).toContain(`варіант ${MAX_REWORKS + 1}`);
  });
});

describe('feedback the team asks to remember', () => {
  it('tells «remember it» feedback from feedback about this reply', () => {
    for (const text of [
      "давай без питань по стратегії, чи можеш запам'ятати це, щоб більше такого не задавати",
      'Запамʼятай: завжди на «ви»',
      'для всіх клієнтів пиши коротше',
      'надалі не пропонуй дзвінок',
    ]) {
      expect(asksToRemember(text)).toBe(true);
    }
    for (const text of ['коротше', 'без ціни', 'запропонуй дзвінок', 'напиши: «Вітаємо! Розкажіть про ваш бізнес»']) {
      expect(asksToRemember(text)).toBe(false);
    }
  });

  it('says the agent keeps it for this conversation, and where the owner changes it for every one', () => {
    const answer = feedbackAnswer.rememberHere('https://platform.directmate.app/settings');
    expect(answer.split('\n')).toEqual([
      feedbackAnswer.accepted,
      "Для всіх розмов сам не запам'ятовую: змініть це в налаштуваннях AI-агента. Питання клієнтам у розділі «Розмова», тон і нотатки в «Знання й тон».",
      'https://platform.directmate.app/settings/conversation',
    ]);
    expect(feedbackAnswer.rememberHere(null).split('\n')).toHaveLength(2);
  });
});

describe('a reminder held for approval (stage 7)', () => {
  const REMINDER: DraftCopy = {
    contact: { fullName: 'Олена', username: 'olena.cafe' },
    contactWords: '',
    reply: 'Олено, підкажіть, будь ласка, для якої ніші плануєте ролики?',
    extras: [],
    round: 0,
    quietSince: '14:02',
  };

  it('says it is a reminder and since when the contact is quiet, instead of their words', () => {
    expect(cardText(REMINDER, { is: 'pending' }, LINK)).toBe(
      [
        '🔔 Нагадування · Олена @olena.cafe',
        '',
        'Клієнт не відповідає з 14:02.',
        '',
        'AI-агент нагадає:',
        '«Олено, підкажіть, будь ласка, для якої ніші плануєте ролики?»',
        '',
        'Щоб змінити, натисніть «Переробити» або дайте відповідь на це повідомлення.',
        LINK,
      ].join('\n'),
    );
    expect(cardText({ ...REMINDER, round: 1 }, { is: 'sent', by: 'Оля', at: '18:15' }, null)).toBe(
      ['🔔 Нагадування, варіант 2 · Олена @olena.cafe', '', 'Клієнт не відповідає з 14:02.', '', 'AI-агент нагадає:', `«${REMINDER.reply}»`, '', '✅ Надіслано о 18:15 · схвалено: Оля'].join('\n'),
    );
  });

  it('names the time alone for today, and the day before it otherwise, in the store timezone', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    expect(sinceLabel(new Date('2026-12-14T08:02:00Z'), 'Europe/Kyiv', now)).toBe('10:02');
    expect(sinceLabel(new Date('2026-12-13T20:30:00Z'), 'Europe/Kyiv', now)).toBe('13 грудня, 22:30');
    // 23:30 UTC on the 13th is already the 14th in Kyiv.
    expect(sinceLabel(new Date('2026-12-13T23:30:00Z'), 'Europe/Kyiv', now)).toBe('01:30');
    expect(sinceLabel(new Date('2026-12-14T08:02:00Z'), 'Mars/Olympus', now)).toBe('10:02');
  });
});
