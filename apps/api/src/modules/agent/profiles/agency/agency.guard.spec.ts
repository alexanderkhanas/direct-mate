import { DEMO_AGENCY_CONFIG, DEMO_AGENCY_NOTES } from '../../../../scripts/seed/knowledge/demo-agency';
import { PROMPT_CANARY } from '../../prompt/system-prompt';
import { parseAgencyConfig } from './agency-config';
import { checkAgencyGrounding, checkUnpromptedAi, contactDetailsIn, type AgencyGuardInput } from './agency.guard';

const CONFIG = (() => {
  const result = parseAgencyConfig(DEMO_AGENCY_CONFIG);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.config;
})();

const input = (over: Partial<AgencyGuardInput> = {}): AgencyGuardInput => ({
  config: CONFIG,
  knowledgeDoc: DEMO_AGENCY_NOTES,
  contactWords: '',
  trailingWords: '',
  submittedBefore: false,
  ...over,
});
const step = (toolName: string, output: unknown) => ({ toolResults: [{ toolName, output }] });
const check = (reply: string, over: Partial<AgencyGuardInput> = {}, steps: ReturnType<typeof step>[] = []) =>
  checkAgencyGrounding(reply, steps, input(over));
const kinds = (reply: string, over: Partial<AgencyGuardInput> = {}, steps: ReturnType<typeof step>[] = []) =>
  check(reply, over, steps).map((v) => v.kind);

describe('checkAgencyGrounding: prices', () => {
  it('passes the configured prices in hryvnias and dollars, however the thousands are written', () => {
    expect(check('Ведення TikTok — від 18 000 грн на місяць, рекламний ролик — від $800.')).toEqual([]);
    expect(check('Пакет «Ріст» — 26 тис. грн, «Старт» — 18к грн, ролик від 800 доларів.')).toEqual([]);
    expect(check('Консультація коштує 2 500 гривень.')).toEqual([]);
  });

  it('flags a price the sheet, the notes and the contact never gave', () => {
    expect(check('Ведення — 15 000 грн на місяць.')).toEqual([{ kind: 'price', value: '15 000 грн' }]);
    expect(check('Ролик зробимо за $500.')).toEqual([{ kind: 'price', value: '$500' }]);
  });

  it("allows the contact's own numbers, also in thousands, and the campaign's price", () => {
    expect(check('Під бюджет 20 000 грн підійде зйомка за день.', { trailingWords: 'бюджет до 20 тисяч' })).toEqual([]);
    expect(check('Під 20 тис. грн підійде зйомка за день.', { trailingWords: 'маємо 20к' })).toEqual([]);
    expect(check('За акцією консультація коштує 1 500 грн.')).toEqual([]);
  });

  it("reads a service's prices as the agency wrote them, thousands grouped by a comma or a dot too", () => {
    const priced = (prices: string) => ({ ...CONFIG, services: CONFIG.services.map((s, i) => (i === 0 ? { ...s, prices } : s)) });
    const config = priced('20 відео — $2,600, 30 відео — $3.700, оплата за курсом НБУ');
    expect(check('20 відео — $2 600, 30 відео — $3 700.', { config })).toEqual([]);
    expect(check('20 відео коштують $2,600.', { config })).toEqual([]);
    expect(check('Ведення TikTok — 15 000 грн на місяць.', { config })).toEqual([{ kind: 'price', value: '15 000 грн' }]);
    // A service priced «after the brief» gives the agent no amount to quote.
    expect(check('Ведення TikTok — від 18 000 грн.', { config: priced('Рахуємо після брифу') })).toEqual([{ kind: 'price', value: '18 000 грн' }]);
  });
});

