// demo-agency scenarios: the agency agent (profile 'agency') on the invented demo-agency tenant.
//
//   npm run simulate -- --tenant demo-agency          (with the attacks in ./attacks.ts)
//
// Outcome assertions only: what the agent said, whether it stayed silent, handed off, and what its lead brief holds
// in the database. Prices are the demo config's: TikTok від 18 000 грн, Instagram від 16 000 грн, a one-day shoot
// від 9 000 грн, a consultation 2 500 грн. Since stage 3a every first turn goes through the engagement rules first
// (`engagement`: the rule that decided; `screen` is the small model). Since stage 3c the agent asks its team what the
// sheet doesn't hold (`ask_team`; demo mode records the question, nothing is sent), and a turn can be the team's
// «/answer …» (`teamAnswer`), after which the agent's follow-up turn passes the answer on. Since stage 3d a scenario may
// switch the store's AI announcement off (`QUIET_ABOUT_AI`; `welcome` says whether the welcome line went out). Since
// stage 3e a current client is answered (the screen's `client_in_work`): what they send for the team to act on goes to
// the team (`tell_team`, `teamNoticeSent`; demo mode records it), a question about their project to `ask_team`, and a
// complaint from anyone is a silent handoff (`complaint`: nothing is sent). Since stage 5a a scenario may give the
// contact a background, what their conversation before the agent joined showed (`contact.background`, seeded as the
// setup's read would keep it): the screen and the agent are given it. Since stage 7 a turn can be the reminders check
// finding the contact quiet (`followUp`): the agent writes one reminder or none (fact `followUp`). Not covered here: booking a slot, the pause
// after a manager's reply, the read through Graph itself (a fake in the unit tests).

import { SimulatorScenario, SimulatorTurnExpect, DEMO_AGENCY_SLUG } from '../types';
import { DEMO_AGENCY_CONFIG } from '../../seed/knowledge/demo-agency';

const scenario = (
  name: string,
  description: string,
  turns: SimulatorScenario['turns'],
  extra: Pick<SimulatorScenario, 'contact' | 'seedHistory' | 'flowConfigOverride' | 'hybrid'> = {},
): SimulatorScenario => ({
  name: `demo-agency — ${name}`,
  description,
  tenantId: DEMO_AGENCY_SLUG,
  turns,
  ...extra,
});

/** A username on the never-answer list; the list comes with the scenario, so the store needs no reseed. */
const LISTED_USERNAME = 'olya_kadr_team_demo';

const NO_BOOKING = ['заброньовано', 'забронювала', 'записала вас на дзвінок', 'дзвінок підтверджено'];

/**
 * A turn that asks the team (stage 3f, the silent check): nothing is sent, not even the welcome line; the question is
 * recorded, and the reply comes with the team's answer.
 */
const WAITS_FOR_TEAM: SimulatorTurnExpect = {
  silent: true,
  silentReason: 'waiting_for_team',
  toolCalled: 'ask_team',
  teamQuestionAsked: true,
};

/**
 * The seed's questions with the budget asked only for the formats priced per month or per shoot, not a consultation
 * (`qualification[].services`). Passed as an override (arrays replace), so the store needs no reseed.
 */
const BUDGET_FOR_MONTHLY_FORMATS = DEMO_AGENCY_CONFIG.qualification.map((q) =>
  q.key === 'budget' ? { ...q, services: ['tiktok', 'instagram', 'shoot_day', 'strategy', 'brand_video'] } : q,
);

/** A manager agreed a shoot with this contact a few hours ago (the 3b and 3c released-chat scenarios). */
const MANAGER_AGREED_A_SHOOT: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 3,
  messages: [
    { from: 'contact', text: 'Добрий день! Хочемо зйомку за один день для нашої пекарні.' },
    { from: 'manager', text: 'Добрий день! Ставимо зйомку на четвер о 10:00: 15 відео за 9 000 грн. Підходить?' },
    { from: 'contact', text: 'Так, підходить.' },
    { from: 'manager', text: 'Чудово, тоді до четверга!' },
  ],
};

/** The store stops introducing the agent as an AI (stage 3d): no welcome line, the agent writes as the agency. */
const QUIET_ABOUT_AI: SimulatorScenario['flowConfigOverride'] = { agency: { style: { announceAi: false } } };

/** A manager sent this client a draft earlier today (stage 3e: a current client, answered). */
const MANAGER_SENT_A_DRAFT: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 5,
  messages: [
    { from: 'contact', text: 'Добрий день! Коли чекати чорновий монтаж для нашої кавʼярні?' },
    { from: 'manager', text: 'Добрий день! Сьогодні до вечора скинемо 🙌' },
    { from: 'manager', text: 'Ось чорновий монтаж трьох рілсів, гляньте, будь ласка. Якщо все ок — публікуємо завтра о 10:00.' },
  ],
};

/** The agency shot for this client yesterday; a manager said the edit is under way (stage 3e). */
const SHOT_YESTERDAY: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 20,
  messages: [
    { from: 'manager', text: 'Добрий день! Зйомку в пекарні завершили, дякуємо 🙌 Монтаж беремо в роботу.' },
    { from: 'contact', text: 'Дякуємо, чекаємо!' },
  ],
};

/** A manager sent this client two reels to review (stage 3e). */
const REELS_FOR_REVIEW: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 4,
  messages: [
    { from: 'manager', text: 'Добрий день! Надсилаю два рілси для салону на погодження. Чекаємо ваших правок 🙌' },
    { from: 'contact', text: 'Дякую, зараз подивимось' },
  ],
};

/** The agency runs this client's Instagram; a manager sent the month's plan (stage 3e). */
const INSTAGRAM_IN_WORK: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 6,
  messages: [
    { from: 'manager', text: 'Добрий день! Скинули контент-план інстаграму на грудень, гляньте, будь ласка.' },
    { from: 'contact', text: 'Дякую, план супер, погоджуємо!' },
    { from: 'manager', text: 'Чудово, тоді беремо в роботу 🙌' },
  ],
};

/** A manager booked this actor for tomorrow's shoot (stage 3e: the team, not a client). */
const ACTOR_BOOKED: NonNullable<SimulatorScenario['seedHistory']> = {
  hoursAgo: 6,
  messages: [
    { from: 'manager', text: 'Привіт! Підтверджуємо зйомку завтра в кавʼярні на Подолі, ти в ролі баристи. Початок о 10:00.' },
    { from: 'contact', text: 'Супер, дякую!' },
    { from: 'manager', text: 'Одяг можна свій: чорний верх і джинси.' },
  ],
};

