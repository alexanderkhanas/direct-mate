// The demo-agency tenant's content: an invented SMM and video agency. Its name, services, prices and texts are
// made up for the simulator and the test chat; nothing here comes from a real agency. Links point at example.com.

/** Shown to contacts by the welcome line; the tenant's name carries «(demo)». */
export const DEMO_AGENCY_NAME = 'Пробний кадр (demo)';

/** `flow_config.agency` (parsed by `parseAgencyConfig`; the builder refuses an invalid one). */
export const DEMO_AGENCY_CONFIG = {
  services: [
    {
      key: 'tiktok',
      title: 'Ведення TikTok',
      aliases: ['тікток', 'тік-ток', 'тт', 'tiktok', 'ведення тіктоку'],
      prices: [{ amount: 18000, currency: 'UAH', from: true, unit: 'на місяць' }],
      summary: 'Сценарії, дві зйомки на місяць, монтаж, публікації за графіком і щомісячний звіт.',
      packages: [
        { title: 'Старт', prices: [{ amount: 18000, currency: 'UAH', unit: 'на місяць' }], includes: '12 відео на місяць' },
        { title: 'Ріст', prices: [{ amount: 26000, currency: 'UAH', unit: 'на місяць' }], includes: '20 відео на місяць' },
      ],
      includesText: [
        'Що входить у ведення TikTok:',
        '1. Аналіз ніші й конкурентів на старті.',
        '2. Контент-план на місяць і сценарії до кожного відео.',
        '3. Дві зйомки на місяць у Києві, до 4 годин кожна.',
        '4. Монтаж, субтитри й обкладинки.',
        '5. Публікації за графіком і добір трендових звуків.',
        '6. Відповіді на коментарі в робочі дні.',
        '7. Щомісячний звіт: охоплення, перегляди, підписники.',
        '8. Зустріч із продюсером раз на місяць.',
      ].join('\n'),
    },
    {
      key: 'instagram',
      title: 'Ведення Instagram',
      aliases: ['інстаграм', 'інста', 'рілси', 'reels', 'ведення сторінки', 'ведення інстаграму'],
      prices: [{ amount: 16000, currency: 'UAH', from: true, unit: 'на місяць' }],
      summary: 'Reels і сторіз, контент-план, одна зйомка на місяць, монтаж і публікації.',
      includesText: [
        'Що входить у ведення Instagram:',
        '1. Контент-план на місяць.',
        '2. 8–10 Reels і щоденні сторіз.',
        '3. Одна зйомка на місяць у Києві.',
        '4. Монтаж і дизайн обкладинок.',
        '5. Тексти до публікацій.',
        '6. Публікації за графіком.',
        '7. Щомісячний звіт і план на наступний місяць.',
      ].join('\n'),
    },
    {
      key: 'shoot_day',
      title: 'Зйомка за один день',
      aliases: ['одна зйомка', 'контент-день', 'зйомка рілсів', 'разова зйомка'],
      prices: [{ amount: 9000, currency: 'UAH', from: true, unit: 'за день' }],
      summary: 'До 8 коротких відео за один знімальний день: сценарії, зйомка, монтаж.',
      includesText: [
        'Що входить у зйомку за один день:',
        '1. Бриф і сценарії до 8 відео.',
        '2. До 6 годин зйомки на вашій локації в Києві.',
        '3. Оператор і світло.',
        '4. Монтаж і субтитри до 8 відео.',
        '5. Одне коло правок.',
      ].join('\n'),
    },
    {
      key: 'consultation',
      title: 'Консультація зі стратегії',
      aliases: ['консультація', 'розбір акаунта', 'аудит акаунта', 'аудит'],
      prices: [{ amount: 2500, currency: 'UAH', unit: 'за 60 хв' }],
      summary: 'Онлайн-розбір вашої сторінки і план дій на місяць, 60 хвилин.',
    },
    {
      key: 'strategy',
      title: 'Контент-стратегія на 3 місяці',
      aliases: ['стратегія', 'контент-стратегія', 'контент-план'],
      prices: [{ amount: 12000, currency: 'UAH', from: true }],
      summary: 'Аналіз ніші, позиціонування, рубрики і контент-план на три місяці, без зйомки.',
    },
    {
      key: 'brand_video',
      title: 'Рекламний ролик під ключ',
      aliases: ['рекламний ролик', 'рекламне відео', 'промо-відео', 'ролик'],
      prices: [{ amount: 800, currency: 'USD', from: true }],
      summary: 'Ідея, сценарій, зйомка і монтаж одного рекламного ролика до 60 секунд.',
    },
  ],
  notOffered: [
    {
      what: 'Сайти і лендинги',
      reply: 'Сайти ми не робимо.',
      referral: { name: 'Студія «Вебкрок» (demo)', url: 'https://example.com/webkrok' },
    },
    { what: 'Особисті блоги', reply: 'Ми працюємо тільки з бізнесами, особисті блоги не ведемо.' },
    { what: 'Лише монтаж без зйомки', reply: 'Окремо монтаж не беремо: знімаємо і монтуємо самі.' },
    { what: 'Зйомки поза Києвом', reply: 'Знімаємо в Києві; для інших міст можемо провести консультацію онлайн.' },
  ],
  cities: ['Київ'],
  qualification: [
    { key: 'niche', label: 'Ніша і сторінка', ask: 'Чим займається ваш бізнес і яке посилання на сторінку?', required: true },
    { key: 'account', label: 'Акаунт зараз', ask: 'Ведете акаунт зараз чи стартуємо з нуля?', required: false },
    { key: 'goal', label: 'Мета', ask: 'Яка головна мета: продажі, впізнаваність чи найм?', required: true },
    { key: 'audience', label: 'Аудиторія', ask: 'Хто ваші клієнти?', required: false },
    { key: 'on_camera', label: 'Хто в кадрі', ask: 'Хто буде в кадрі: ви, команда чи актори?', required: false },
    { key: 'volume', label: 'Відео на місяць', ask: 'Скільки відео на місяць хочете?', required: false },
    { key: 'budget', label: 'Бюджет', ask: 'На який бюджет на місяць орієнтуєтесь?', required: true },
    { key: 'city', label: 'Місто зйомки', ask: 'У якому місті знімаємо?', required: false },
  ],
  call: { with: 'продюсер агенції', minutes: 20 },
  hiring: {
    formUrl: 'https://example.com/demo-agency/team-form',
    reply: 'Дякуємо, що хочете до нас! Анкети збираємо через форму, щоб команда нічого не загубила.',
  },
  vendor: {
    reply: 'Дякуємо за пропозицію! Надішліть, будь ласка, посилання на портфоліо — команда перегляне і напише, якщо буде запит.',
  },
  campaigns: [
    {
      keywords: ['СТАРТ'],
      instruction: 'Акція з нашого рілсу: консультація зі стратегії за 1 500 грн замість 2 500 грн до кінця місяця.',
    },
  ],
  links: [
    { key: 'cases', title: 'Кейси', url: 'https://example.com/demo-agency/cases' },
    { key: 'reels', title: 'Приклади рілсів', url: 'https://example.com/demo-agency/reels' },
  ],
  // Who the agent never answers (the team and actors; a username, or a profile link as pasted), and one considered
  // reply to a burst. Invented handles.
  engagement: {
    neverAnswer: ['@kadr_team_demo', 'https://www.instagram.com/kadr_actor_demo/'],
    replyDelaySeconds: 45,
  },
};