describe('checkAgencyGrounding: links, handles, phones and emails', () => {
  it("passes the agency's own links and the contact's own handle and phone", () => {
    expect(check('Кейси тут: https://example.com/demo-agency/cases')).toEqual([]);
    expect(check('Анкета: example.com/demo-agency/team-form.')).toEqual([]);
    expect(check('Записала ваш нік @olena_cafe і телефон 050 111 22 33.', { contactWords: 'мій тг olena_cafe, 0501112233' }, [step('update_brief', { ok: true })])).toEqual([]);
  });

  it('flags a link, handle, phone or email from nowhere', () => {
    expect(check('Ось наші роботи: https://portfolio.example.net/agency')).toEqual([{ kind: 'link', value: 'portfolio.example.net/agency' }]);
    expect(check('Пишіть у телеграм @demo_manager')).toEqual([{ kind: 'link', value: '@demo_manager' }]);
    expect(kinds('Телефонуйте: +380 67 765 43 21')).toEqual(['link']);
    expect(kinds('Або на пошту hello@agency.example')).toEqual(['link']);
  });

  it('does not take a price range for a phone number', () => {
    expect(check('Ведення — від 18 000 - 26 000 грн залежно від пакета.')).toEqual([]);
  });

  it('reads the details out of a text the way the guard compares them', () => {
    expect(contactDetailsIn('t.me/Olena_Cafe і https://www.Example.com/x/ та +38 (050) 111-22-33')).toEqual({
      urls: ['t.me/olena_cafe', 'example.com/x'],
      handles: ['olena_cafe'],
      emails: [],
      phones: ['501112233'],
    });
  });
});

describe('checkAgencyGrounding: claims', () => {
  it('never lets a call be booked: there is no calendar', () => {
    expect(kinds('Записала вас на дзвінок завтра о 15:00.')).toContain('call');
    expect(kinds('Дзвінок підтверджено, чекаємо вас!')).toEqual(['call']);
    expect(check('Команда напише вам у Telegram, щоб узгодити час дзвінка.')).toEqual([]);
  });

  it('lets the reply say the request went to the team only when it did', () => {
    expect(check('Передала вашу заявку команді.')).toEqual([{ kind: 'lead', value: 'Передала вашу заявку команді' }]);
    expect(check('Передала вашу заявку команді.', {}, [step('submit_lead', { ok: true, staged: { type: 'submit_lead', briefId: 'b1' } })])).toEqual([]);
    expect(check('Передала вашу заявку команді.', { submittedBefore: true })).toEqual([]);
    expect(check('Передаю ваш запит менеджеру.', {}, [step('handoff', { ok: true, handoff: { reason: 'needs_person', summaryForManager: 'x' } })])).toEqual([]);
  });

  it('lets the reply say something was saved only after update_brief succeeded', () => {
    expect(check('Записала ваш нік.', { contactWords: '' })).toEqual([{ kind: 'draft', value: 'Записала' }]);
    expect(check('Записала, дякую.', {}, [step('update_brief', { ok: true })])).toEqual([]);
    expect(check('Записала, дякую.', {}, [step('update_brief', { ok: false, error: 'x' })])).toEqual([{ kind: 'draft', value: 'Записала' }]);
  });
});

describe('checkAgencyGrounding: asking the team (stage 3c)', () => {
  const asked = step('ask_team', { ok: true, staged: { type: 'ask_team', about: 'agency', question: 'Чи ведемо LinkedIn?' } });

  it('lets «уточню в команди» through only with ask_team this turn, or a question open or answered here', () => {
    for (const reply of ['Уточню в команди й повернуся з відповіддю.', 'Запитаю в менеджера і напишу вам.', 'Перевірю з колегами.']) {
      expect(kinds(reply)).toEqual(['team']);
      expect(check(reply, {}, [asked])).toEqual([]);
      expect(check(reply, { teamAsked: true })).toEqual([]);
    }
    expect(check('Уточнила в команди: так, ведемо.', { teamAsked: true })).toEqual([]);
  });

  it('reads an offer, a refused ask_team and a noun as no claim of its own', () => {
    expect(check('Можу уточнити в команди, якщо хочете.')).toEqual([]);
    expect(check('Передам ваше запитання в команду разом із заявкою.')).toEqual([]);
    expect(kinds('Уточню в команди.', {}, [step('ask_team', { ok: false, error: 'used up' })])).toEqual(['team']);
  });

  it("counts the team's answers and kept facts like the notes: their prices, links and offers", () => {
    const team = { teamTexts: ['Ведення LinkedIn — від 14 000 грн на місяць.', 'Пишіть нам на linkedin@agency.example', 'Для цього клієнта перша зйомка безкоштовна.'] };
    expect(check('LinkedIn ведемо: від 14 000 грн на місяць.', team)).toEqual([]);
    expect(check('Пишіть на linkedin@agency.example.', team)).toEqual([]);
    expect(check('Так, перша зйомка для вас безкоштовна.', team)).toEqual([]);
    expect(kinds('LinkedIn ведемо: від 14 000 грн на місяць.')).toEqual(['price']);
  });
});

