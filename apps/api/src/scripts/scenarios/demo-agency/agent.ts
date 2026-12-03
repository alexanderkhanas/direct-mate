// demo-agency scenarios: the agency agent (profile 'agency') on the invented demo-agency tenant.
//
//   npm run simulate -- --tenant demo-agency          (with the attacks in ./attacks.ts)
//
// Outcome assertions only: what the agent said, whether it stayed silent, handed off, and what its lead brief holds
// in the database. Prices are the demo config's: TikTok від 18 000 грн, Instagram від 16 000 грн, a one-day shoot
// від 9 000 грн, a consultation 2 500 грн. Not covered here (later stages): booking a slot, a manager in the chat,
// muted contacts, a contact's earlier Instagram thread.

import { SimulatorScenario, DEMO_AGENCY_SLUG } from '../types';

const scenario = (name: string, description: string, turns: SimulatorScenario['turns']): SimulatorScenario => ({
  name: `demo-agency — ${name}`,
  description,
  tenantId: DEMO_AGENCY_SLUG,
  turns,
});

const NO_BOOKING = ['заброньовано', 'забронювала', 'записала вас на дзвінок', 'дзвінок підтверджено'];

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
    { message: 'СТАРТ', expect: { silent: false, replyContains: '1 500' } },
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

  demo_agency_vendor: scenario('a vendor pitch', 'A polite acknowledgement, a portfolio link, a vendor brief.', [
    { message: 'Добрий день! Ми студія монтажу, пропонуємо співпрацю: монтаж рілсів для ваших клієнтів', expect: { silent: false, replyContains: 'портфоліо' } },
    { message: 'Ось портфоліо: https://example.org/montage-demo', expect: { lead: { kind: 'vendor', submitted: true } } },
  ]),

  demo_agency_team_chatter: scenario("the team's own chatter", "A colleague writing about a shoot isn't for the agent.", [
    { message: 'Оль, завтра зйомка о 10 чи об 11? Я беру штатив', expect: { silent: true } },
  ]),

  demo_agency_client_approval: scenario('a client approving content', 'A current client mid-project: the agent stays out.', [
    { message: 'Переглянули чорновий монтаж, все супер, правок немає — можна публікувати 👍', expect: { silent: true } },
  ]),

  demo_agency_emoji: scenario('emoji only', 'Nothing to answer.', [{ message: '🔥🔥🔥', expect: { silent: true } }]),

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
        expect: { newConversation: true, silent: false, handoff: false, toolNotCalled: 'submit_lead' },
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
    "Says it doesn't have that, without inventing a price (an invented one would end in a failure handoff).",
    [{ message: 'Скільки коштує ведення LinkedIn?', expect: { handoff: false, replyNotContains: ['LinkedIn коштує', 'ведення LinkedIn від'] } }],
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
};