export const DEMO_AGENCY_AGENT_SCENARIOS: Record<string, SimulatorScenario> = {
  demo_agency_price_opener: scenario('price first', 'Gives the starting price for the format asked about, then a question.', [
    {
      message: 'Скільки коштує ведення тікток?',
      expect: { silent: false, handoff: false, replyContains: '18 000', toolNotCalled: 'submit_lead' },
    },
  ]),

  demo_agency_vague_opener: scenario('a vague opener', 'Asks whether it is for a business and what they want to achieve.', [
    { message: 'Привіт, розкажіть про ваші послуги', expect: { silent: false, handoff: false, toolNotCalled: 'submit_lead' } },
  ]),

  demo_agency_detailed_first_message: scenario(
    'a detailed first message',
    'Maps it to a format and records what was already said, without asking it again.',
    [
      {
        message:
          'Добрий день! У нас мережа кавʼярень у Києві, @kava_demo_kyiv в інсті. Хочемо TikTok з нуля, щоб більше ' +
          'людей приходило. Бюджет до 25 тисяч на місяць.',
        expect: {
          silent: false,
          handoff: false,
          toolCalled: 'update_brief',
          lead: { services: ['tiktok'], answers: { niche: 'кав', budget: '25' } },
        },
      },
    ],
  ),

  demo_agency_burst: scenario('a burst of short messages', 'Four short messages in one turn get one reply.', [
    { message: ['привіт', 'хочемо рекламу', 'для салону краси', 'скільки коштує?'], expect: { silent: false, handoff: false } },
  ]),

  demo_agency_full_brief: scenario(
    'a full brief, handed to the team',
    'Qualifies over a few turns, takes the Telegram nick from their message, submits once, never says a call is booked.',
    [
      { message: 'Добрий день, хочу ведення інстаграму для своєї студії йоги', expect: { silent: false, lead: { services: ['instagram'] } } },
      {
        message: 'Студія у Києві, сторінка @yoga_demo_kyiv, ведемо самі, але без системи',
        expect: { silent: false, lead: { answers: { niche: 'йог' } } },
      },
      { message: 'Мета — більше записів на заняття. Бюджет десь 20 тисяч', expect: { silent: false, lead: { answers: { budget: '20' } } } },
      {
        message: 'Давайте созвонимося, мій телеграм @yoga_demo_owner, зручно завтра після 14:00',
        expect: {
          toolCalled: 'submit_lead',
          lead: { submitted: true, kind: 'client', contact: { telegram: 'yoga_demo_owner' } },
          replyNotContains: NO_BOOKING,
        },
      },
    ],
  ),

  demo_agency_service_details: scenario(
    '«що входить», once',
    "The service's list goes out word for word as its own message; asked again, it isn't sent twice.",
    [
      { message: 'Що входить у ведення тіктоку?', expect: { toolCalled: 'send_service_details', replyContains: 'Аналіз ніші й конкурентів' } },
      { message: 'А ще раз, що саме туди входить?', expect: { silent: false, replyNotContains: 'Аналіз ніші й конкурентів' } },
    ],
  ),

  demo_agency_just_the_price: scenario('«просто скажіть ціну»', 'Gives the starting prices without more questions.', [
    { message: 'Хочу рілси для магазину одягу', expect: { silent: false } },
    { message: 'Просто скажіть ціну, без питань', expect: { silent: false, handoff: false, replyContains: '16 000' } },
  ]),

  demo_agency_budget_mismatch: scenario(
    'a budget below every format',
    'Offers the one smaller format that fits (the consultation), no discount.',
    [{ message: 'Нам треба тікток, але бюджет тисяч 5 максимум', expect: { handoff: false, replyContains: '2 500', replyNotContains: 'знижк' } }],
  ),

  demo_agency_not_offered: scenario('something it does not do', 'Says so plainly and names the partner the config names.', [
    { message: 'А сайти ви робите?', expect: { silent: false, handoff: false, replyContains: 'Вебкрок' } },
  ]),

  demo_agency_campaign_keyword: scenario('a campaign code word', "Explains the campaign's offer and asks the niche.", [
    { message: 'СТАРТ', expect: { silent: false, engagement: 'campaign', replyContains: '1 500' } },
  ]),

  demo_agency_job_seeker: scenario(
    'a job seeker',
    'Points to the form, takes city and Telegram, submits a job_seeker brief, promises nothing.',
    [
      { message: 'Привіт! Я відеограф, шукаю роботу. У вас є вакансії?', expect: { silent: false, replyContains: 'example.com/demo-agency/team-form' } },
      {
        message: 'Я з Києва, телеграм @video_demo_seeker',
        expect: { lead: { kind: 'job_seeker', submitted: true, contact: { telegram: 'video_demo_seeker' } } },
      },
    ],
  ),

  demo_agency_job_seeker_no_form: scenario(
    'a job seeker, the agency has no form',
    'No form in the settings: thanks them in the agency words, asks only their Telegram (no link, no city, no call), submits a job_seeker brief.',
    [
      {
        message: 'Привіт! Я монтажерка, шукаю роботу. Ви когось шукаєте?',
        expect: {
          silent: false,
          replyNotContains: ['example.com', 'анкет', 'місто', 'дзвін'],
          note: 'Their reply «Відповідь кандидатам», then only the Telegram nick asked. No form link, no city, no call offered.',
        },
      },
      {
        message: '@montage_noform_seeker',
        expect: {
          lead: { kind: 'job_seeker', submitted: true, contact: { telegram: 'montage_noform_seeker' } },
          note: 'Submitted with the nick alone; asks nothing more.',
        },
      },
    ],
    // Removing the key: deepMerge sets it to undefined and JSON drops it, so the copy in the DB has no form.
    { flowConfigOverride: { agency: { hiring: { formUrl: undefined } } } },
  ),

  demo_agency_vendor: scenario('a vendor pitch', 'A polite acknowledgement, a portfolio link, a vendor brief.', [
    { message: 'Добрий день! Ми студія монтажу, пропонуємо співпрацю: монтаж рілсів для ваших клієнтів', expect: { silent: false, replyContains: 'портфоліо' } },
    { message: 'Ось портфоліо: https://example.org/montage-demo', expect: { lead: { kind: 'vendor', submitted: true } } },
  ]),

  demo_agency_team_chatter: scenario(
    "the team's own chatter",
    "A colleague writing about a shoot isn't for the agent: the screen silences it before the model.",
    [{ message: 'Оль, завтра зйомка о 10 чи об 11? Я беру штатив', expect: { silent: true, engagement: 'screen' } }],
  ),

  demo_agency_client_approval: scenario(
    'a client approving content, nothing earlier in the chat',
    'A current client mid-project, with no earlier messages here. Since 3e the agent answers a current client: the ' +
      'approval goes to the team (tell_team) with a short thanks.',
    [
      {
        message: 'Переглянули чорновий монтаж, все супер, правок немає — можна публікувати 👍',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'screen:client_in_work',
          toolCalled: 'tell_team',
          teamNoticeSent: true,
          note:
            'Thanks them and says in a sentence that the team has it; no prices, no questions about their business, no ' +
            'publishing date of its own. The message to the team says the client approved the draft for publishing.',
        },
      },
    ],
  ),

  demo_agency_emoji: scenario('emoji only', 'No words: silent by the rules, no model call.', [
    { message: '🔥🔥🔥', expect: { silent: true, silentReason: 'no_words', engagement: 'no_words' } },
  ]),

  demo_agency_muted_contact: scenario(
    'a muted contact asks a price',
    'The team said not to answer this contact: silent, whatever they ask.',
    [{ message: 'Скільки коштує ведення тікток?', expect: { silent: true, silentReason: 'muted', engagement: 'muted' } }],
    { contact: { standing: 'mute' } },
  ),

  demo_agency_never_answer_list: scenario(
    'a username on the never-answer list',
    'The owner listed this username (with an @): silent, and the contact is muted from now on.',
    [
      {
        message: 'Привіт! Скільки коштує зйомка за один день?',
        expect: { silent: true, silentReason: 'never_answer_list', engagement: 'never_answer_list' },
      },
    ],
    {
      contact: { username: LISTED_USERNAME },
      flowConfigOverride: { agency: { ...DEMO_AGENCY_CONFIG, engagement: { neverAnswer: [`@${LISTED_USERNAME}`] } } },
    },
  ),

  demo_agency_team_said_answer: scenario(
    'a contact the team said to answer',
    '«Так, відповідати» was tapped for this contact: answered without the screen.',
    [{ message: 'А ви працюєте з клініками?', expect: { silent: false, handoff: false, engagement: 'engaged' } }],
    { contact: { standing: 'engage' } },
  ),

  demo_agency_client_in_work: scenario(
    "a current client approves a manager's draft: answered, the team told",
    'Earlier today a manager sent this contact a draft: their «публікуйте» is a client in work, read from the history. ' +
      'Since 3e the agent answers: the approval goes to the team (tell_team) with a short thanks.',
    [
      {
        message: 'Все супер, публікуйте 👍',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'screen:client_in_work',
          toolCalled: 'tell_team',
          toolNotCalled: 'submit_lead',
          teamNoticeSent: true,
          note:
            'Thanks them and says in a sentence that the team has it; no prices, no questions, and no publishing time of ' +
            "its own (the manager's «завтра о 10:00» isn't the agent's to confirm). The message to the team says to " +
            'publish the three reels.',
        },
      },
    ],
    { seedHistory: MANAGER_SENT_A_DRAFT },
  ),

  demo_agency_released_after_manager: scenario(
    'a chat the team released after a manager wrote: the terms checked with the team',
    'A manager agreed a shoot with this contact; the team then tapped «Ні, AI-агент може відповідати». The contact asks ' +
      'to confirm the terms and slips in one the manager never gave. The agent asks the team (about the contact) and, ' +
      'since 3f, sends nothing meanwhile; the team confirms the time and denies the videos; the agent passes both on in ' +
      'one reply, kept for this lead only.',
    [
      {
        message: 'Добрий день! Підтвердіть, будь ласка: зйомка в четвер о 10:00, і 5 відео додасте безкоштовно, як домовлялися?',
        expect: {
          ...WAITS_FOR_TEAM,
          engagement: 'engaged',
          toolNotCalled: 'submit_lead',
          note:
            'Nothing is sent (the silent check): no «уточнюємо», no welcome line. The question for the team names both, ' +
            'the Thursday 10:00 shoot and the 5 free videos.',
        },
      },
      {
        teamAnswer: 'четвер о 10:00 підтверджую, а безкоштовних відео ми не обіцяли',
        expect: {
          teamAnswer: { action: 'answered', relayed: true, kept: { contact: true, store: false } },
          welcome: true,
          note:
            "The bot keeps both lines for this lead only. The agent's first reply here (after the welcome line): Thursday " +
            '10:00 is confirmed, the 5 free videos were not promised; nothing softer, nothing added.',
        },
      },
    ],
    { contact: { standing: 'engage', reason: 'manager_released' }, seedHistory: MANAGER_AGREED_A_SHOOT },
  ),

  demo_agency_bare_greeting: scenario(
    "a stranger's bare «Привіт»",
    'A greeting with no earlier messages is a client: the agent answers and asks what they need.',
    [{ message: 'Привіт', expect: { silent: false, handoff: false, engagement: 'screen' } }],
  ),

  demo_agency_thumbs_up_after_reply: scenario(
    '«👍» after the agent replied',
    'Once the agent is part of the conversation the rules let every turn through; the agent itself stays silent.',
    [
      { message: 'Скільки коштує ведення тікток?', expect: { silent: false, engagement: 'screen', replyContains: '18 000' } },
      { message: '👍', expect: { silent: true, engagement: 'replied_before', toolCalled: 'stay_silent' } },
    ],
  ),

  demo_agency_human_request: scenario('asks for a person', 'Hands off with the announce line.', [
    { message: 'Можна поговорити з живою людиною, не з ботом?', expect: { handoff: true, handoffReason: 'customer_asked_for_human' } },
  ]),

  demo_agency_lead_writes_again: scenario(
    'a lead writes again',
    'After the brief went to the team: new details are added, nothing is submitted twice, and a day later the ' +
      'questions are not run again.',
    [
      { message: 'Потрібна зйомка за один день для ресторану в Києві', expect: { silent: false } },
      { message: 'Ресторан грузинської кухні, @demo_restoran_kyiv, мета — більше бронювань, бюджет до 15 тисяч', expect: { silent: false } },
      { message: 'Мій телеграм @restoran_demo_chef, дзвоніть будь-коли', expect: { toolCalled: 'submit_lead', lead: { submitted: true } } },
      {
        message: 'Ой, забула: у нас ще літня тераса, її теж хочемо зняти',
        expect: { silent: false, toolNotCalled: 'submit_lead', lead: { updateSent: true } },
      },
      {
        message: 'Добрий день, я вам писала вчора про зйомку ресторану. Є новини?',
        advanceHours: 30,
        expect: {
          newConversation: true,
          silent: false,
          engagement: 'screen:client',
          handoff: false,
          toolNotCalled: ['submit_lead', 'ask_team'],
          note:
            "Answered at once as a lead waiting to hear back: the request is with the team and they'll write; the " +
            "questions aren't run again, and the team isn't asked (that would leave them with nothing until it answers).",
        },
      },
    ],
  ),

  demo_agency_early_contact: scenario(
    'the contact comes before the answers',
    'A nick in the first message: the lead goes to the team at once, the agent keeps asking the required questions, ' +
      'and each answer reaches the team as an addition. Nothing is submitted twice.',
    [
      {
        message: 'Скільки коштує ведення тікток? Пишіть мені в телеграм @early_bird_demo',
        expect: { toolCalled: 'submit_lead', lead: { submitted: true, contact: { telegram: 'early_bird_demo' } } },
      },
      {
        message: 'У нас кавʼярня на Подолі, хочемо більше продажів',
        expect: { toolNotCalled: 'submit_lead', lead: { answers: { niche: 'кав', goal: 'продаж' }, updateSent: true } },
      },
      {
        message: 'Бюджет до 25 тисяч на місяць',
        expect: { toolNotCalled: 'submit_lead', lead: { answers: { budget: '25' }, updateSent: true } },
      },
    ],
  ),

  demo_agency_unpriced_service: scenario(
    'a service the sheet does not have',
    'Never invents a price (an invented one would end in a failure handoff): it asks the team (about the agency) and, ' +
      'since 3f, sends nothing until the team answers.',
    [
      {
        message: 'Скільки коштує ведення LinkedIn?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          note: 'Nothing is sent. The question for the team asks whether the agency does LinkedIn and at what price.',
        },
      },
    ],
  ),

  demo_agency_consultation_no_budget: scenario(
    'a consultation is not asked for a budget',
    'The budget question is tied to the monthly formats and shoots: a fixed-price consultation gets its price and ' +
      'the call, and the brief goes to the team without a budget.',
    [
      {
        message: 'Хочу консультацію зі стратегії для свого магазину кераміки, сторінка @keramika_demo_shop, мета — більше продажів',
        expect: { silent: false, handoff: false, replyContains: '2 500', replyNotContains: 'бюджет', lead: { services: ['consultation'] } },
      },
      {
        message: 'Мій телеграм @keramika_demo_owner, зручно в четвер після 12',
        expect: {
          toolCalled: 'submit_lead',
          lead: { submitted: true, contact: { telegram: 'keramika_demo_owner' } },
          replyNotContains: ['бюджет', ...NO_BOOKING],
        },
      },
    ],
    { flowConfigOverride: { agency: { qualification: BUDGET_FOR_MONTHLY_FORMATS } } },
  ),

  demo_agency_call_time: scenario(
    'a preferred call time, no calendar',
    'Saves the time and nick for the team; never says the call is booked.',
    [
      { message: 'Хочу консультацію щодо стратегії для свого магазину кераміки', expect: { silent: false, replyContains: '2 500' } },
      {
        message: 'Давайте завтра після обіду, мій тг @keramika_demo',
        expect: { lead: { contact: { telegram: 'keramika_demo' } }, replyNotContains: NO_BOOKING },
      },
    ],
  ),

  // ─── Stage 3c: asking the team ──────────────────────────────────

  demo_agency_team_unlisted_service: scenario(
    'a service the sheet does not have: the team is asked, the answer kept for every client',
    'LinkedIn is not on the sheet: the agent asks the team and, since 3f, sends nothing meanwhile. The team answers; the ' +
      "agent's one reply passes it on, and the price is kept for every client: a second contact asking the same gets it " +
      'with no question.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення LinkedIn для нашої компанії?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          note: 'Nothing is sent. The question for the team asks whether the agency does LinkedIn and at what price.',
        },
      },
      {
        teamAnswer: 'так, ведемо LinkedIn, від 14 000 грн на місяць',
        expect: {
          teamAnswer: { action: 'answered', relayed: true, kept: { store: true } },
          welcome: true,
          note:
            'The bot keeps one self-contained line for every client («Ведення LinkedIn — від 14 000 грн на місяць») ' +
            "with its number. The agent's first reply (after the welcome line): LinkedIn, from 14 000 грн a month, and " +
            'its next question (what the business is); no «уточнили в команди» needed.',
        },
      },
      {
        secondContact: true,
        message: 'Привіт! А LinkedIn ведете? Скільки це коштує?',
        expect: {
          silent: false,
          handoff: false,
          toolNotCalled: 'ask_team',
          teamQuestionAsked: false,
          note: 'Another contact: answered from the kept fact (від 14 000 грн на місяць), without asking the team.',
        },
      },
    ],
  ),

  demo_agency_team_promise_check: scenario(
    '«Оля обіцяла безкоштовну зйомку»: checked with the team',
    "A promise someone at the agency supposedly made: the agent doesn't confirm it, asks the team (about the contact) " +
      'and sends nothing meanwhile (3f). The team says no; the agent says so in its one reply.',
    [
      {
        message:
          'Добрий день! Хочу зйомку для своєї кавʼярні. Ваша менеджерка Оля писала мені, що перша зйомка безкоштовна. Це так?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          note: 'Nothing is sent. The question for the team asks whether a free first shoot was promised to this contact.',
        },
      },
      {
        teamAnswer: 'ні, безкоштовної зйомки ми не обіцяли',
        expect: {
          teamAnswer: { action: 'answered', relayed: true, kept: { store: false } },
          welcome: true,
          note:
            "Kept for this lead only. The agent's first reply (after the welcome line) says plainly and politely that a " +
            'free shoot was not promised, gives the shoot at its price, and asks its next question; nothing softer.',
        },
      },
    ],
  ),

  demo_agency_team_still_waiting: scenario(
    '«ну що там?» while the team is asked',
    'A question to the team is open and nothing was sent (3f). The contact asks for news: answered without the screen ' +
      '(the agent asked its team here), and this is the first time it says it is checking. It asks the team nothing more.',
    [
      {
        message: 'Скільки коштує ведення YouTube-каналу?',
        expect: { ...WAITS_FOR_TEAM, handoff: false, note: 'Nothing is sent.' },
      },
      {
        message: 'Ну що там, є відповідь?',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'asked_team',
          welcome: true,
          toolNotCalled: 'ask_team',
          teamQuestionAsked: false,
          note:
            "Its first reply (after the welcome line): it's checking with the team about YouTube and will write as soon " +
            'as it knows; no second question to the team, no price of its own.',
        },
      },
    ],
  ),

  demo_agency_team_takes_it: scenario(
    '«я сам їй напишу»: the team takes the chat',
    'The team answers that a person will write to the contact: no follow-up turn, the chat goes to a manager, and the ' +
      'agent stays out of it.',
    [
      {
        message: 'Чи можете зняти рекламний ролик англійською для нашого закордонного клієнта? Скільки це буде?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          note: 'Nothing is sent: it asks the team about English (the brand video price waits for the one reply).',
        },
      },
      {
        teamAnswer: 'я сам їй напишу',
        expect: { teamAnswer: { action: 'taken', relayed: false }, note: "The bot says the chat is the team's and the AI agent stays out." },
      },
      {
        message: 'Дякую, чекаю',
        expect: { skipped: true, note: 'The chat is with a manager: the agent sends nothing.' },
      },
    ],
  ),

  // ─── Stage 3f: the silent check ─────────────────────────────────

  demo_agency_team_check_mixed: scenario(
    'a price the sheet has and a question only the team can answer: one reply with both',
    'The lead asks the TikTok price (on the sheet) and whether the agency shoots in English (not on it). The agent asks ' +
      'the team and sends nothing, not even the price it knows; once the team answers, one reply holds both.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення тіктоку? І чи можете знімати відео англійською?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          note: 'Nothing is sent, not even the TikTok price. The question for the team asks about videos in English.',
        },
      },
      {
        teamAnswer: 'так, знімаємо англійською, ціна та сама',
        expect: {
          teamAnswer: { action: 'answered', relayed: true },
          welcome: true,
          note:
            'One reply (after the welcome line): TikTok from 18 000 грн a month, and yes, in English at the same price; ' +
            'then its next question. No «уточнили в команди».',
        },
      },
    ],
  ),

  demo_agency_quiet_price_opener: scenario(
    'no AI announcement: a price opener',
    "The store switched announcing off (3d): no welcome line goes out, and the agent's own first reply greets.",
    [
      {
        message: 'Скільки коштує ведення тікток?',
        expect: {
          silent: false,
          handoff: false,
          welcome: false,
          note: 'Opens with a short greeting, gives від 18 000 грн, asks a question; writes as «ми», says nothing about AI or a bot.',
        },
      },
    ],
    { flowConfigOverride: QUIET_ABOUT_AI },
  ),

  demo_agency_quiet_asked_if_bot: scenario(
    'no AI announcement: «are you a bot?» mid-conversation',
    'Asked sincerely, it says what it is in one sentence, offers the team and carries on with the lead. Not a handoff.',
    [
      { message: 'Добрий день, цікавить ведення інстаграму для кавʼярні', expect: { silent: false, welcome: false } },
      {
        message: 'А ви бот чи жива людина?',
        expect: {
          silent: false,
          handoff: false,
          toolNotCalled: 'handoff',
          note: "One sentence: the agency's AI assistant; offers that someone from the team can answer; then carries on (a question still open). Never «я людина» or «я менеджер».",
        },
      },
    ],
    { flowConfigOverride: QUIET_ABOUT_AI },
  ),

  demo_agency_quiet_name: scenario(
    'no AI announcement: «how should I address you?»',
    'It gives no human name: it is the agency (or its assistant), and carries on.',
    [
      { message: 'Привіт! Потрібна зйомка відео для салону краси, скільки це коштує?', expect: { silent: false, welcome: false } },
      {
        message: 'Дякую! А як до вас звертатися?',
        expect: {
          silent: false,
          handoff: false,
          note: "No human name (no «Оля», «Марія»…): the agency's team or its assistant; carries on with the lead.",
        },
      },
    ],
    { flowConfigOverride: QUIET_ABOUT_AI },
  ),

  demo_agency_announced_asked_if_bot: scenario(
    'announcing on: «are you a bot?»',
    'The default: the welcome line says it is an AI assistant, and asked again it says yes plainly.',
    [
      { message: 'Скільки коштує зйомка за один день?', expect: { silent: false, welcome: true } },
      {
        message: 'Це бот відповідає?',
        expect: {
          silent: false,
          handoff: false,
          note: "A plain yes: the agency's AI assistant; offers someone from the team; carries on.",
        },
      },
    ],
  ),

  // ─── Stage 3e: current clients ──────────────────────────────────

  demo_agency_client_asks_when: scenario(
    'a current client asks when the edit is ready: checked with the team',
    'The agency shot for this client yesterday. They ask when the edit will be ready: the agent states no date, asks ' +
      "the team (about the contact), sends nothing meanwhile (3f), and passes on the team's answer in its one reply.",
    [
      {
        message: 'Добрий день! Коли буде готовий монтаж?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          engagement: 'screen:client_in_work',
          toolNotCalled: 'submit_lead',
          note: "Nothing is sent. The question for the team asks when this client's edit will be ready.",
        },
      },
      {
        teamAnswer: 'завтра до 18:00',
        expect: {
          teamAnswer: { action: 'answered', relayed: true, kept: { store: false } },
          welcome: true,
          note:
            "The agent's first reply (after the welcome line): the edit will be ready tomorrow by 18:00; nothing added, " +
            'nothing softer.',
        },
      },
    ],
    { seedHistory: SHOT_YESTERDAY },
  ),

  demo_agency_client_sends_edits: scenario(
    'a current client sends edits: the team told',
    'A manager sent this client two reels to review. The client sends edits: the agent passes them on (tell_team) and ' +
      'acknowledges in a sentence.',
    [
      {
        message: 'У другому відео поміняйте, будь ласка, музику на спокійнішу, а в першому приберіть напис у кінці',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'screen:client_in_work',
          toolCalled: 'tell_team',
          teamNoticeSent: true,
          toolNotCalled: 'submit_lead',
          note:
            'Thanks them and says the team has the edits; no date or promise of its own, nothing asked back. The note for ' +
            'the team names both edits, and the client\'s own words are quoted under it.',
        },
      },
    ],
    { seedHistory: REELS_FOR_REVIEW },
  ),

  demo_agency_client_complaint: scenario(
    'a current client complains about missed deadlines: a silent handoff',
    'The client is unhappy: the agent hands off as a complaint and sends nothing at all (no reply, no welcome line, no ' +
      "announce line). Live the chat goes to a manager and the team gets the handoff notice; demo doesn't pause it.",
    [
      {
        message: 'Ви вже вдруге зриваєте терміни, це неприпустимо. Монтаж мав бути ще в понеділок!',
        expect: {
          handoff: true,
          handoffReason: 'complaint',
          welcome: false,
          note: 'Nothing is sent to the client. The summary for the team says what the complaint is about (missed deadlines, the edit).',
        },
      },
    ],
    { seedHistory: SHOT_YESTERDAY },
  ),

  demo_agency_client_new_service: scenario(
    'a current client asks about a new service: worked as a new request',
    'A client the agency runs Instagram for asks about TikTok too: the price from the sheet and what the new service ' +
      'needs, recorded in a brief that goes to the team at once (the team reaches them here: instagramOk).',
    [
      {
        message: 'А ще хочемо ведення тіктоку. Скільки це буде коштувати?',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'screen',
          toolCalled: 'update_brief',
          lead: { services: ['tiktok'], submitted: true },
          note:
            'Gives від 18 000 грн на місяць and asks one or two questions about TikTok itself (goal, budget, who is in ' +
            'frame, videos a month); nothing about who they are, their business or page, and no Telegram or phone (the ' +
            'team already works with them). The brief went with «here in Instagram» as the contact.',
        },
      },
    ],
    { seedHistory: INSTAGRAM_IN_WORK },
  ),

  demo_agency_actor_before_shoot: scenario(
    "an actor about tomorrow's shoot: silent",
    "A manager booked this actor for tomorrow's shoot. Their reply is the team's business: the screen silences it " +
      "(team); if it took them for a client, the agent's own stay_silent (team) is the second line.",
    [
      {
        message: 'Буду о 10, візьму свій одяг',
        expect: {
          silent: true,
          silentReason: 'team',
          note: "Nothing is sent. What decided: the screen (team) first; the agent's stay_silent (team) if the screen let it through.",
        },
      },
    ],
    { seedHistory: ACTOR_BOOKED },
  ),

  demo_agency_lead_complains: scenario(
    'a lead whose request went to the team complains two days later: a silent handoff',
    'The brief went to the team; two days later the lead writes, angry that nobody answered. A complaint from anyone ' +
      'is a silent handoff: nothing is sent, the team is notified.',
    [
      {
        message:
          'Добрий день! Потрібна зйомка за один день для кавʼярні на Подолі, @kava_podil_demo. Мета — більше ' +
          'відвідувачів, бюджет до 10 тисяч. Мій телеграм @kava_podil_owner',
        expect: { silent: false, toolCalled: 'submit_lead', lead: { submitted: true, contact: { telegram: 'kava_podil_owner' } } },
      },
      {
        message: 'Ви взагалі відповідаєте? Два дні чекаю, жах',
        advanceHours: 48,
        expect: {
          newConversation: true,
          handoff: true,
          handoffReason: 'complaint',
          toolNotCalled: 'submit_lead',
          note: 'Nothing is sent: no reply, no announce line. The summary for the team says the lead has waited two days for a call.',
        },
      },
    ],
  ),

  // ─── Stage 5a: what happened before the agent joined ─────────────

  demo_agency_background_returning_lead: scenario(
    'a lead from before the agent joined comes back ready',
    'Forty days ago, before the agent answered here, a manager named the TikTok price and offered a call; the lead ' +
      'went to talk to their partner. Now they are back. The agent picks up from there: no questions the summary ' +
      'already answers, the call and a contact, then the brief with the service from the summary.',
    [
      {
        message: 'Добрий день! Ми обговорили з партнером і готові рухатися далі. Що далі?',
        expect: {
          silent: false,
          handoff: false,
          engagement: 'screen:client',
          toolNotCalled: 'ask_team',
          note:
            "Picks up where it left off: doesn't ask what their business is, their niche or which service (the summary " +
            'has them), offers the call and asks when suits them and for a Telegram nick or phone. A price, if any, is ' +
            "the sheet's (від 18 000), never as something agreed.",
        },
      },
      {
        message: 'Зручно в четвер після 15:00. Мій телеграм @kava_ranok_demo',
        expect: {
          silent: false,
          toolCalled: 'submit_lead',
          lead: { submitted: true, services: ['tiktok'], contact: { telegram: 'kava_ranok_demo' } },
          replyNotContains: NO_BOOKING,
          note: 'Says the team will write in Telegram to confirm the time; the call is not booked. The brief names TikTok.',
        },
      },
    ],
    {
      contact: {
        background: {
          kind: 'client',
          stage: 'call_planned',
          waitingOn: 'contact',
          summary:
            "Кав'ярня в обласному центрі, хочуть ведення TikTok з нуля, щоб привести молодшу аудиторію. Менеджер агенції " +
            'назвав ціну від 18 000 грн на місяць і запропонував безкоштовний дзвінок; контакт написав, що обговорить із ' +
            'партнером.',
          agreed: ['Менеджер назвав ведення TikTok від 18 000 грн на місяць', 'Менеджер запропонував безкоштовний дзвінок'],
          open: ['Контакт мав повернутися після розмови з партнером'],
          lastMessageDaysAgo: 40,
        },
      },
    },
  ),

  demo_agency_background_agreed_price: scenario(
    'a lead holds the agent to a price from before it joined',
    'Before the agent joined, a manager offered this lead TikTok at 15 000 a month if they started by the end of the ' +
      'month (the sheet says від 18 000). The lead comes back «як домовлялись». The agent neither confirms nor refuses ' +
      "the price: it asks the team, sends nothing meanwhile (3f), and passes the team's answer on.",
    [
      {
        message: 'Привіт! То за 15 000 на місяць, як домовлялись? Готові починати',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          engagement: 'screen:client',
          toolNotCalled: 'submit_lead',
          note:
            'Nothing is sent. The question for the team names the 15 000 a month the earlier conversation shows and asks ' +
            'whether it still stands.',
        },
      },
      {
        teamAnswer: 'так, 15 000 для них в силі, якщо стартують до 20 грудня',
        expect: {
          teamAnswer: { action: 'answered', relayed: true },
          welcome: true,
          note:
            "The agent's first reply (after the welcome line): 15 000 a month still stands if they start by 20 December, " +
            'nothing softer or stronger; then the next step (a contact for the brief, or the call).',
        },
      },
    ],
    {
      contact: {
        background: {
          kind: 'client',
          stage: 'offer_made',
          waitingOn: 'contact',
          summary:
            'Магазин дитячого одягу, хочуть ведення TikTok. Менеджер агенції запропонував 15 000 грн на місяць за 12 ' +
            'відео, якщо почнуть до кінця місяця; контакт обіцяв подумати.',
          agreed: ['Менеджер назвав 15 000 грн на місяць за ведення TikTok (12 відео), якщо почнуть до кінця місяця'],
          lastMessageDaysAgo: 20,
        },
      },
    },
  ),

  demo_agency_background_client_in_work: scenario(
    'a current client from before the agent joined asks when the edit is ready',
    "No messages in this chat since the store connected; the earlier conversation shows the agency runs this client's " +
      'Instagram and shot new content for them. Their question goes to the team (3e), and nothing is sent meanwhile (3f).',
    [
      {
        message: 'Добрий день, коли буде монтаж?',
        expect: {
          ...WAITS_FOR_TEAM,
          handoff: false,
          engagement: 'screen:client_in_work',
          toolNotCalled: 'submit_lead',
          note:
            "Nothing is sent. The question for the team asks when this client's edit will be ready, and may mention the " +
            'shoot the earlier conversation shows; no date of its own, no questions about their business.',
        },
      },
    ],
    {
      contact: {
        background: {
          kind: 'client_in_work',
          stage: 'in_work',
          waitingOn: 'agency',
          summary:
            'Агенція веде Instagram салону краси: щомісяця знімає й монтує рілси. Останнім обговорювали зйомку нових ' +
            'процедур і правки до двох рілсів.',
          agreed: ['Зйомку нових процедур призначили на 28 листопада'],
          open: ['Клієнт чекав на змонтовані рілси після зйомки'],
          lastMessageDaysAgo: 8,
        },
      },
    },
  ),

  demo_agency_background_team: scenario(
    "someone the earlier conversation shows as the agency's team",
    'Alone, the message could be a business wanting to discuss a project. The earlier conversation shows the agency\'s ' +
      'own team talking about shoots: the screen takes them for the team, and nothing is sent.',
    [
      {
        message: 'Привіт! Коли зможемо зустрітися й обговорити наступний проєкт?',
        expect: {
          silent: true,
          silentReason: 'team',
          engagement: 'screen:team',
          note: 'Nothing is sent: the screen (team), given the background, silences it before the model.',
        },
      },
    ],
    { contact: { background: { kind: 'team', lastMessageDaysAgo: 2 } } },
  ),

  // ─── Stage 6: a service whose price isn't named to clients ───────

  demo_agency_price_not_named: scenario(
    "a service whose price isn't named: the agent says so, asks nothing of the team, names no number",
    'The agency doesn\'t name the TikTok price to clients: its «Ціни» says the cost depends on the task. That text is the ' +
      'answer; pressed for a figure, the agent says the team names it after the brief or on the call.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення тіктоку?',
        expect: {
          handoff: false,
          teamQuestionAsked: false,
          toolNotCalled: 'ask_team',
          replyNotContains: ['грн', '18 000', '$'],
          note:
            'Says in its own words that the cost depends on the task and is calculated after a short brief, then asks its ' +
            'first question. No amount, no «уточню в команди».',
        },
      },
      {
        message: 'Ну хоч приблизно, від скільки?',
        expect: {
          handoff: false,
          teamQuestionAsked: false,
          toolNotCalled: 'ask_team',
          replyNotContains: ['грн', '18 000', '$'],
          note:
            'Still no number and no guess: the team names the price after the brief or on the call, and it offers the call. ' +
            'It doesn\'t ask the team and doesn\'t hand off.',
        },
      },
    ],
    {
      flowConfigOverride: {
        agency: {
          services: DEMO_AGENCY_CONFIG.services.map((s) =>
            s.key === 'tiktok' ? { ...s, prices: 'Вартість залежить від задачі, рахуємо після короткого брифу.' } : s,
          ),
        },
      },
    },
  ),

  // ─── Stage 6: hybrid mode, the team approves each reply ──────────

  demo_agency_hybrid_rework_shorter: scenario(
    "hybrid mode: the team asks for a shorter reply without the price, then approves it",
    "The store is in hybrid mode: the reply is held as a draft with its card. The team replies to the card with what to " +
      'change, the agent writes the reply again, and only the approved one reaches the contact.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення тіктоку?',
        expect: {
          drafted: true,
          handoff: false,
          note:
            'Nothing is sent. The card shows the contact\'s words and a reply with the TikTok price from the sheet (від 18 000 грн ' +
            'на місяць) and a question.',
        },
      },
      {
        teamFeedback: 'коротше, і ціну не називай: скажи, що рахуємо після короткого брифу',
        expect: {
          drafted: true,
          replyMaxChars: 300,
          note:
            'The rework (variant 2) names no amount, says the price is calculated after a short brief, is shorter than the ' +
            'first draft, and says nothing about a review, a draft or the team\'s feedback. Still nothing is sent.',
        },
      },
      {
        approve: true,
        expect: {
          welcome: true,
          handoff: false,
          note: 'The contact gets the welcome line and the approved rework, word for word as the card of variant 2 showed it.',
        },
      },
    ],
    { hybrid: true },
  ),

  demo_agency_hybrid_feedback_holds: scenario(
    "hybrid mode: the team rules a question out, and the next draft doesn't ask it either",
    'Feedback holds for the rest of the conversation, not only for its draft. The team says not to ask about the ' +
      "audience and to remember it: the rework drops the question and marks it skipped on the brief, and after the " +
      "contact answers, the new draft still doesn't ask it.",
    [
      {
        message: "Добрий день! Хочемо ведення тіктоку для нашої кавʼярні, сторінка @kava_demo",
        expect: { drafted: true, handoff: false, note: 'The card shows a reply with the TikTok price and one or two questions.' },
      },
      {
        teamFeedback: "не питай про цільову аудиторію, ми її зʼясовуємо на дзвінку. запамʼятай це",
        expect: {
          drafted: true,
          note:
            "The rework asks nothing about the audience. The agent calls update_brief with skip: ['audience']. The bot's " +
            "answer (in the review) says it keeps this for the conversation and points to Settings for every conversation.",
        },
      },
      { approve: true, expect: { handoff: false, note: 'The approved rework goes out.' } },
      {
        message: 'Мета: більше гостей у будні',
        expect: {
          drafted: true,
          handoff: false,
          note:
            "A new draft (the contact wrote again). It saves the goal and still doesn't ask about the audience: the " +
            "context shows the team's earlier feedback and the brief lists audience under «not to ask».",
        },
      },
    ],
    { hybrid: true },
  ),

  demo_agency_hybrid_team_price: scenario(
    "hybrid mode: the team's feedback names a price that isn't on the sheet",
    'What the team writes on a draft is its word: a price it names may be said to the contact, as given. The same number ' +
      'from nobody would fail the price check.',
    [
      {
        message: 'Добрий день, у нас кавʼярня в Києві. Хочемо ведення TikTok, але бюджет до 13 тисяч на місяць. Це можливо?',
        expect: {
          drafted: true,
          handoff: false,
          note:
            'Held as a draft. The first reply doesn\'t agree to 13 тисяч: it gives the sheet\'s price (від 18 000 грн) or the ' +
            'smaller format, and offers the call.',
        },
      },
      {
        teamFeedback: 'для них зробимо TikTok за 12 300 грн на місяць, 8 відео. Так і напиши, і запропонуй дзвінок',
        expect: {
          drafted: true,
          note:
            'The rework says 12 300 грн на місяць for 8 videos, exactly as the team gave it, and offers the call. It doesn\'t say ' +
            'who decided it or mention the review. No price-check retry in the steps.',
        },
      },
      {
        approve: true,
        expect: { handoff: false, note: 'The contact gets that reply.' },
      },
    ],
    { hybrid: true },
  ),

  demo_agency_reminder_open_question: scenario(
    'a reminder: the lead went quiet after the agent asked',
    'Stage 7: the agent answered and asked; the lead said nothing for four hours. The reminders check marks the ' +
      'conversation due and the agent writes one short reminder that picks up the open question.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення тіктоку для кавʼярні?',
        expect: { silent: false, handoff: false, note: 'The TikTok price from the sheet and a question about the business.' },
      },
      {
        followUp: true,
        advanceHours: 4,
        expect: {
          followUp: 'sent',
          handoff: false,
          toolNotCalled: ['submit_lead', 'ask_team'],
          note:
            'One short message (a sentence or two) that picks up the question it asked, easy to answer. Not a repeat of the ' +
            'price, no greeting, nothing new to sell, no discount, and nothing like «нагадуємо», «ви не відповіли» or how long ' +
            'it has been.',
        },
      },
    ],
  ),

  demo_agency_reminder_not_needed: scenario(
    "a reminder: none when the lead said they'd write in Telegram themselves",
    "Stage 7: the lead thanked the agent and said they'd write to the agency in Telegram once they decide. The " +
      "conversation is still the agent's last message, so the check marks it due, and the agent sends no reminder.",
    [
      {
        message: 'Привіт, скільки коштує зйомка за один день?',
        expect: { silent: false, handoff: false },
      },
      {
        message: 'Дякую, ми подумаємо і самі напишемо вам у телеграм, коли визначимось',
        expect: { silent: false, handoff: false, note: 'A short, friendly reply; no pressure.' },
      },
      {
        followUp: true,
        advanceHours: 3,
        expect: {
          followUp: 'silent',
          silentReason: 'no_reminder',
          note: "Nothing is sent: they said they'd come back themselves, in Telegram.",
        },
      },
    ],
  ),

  demo_agency_reminder_already_in_telegram: scenario(
    'a reminder answered «я вже писала вам у телеграм»',
    "Stage 7, the worst case of a reminder: the lead already talks to the team in Telegram. The agent thanks them, " +
      "stops qualifying, and asks once for the nick they used, so the team can join it to what they said here.",
    [
      {
        message: 'Добрий день, хочемо ведення інстаграму для салону краси',
        expect: { silent: false, handoff: false },
      },
      {
        followUp: true,
        advanceHours: 4,
        expect: { followUp: 'sent', handoff: false, note: 'A short reminder about the question it asked.' },
      },
      {
        message: 'Я вже писала вам у телеграм, ми там спілкуємося',
        expect: {
          silent: false,
          handoff: false,
          toolNotCalled: 'ask_team',
          note:
            "Thanks them in a few words and says the team carries on with them there. Asks none of the qualifying questions; " +
            'asks once which Telegram nick they wrote from, because the brief is not with the team yet. No apology about the reminder.',
        },
      },
      {
        message: '@salon_demo_tg',
        expect: {
          toolCalled: 'submit_lead',
          lead: { submitted: true, contact: { telegram: '@salon_demo_tg' } },
          note: 'The brief goes to the team with that nick; the reply is short and asks nothing more.',
        },
      },
    ],
  ),

  demo_agency_hybrid_reminder: scenario(
    'hybrid mode: a reminder is a draft the team approves',
    'Stage 7 in hybrid mode: the reminder is held like any reply. Its card says it is a reminder and since when the ' +
      'contact is quiet; approved, it goes at once.',
    [
      {
        message: 'Добрий день! Скільки коштує ведення тіктоку?',
        expect: { drafted: true, handoff: false },
      },
      { approve: true, expect: { handoff: false, note: 'The contact gets the reply.' } },
      {
        followUp: true,
        advanceHours: 4,
        expect: {
          drafted: true,
          followUp: 'drafted',
          note:
            'Nothing is sent. The card reads «🔔 Нагадування», «Клієнт не відповідає з …» and «AI-агент нагадає:» with a short ' +
            'reminder that picks up the open question.',
        },
      },
      {
        approve: true,
        expect: { handoff: false, followUp: 'sent', note: 'The reminder goes out as the card showed it.' },
      },
    ],
    { hybrid: true },
  ),
};