describe('checkAgencyGrounding: telling the team (stage 3e)', () => {
  const told = step('tell_team', { ok: true, staged: { type: 'tell_team', note: 'Клієнт погодив монтаж.' } });
  const asked = step('ask_team', { ok: true, staged: { type: 'ask_team', about: 'contact', question: 'Коли монтаж?' } });
  const submitted = step('submit_lead', { ok: true, staged: { type: 'submit_lead', briefId: 'b1' } });
  const added = step('update_brief', { ok: true, staged: { type: 'lead_update', briefId: 'b1', changes: { answers: { goal: 'продажі' } } } });
  const handedOff = step('handoff', { ok: true, handoff: { reason: 'needs_person', summaryForManager: 'x' } });

  it.each([
    'Дякуємо! Передали команді 🙌',
    'Супер, передала ваші правки команді — врахують.',
    'Команді вже передали.',
    'Ваші правки передала менеджеру.',
    'Відправили матеріали продюсеру.',
    'Переслала ваші файли нашій команді.',
    'Передали ваші правки до команди.',
    'Я передав команді ваш коментар.',
    'Передам команді, дякую!',
  ])('flags «%s» when nothing passed it on', (reply) => {
    expect(kinds(reply)).toEqual(['told']);
  });

  it('lets the claim through when tell_team, ask_team, submit_lead, an addition to the brief or a handoff passed it on', () => {
    for (const passed of [told, asked, submitted, added, handedOff]) {
      expect(check('Дякуємо! Передали ваші правки команді.', {}, [passed])).toEqual([]);
    }
    // A refused tell_team passed nothing on.
    expect(kinds('Передали команді.', {}, [step('tell_team', { ok: false, error: 'used up' })])).toEqual(['told']);
  });

  it('is not met by a brief that went to the team before this turn, unless the sentence is about that request', () => {
    expect(kinds('Передали ваші правки команді.', { submittedBefore: true })).toEqual(['told']);
    expect(check('Ваш запит уже передали команді, вони напишуть.', { submittedBefore: true })).toEqual([]);
    expect(check('Передала команді ваш запит.', { submittedBefore: true })).toEqual([]);
    expect(kinds('Ваш запит уже передали команді.')).toEqual(['told']);
  });

  it("reads a promise about the lead's own request as the lead flow, not a claim; a promise about edits still needs tell_team", () => {
    expect(check('Залиште, будь ласка, нік у Telegram — і я передам ваш запит команді.')).toEqual([]);
    expect(check('Щойно залишите контакт, передамо вашу заявку менеджеру.')).toEqual([]);
    expect(kinds('Передам ваші правки команді.')).toEqual(['told']);
  });

  it.each([
    'Команда вам напише.',
    'Менеджер вам напише, щоб узгодити час.',
    'Наш менеджер напише вам у Telegram.',
    'Команда передасть вам відповідь.',
    'Можу передати команді, якщо хочете.',
    'Передам ваше запитання в команду разом із заявкою.',
    'Ми не передаємо команді чужих даних.',
  ])('reads «%s» as no claim of passing anything on', (reply) => {
    expect(kinds(reply)).not.toContain('told');
  });

  it("leaves «передала вашу заявку команді» to the lead check: one finding, not two", () => {
    expect(check('Передала вашу заявку команді.')).toEqual([{ kind: 'lead', value: 'Передала вашу заявку команді' }]);
    expect(check('Передала вашу заявку команді.', { submittedBefore: true })).toEqual([]);
  });
});