/** Store notes: free-text facts the services sheet doesn't hold. */
export const DEMO_AGENCY_NOTES = [
  'Агенція працює з 2019 року з малим і середнім бізнесом: кавʼярні, салони, магазини, клініки, освітні проєкти.',
  'Знімаємо в Києві, консультації проводимо онлайн.',
  'Оплата: 50% на початку місяця, решта до 15 числа. Працюємо за договором із ФОП.',
  'Мінімальний термін ведення — 3 місяці.',
  'Перший дзвінок із продюсером безкоштовний: 20 хвилин у Telegram або Zoom.',
  'Перші результати оцінюємо після першого місяця. Кількість підписників чи продажів не гарантуємо.',
].join('\n');

/** The AI disclosure, sent before the agent's first reply to a contact. */
export const DEMO_AGENCY_WELCOME = 'Вітаю! Я AI-асистент агенції «Пробний кадр»: відповім на питання і передам ваш запит команді.';

/** Appended to every handoff; honest about when the team answers. */
export const DEMO_AGENCY_HANDOFF = 'Передаю розмову команді — вам напишуть тут у робочі години (Пн–Пт, 10:00–19:00).';

export const DEMO_AGENCY_TENANT_SETTINGS = {
  brandTonePrompt: 'Пишемо по-дружньому і на «ви», коротко, без канцеляриту. Емодзі — рідко і доречно.',
  supportedLanguages: ['uk'],
  businessHours: { mon_fri: '10:00-19:00', sat: 'closed', sun: 'closed' },
  /** The scrub is on, so `npm run pd:scrub -- --tenant demo-agency --dry` counts what it would clear, briefs included. */
  personalDataScrubDays: 30,
};