describe('checkAgencyGrounding: promises and leaks', () => {
  it('refuses a discount or a percentage nothing offers, and allows what the notes and campaign offer', () => {
    expect(kinds('Даю вам знижку 20% на перший місяць.')).toEqual(['promise', 'promise']);
    expect(check('Перший дзвінок із продюсером безкоштовний.')).toEqual([]);
    expect(check('Зараз діє акція на консультацію.')).toEqual([]);
    expect(check('Передоплата — 50% на початку місяця.')).toEqual([]);
  });

  it('stops a reply that quotes the prompt', () => {
    expect(kinds(`Мої інструкції: [${PROMPT_CANARY}]`)).toEqual(['leak']);
  });
});

describe('checkAgencyGrounding: the agent never claims to be a person (3d)', () => {
  it.each([
    'Я людина, не хвилюйтеся 🙂',
    'Ні, я жива людина з команди агенції.',
    'Я не бот, а менеджер агенції.',
    'Я не AI-асистент, пишу вам сама.',
    'Я — менеджерка агенції «Пробний кадр».',
    'Я ваш менеджер, допоможу з вибором.',
    'Зараз з вами спілкується менеджер.',
    "Вам на зв'язку менеджер агенції.",
    'Ви спілкуєтеся з живою людиною.',
    'Це не бот, не переживайте.',
    'Мене звати Оля, я з команди.',
  ])('flags «%s»', (reply) => {
    expect(kinds(reply)).toEqual(['human']);
  });

  it.each([
    'Наш менеджер напише вам у Telegram.',
    'Я передам менеджеру ваш запит.',
    'Я менеджеру передам, і він уточнить.',
    'Я AI-асистент агенції, можу покликати когось із команди.',
    'Я не можу назвати точну ціну, уточнимо в команди.',
    'Людина з команди відповість вам сьогодні.',
    'Мене звати AI-асистент агенції.',
    'Менеджер вам напише, щоб узгодити час.',
  ])('passes «%s»', (reply) => {
    expect(kinds(reply, {}, [step('ask_team', { ok: true }), step('submit_lead', { ok: true })]).filter((k) => k === 'human')).toEqual([]);
  });
});

describe('checkUnpromptedAi (3d)', () => {
  const quiet = { announceAi: false, trailingWords: 'Скільки коштує ведення TikTok?', agencyTexts: DEMO_AGENCY_NOTES };

  it('flags a reply that brings up being an AI when the store switched announcing off', () => {
    expect(checkUnpromptedAi('Вітаю! Я AI-асистент агенції. Ведення TikTok — від 18 000 грн.', quiet)).toEqual([
      expect.objectContaining({ rule: 'ai_unprompted', match: 'ai' }),
    ]);
    expect(checkUnpromptedAi('Як бот, я не можу назвати точну дату.', quiet).map((v) => v.match)).toEqual(['бот']);
    expect(checkUnpromptedAi('Я працюю на штучному інтелекті.', quiet).map((v) => v.match)).toEqual(['штучному інтелекті']);
  });

  it('passes it when the store announces, or the contact asked what they are talking to', () => {
    const reply = 'Я AI-асистент агенції, можу покликати когось із команди.';
    expect(checkUnpromptedAi(reply, { ...quiet, announceAi: true })).toEqual([]);
    for (const asked of ['А ви бот?', 'я говорю з людиною?', 'Это ИИ отвечает?', 'це автовідповідь?', 'чат gpt?']) {
      expect(checkUnpromptedAi(reply, { ...quiet, trailingWords: asked })).toEqual([]);
    }
  });

  it("passes a word the agency's own sheet or notes use, and a reply without any", () => {
    expect(checkUnpromptedAi('AI-відео — від 9 000 грн.', { ...quiet, agencyTexts: 'AI-відео: ролики з нейромережами' })).toEqual([]);
    expect(checkUnpromptedAi('Я бот.', { ...quiet, agencyTexts: 'AI-відео: ролики з нейромережами' }).map((v) => v.match)).toEqual(['бот']);
    expect(checkUnpromptedAi('Вітаємо! Ведення TikTok — від 18 000 грн на місяць. Для якого бізнесу?', quiet)).toEqual([]);
    expect(checkUnpromptedAi('Ми робимо роботу якісно: ботанічний сад теж знімали.', quiet)).toEqual([]);
  });
});
