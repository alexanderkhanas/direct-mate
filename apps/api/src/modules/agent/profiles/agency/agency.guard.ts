import type { GroundingViolation, StyleViolation } from '../../agent.types';
import { allNumbers, checkPromises, DRAFT_SAVED, parseNumber } from '../../guards/grounding.guard';
import { PROMPT_CANARY } from '../../prompt/system-prompt';
import { collectEffects, collectFacts } from '../../turn-facts';
import { HANDOFF_TOOL } from '../../tools';
import { configTexts, type AgencyConfig } from './agency-config';

/**
 * The agency agent's grounding check (docs/agency-agent/design.md §3.9), on the primitives of the shop's
 * `grounding.guard.ts`. Sizes, colours, titles and order claims are the shop's and don't apply.
 *
 * - Prices in UAH or USD («18 000 грн», «18 тис. грн», «$800»): a configured amount, a number in the store notes or
 *   any config text, or a number in the contact's latest words.
 * - Links, @handles, phones and emails: the agency's own (config, notes) or the contact's (anything they wrote).
 * - The agent never claims to be a person («я людина», «я не бот», «я менеджер»), whatever the store's switch (3d).
 * - Claims: a call is never «booked» (no calendar before stage 4); «передала вашу заявку команді» needs submit_lead
 *   this turn, a handoff, or a brief that already went to the team; «записала / зберегла» needs a successful
 *   update_brief; «уточню в команди» needs ask_team this turn, or a question to the team open or answered here (stage
 *   3c); anything else said to have gone to the team («передали ваші правки команді») needs something this turn that
 *   passed it on: tell_team, ask_team, submit_lead, an addition to the brief, or a handoff (stage 3e).
 * - Promises and percentages as in the shop's check, with the config's texts counted as notes; the prompt canary.
 * - What the team said (the answers this turn passes on, the kept facts) counts like the store notes (stage 3c).
 */

interface StepLike {
  toolResults: Array<{ toolName: string; output: unknown }>;
}

export interface AgencyGuardInput {
  config: AgencyConfig;
  knowledgeDoc: string | null;
  /** Everything the contact typed or dictated in this conversation's history. */
  contactWords: string;
  /** What the contact wrote since the last reply. */
  trailingWords: string;
  /** The conversation's brief went to the team before this turn. */
  submittedBefore: boolean;
  /** What the team said: the answers this turn passes on, and the facts kept for the store and this contact. */
  teamTexts?: string[];
  /** A question to the team is open in this conversation, or its answer is passed on this turn. */
  teamAsked?: boolean;
}

/**
 * An amount: «18 000», «2,600» or «2.600» (thousands grouped by a space, a comma or a dot: an owner types prices as
 * they like), or plain digits; then a decimal part of one or two digits («1,5 тис»).
 */
const AMOUNT = String.raw`(\d{1,3}(?:[   ]\d{3})+|\d{1,3}(?:[.,]\d{3})+(?!\d)|\d+)(?:[.,](\d{1,2}))?`;
/** Thousands grouped by a comma or a dot, which `allNumbers` reads as two numbers. */
const GROUPED = /\d{1,3}(?:[.,]\d{3})+(?!\d)/g;
/** The whole part of an amount: grouping taken out. */
const wholeOf = (raw: string): number => parseNumber(raw.replace(/[.,]/g, ''));
const THOUSANDS = String.raw`(?:\s*(тис\.?|тисяч\p{L}*|k|к)(?![\p{L}]))?`;
const UAH = String.raw`(?:грн|гривень|гривні|гривня|₴|uah)`;
const USD = String.raw`(?:\$|usd|дол(?:\.|ар\p{L}*)?)`;
/** «18 000 грн», «18 тис. грн», «18к грн», «800 $», «800 доларів». */
const PRICE_AFTER = new RegExp(`${AMOUNT}${THOUSANDS}\\s*(?:${UAH}|${USD})(?![\\p{L}])`, 'giu');
/** «$800», «$1,5 тис». */
const PRICE_BEFORE = new RegExp(`\\$\\s?${AMOUNT}${THOUSANDS}`, 'giu');
/** «20 тисяч», «20 тис.», «20к»: a number said in thousands. */
const IN_THOUSANDS = new RegExp(`${AMOUNT}\\s*(?:тис\\.?|тисяч\\p{L}*|k|к)(?![\\p{L}])`, 'giu');

/**
 * Every number in a text, one grouped by a comma or a dot («$2,600») also whole, and one said in thousands («бюджет
 * 20 тисяч») also as 20 000.
 */
function numbersIn(text: string): number[] {
  const grouped = (text.match(GROUPED) ?? []).map(wholeOf);
  const thousands = [...text.matchAll(IN_THOUSANDS)].map(
    (m) => (wholeOf(m[1]) + (m[2] ? Number(`0.${m[2]}`) : 0)) * 1000,
  );
  return [...allNumbers(text), ...grouped, ...thousands];
}

/** «записала вас на дзвінок», «забронювала», «дзвінок підтверджено»: a call booked, which the agent can't do. */
const CALL_BOOKED =
  /(?<!\p{L})(?:забронюва\p{L}*|заброньован\p{L}*|записал\p{L}*\s+(?:вас\s+)?на\s+(?:дзвінок|зустріч|консультаці\p{L}*|созвон)|призначил\p{L}*\s+(?:дзвінок|зустріч)|(?:дзвінок|зустріч)\s+(?:підтверджено|призначено|заплановано|заброньовано))(?!\p{L})/iu;

/** «передала вашу заявку команді», «ваш запит уже в менеджера»: the request is with the team. */
const LEAD_PASSED =
  /(?<!\p{L})(?:передал\p{L}*|передано|передаю|відправил\p{L}*|надіслал\p{L}*)\s+(?:(?:вашу|ваш|ваші|цю|ці)\s+)?(?:заявк\p{L}*|бриф\p{L}*|запит\p{L}*|контакт\p{L}*|дані|інформаці\p{L}*|нік\p{L}*)\s+(?:(?:нашій|нашим|нашому)\s+)?(?:команд\p{L}*|менеджер\p{L}*|продюсер\p{L}*)(?!\p{L})/iu;
const LEAD_PASSED_ALL = new RegExp(LEAD_PASSED.source, 'giu');

/** A verb saying something went somewhere: done, being done or about to be («передали», «передаю», «передам»). */
const TOLD_VERB = String.raw`(?:передав|передал\p{L}*|передано|переда(?:ю|ємо|м|мо)|переслав|переслал\p{L}*|переслано|перешл(?:ю|емо)|відправив|відправил\p{L}*|відправлено|надіслав|надіслал\p{L}*|надіслано|скинув|скинул\p{L}*)`;
/**
 * The team as the one it went to: the dative («команді», «менеджеру») or «до команди». Not «в команду»: «передам ваше
 * запитання в команду разом із заявкою» is the brief's offer.
 */
const TOLD_TO = String.raw`(?:(?:нашій|нашим|нашому)\s+)?(?:команді|менеджер(?:у|ові|ці|ам|кам)|продюсер(?:у|ові|ці|ам)|колегам|до\s+(?:нашої\s+)?команди|до\s+(?:нашого\s+)?менеджера)`;
/**
 * «передали ваші правки команді», «передала менеджеру», «команді вже передали», «передам команді»: what the contact
 * sent went to the team (stage 3e). A finite verb, not negated, so an offer («можу передати команді») or «не
 * передаємо» isn't a claim, and the team as the receiver, so «команда вам напише» isn't either.
 */
const TOLD = new RegExp(
  String.raw`(?<!\p{L})(?:(?<!(?:не|ні)\s+)${TOLD_VERB}(?:\s+[^\s.!?…]+){0,4}?\s+${TOLD_TO}|${TOLD_TO}(?:\s+[^\s.!?…]+){0,2}?\s+${TOLD_VERB})(?!\p{L})`,
  'giu',
);
/** Their request or brief, the lead check's subject: «ваш запит уже передали команді». Not «запитання», a question. */
const LEAD_OBJECT = /(?<!\p{L})(?:заявк\p{L}*|бриф\p{L}*|запит(?!анн)\p{L}*|контакт\p{L}*|дані|інформаці\p{L}*|нік(?:а|у|ом|и)?)(?!\p{L})/iu;
/** What this turn passed on to the team: a message, a question, the brief or an addition to it (a handoff counts too). */
const PASSED_ON: ReadonlySet<string> = new Set(['tell_team', 'ask_team', 'submit_lead', 'lead_update']);

/** «передам», «перешлемо»: a promise to pass it on, not a claim that it went. */
const TOLD_FUTURE = /(?<!\p{L})(?:переда(?:м|мо)|перешл(?:ю|емо))(?!\p{L})/iu;

/**
 * The «went to the team» claims in a text, each with whether its sentence is about their request or brief, and whether
 * it is a promise in the future tense.
 */
function toldClaims(text: string): Array<{ value: string; aboutLead: boolean; future: boolean }> {
  return [...text.matchAll(TOLD)].map((m) => {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const from = Math.max(...['.', '!', '?', '\n'].map((stop) => text.lastIndexOf(stop, start))) + 1;
    const next = text.slice(end).search(/[.!?\n]/);
    const sentence = text.slice(from, next < 0 ? text.length : end + next);
    return { value: m[0].trim(), aboutLead: LEAD_OBJECT.test(sentence), future: TOLD_FUTURE.test(m[0]) };
  });
}

/**
 * «уточню в команди», «запитаю в менеджера», «перевірю з колегами»: the agent says it is checking with the team. Verb
 * forms only («запитання в команду» is a noun), and not an offer («можу уточнити в команди»).
 */
const TEAM_ASKED =
  /(?<!(?:можу|можемо|можна|могла\s+б|міг\s+би|могли\s+б)\s+)(?<!\p{L})(?:уточн(?:ю|юю|имо|юємо|ила|или|ив)|(?:пере)?(?:за|с)?пита(?:ю|ємо|ла|ли|в)|дізна(?:юся|юсь|ємося|ємось|лася|лись|лися|вся)|перевір(?:ю|имо|ила|или|ив))\s+(?:це\s+|ще\s+|все\s+|усе\s+|для\s+вас\s+)?(?:в|у|з|із|зі|від)\s+(?:нашої\s+|нашого\s+|наших\s+|нашими\s+)?(?:команд\p{L}*|менеджер\p{L}*|колег\p{L}*|продюсер\p{L}*)(?!\p{L})/iu;

const wholeWords = (parts: string[], flags = 'iu') =>
  new RegExp(parts.map((p) => `(?<!\\p{L})(?:${p})(?!\\p{L})`).join('|'), flags);

/**
 * «я людина», «я не бот», «я менеджер», «з вами спілкується менеджер», «мене звати Оля»: the reply claims the agent is a
 * person (stage 3d), whatever the store's switch. Nouns in the nominative only, so «я менеджеру передам» passes, and
 * «наш менеджер напише вам» or «я AI-асистент» never match.
 */
const HUMAN_CLAIM = wholeWords([
  String.raw`я\s+(?:[—–-]\s*)?(?:(?:жива|живий|справжня|справжній|реальна|реальний|звичайна|звичайний)\s+)?людина`,
  String.raw`я\s+не\s+(?:є\s+)?(?:бот|робот|чат-?бот|ai|ші|штучн\p{L}*|програм\p{L}*|асистент\p{L}*|нейромереж\p{L}*)`,
  String.raw`я\s+(?:[—–-]\s*)?(?:(?:ваш|ваша|персональний|персональна)\s+)?(?:менеджер(?:ка)?|співробітни(?:к|ця)|працівни(?:к|ця)|продюсер(?:ка)?|адміністратор(?:ка)?)`,
  String.raw`(?:з\s+вами|вам)\s+(?:спілкується|пише|говорить|відповідає|на\s+зв['’ʼ]язку)\s+(?:(?:живий|жива|справжній|справжня|наш|наша)\s+)?(?:менеджер(?:ка)?|людина|співробітни(?:к|ця))`,
  String.raw`ви\s+(?:спілкуєте?с[ья]|розмовляєте|говорите|листуєте?с[ья])\s+(?:з|із|зі)\s+(?:(?:живою|справжньою|реальною)\s+)?(?:людиною|менеджер(?:ом|кою))`,
  String.raw`(?:це|тут)\s+не\s+(?:бот|робот|чат-?бот|ai|ші)`,
  String.raw`мене\s+звати\s+(?!ai|ші|асистент|помічни)\p{L}+`,
]);

/** Words that bring up the agent being an AI, which a store that switched announcing off doesn't want unprompted. */
const AI_WORDS = wholeWords(
  [
    'ai',
    'ші',
    String.raw`штучн\p{L}*\s+інтелект\p{L}*`,
    String.raw`чат-?бот\p{L}*`,
    String.raw`бот(?:а|у|ом|і|и|ів|ам|ами|ах)?`,
    String.raw`нейромереж\p{L}*`,
  ],
  'giu',
);
const aiWordsIn = (text: string) => new Set([...text.matchAll(AI_WORDS)].map((m) => m[0].toLowerCase().replace(/\s+/g, ' ')));

/** The contact's words ask what they are talking to («ви бот?», «я говорю з людиною?», «это ИИ?»). */
const ASKED_ABOUT_AI = wholeWords([
  'ai',
  'ші',
  'ии',
  String.raw`штучн\p{L}*`,
  String.raw`искусствен\p{L}*`,
  String.raw`(?:чат-?)?бот\p{L}*`,
  String.raw`робот\p{L}*`,
  String.raw`людин\p{L}*`,
  String.raw`человек\p{L}*`,
  String.raw`жив(?:а|ий|ою|ой|ая|им)`,
  String.raw`справжн\p{L}*`,
  String.raw`(?:chat\s*)?gpt`,
  String.raw`нейро\p{L}*`,
  String.raw`автовідпові\p{L}*`,
  String.raw`автоответ\p{L}*`,
  String.raw`автоматичн\p{L}*`,
  String.raw`автоматическ\p{L}*`,
]);

/**
 * A store that switched `style.announceAi` off: a reply that brings up being an AI, a bot or a neural network when the
 * contact's new words didn't ask. A word the agency's own sheet or notes use (an «AI-відео» service) is its business,
 * not a disclosure, and passes. A style problem, so it is regenerated once and then sent: saying it hides nothing, it
 * only goes against the store's wish (stage 3d).
 */
export function checkUnpromptedAi(
  reply: string,
  input: { announceAi: boolean; trailingWords: string; agencyTexts: string },
): StyleViolation[] {
  if (input.announceAi || ASKED_ABOUT_AI.test(input.trailingWords)) return [];
  const own = aiWordsIn(input.agencyTexts);
  const found = [...aiWordsIn(reply)].find((word) => !own.has(word));
  if (!found) return [];
  return [
    {
      rule: 'ai_unprompted',
      match: found,
      fix: "this agency doesn't introduce you as an AI: leave it out unless they ask what you are, and write as the agency («ми»)",
    },
  ];
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const URL_LIKE =
  /(?:https?:\/\/|www\.)[^\s«»"'<>()]+|(?<![\p{L}\p{N}@.\/])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|ua|app|io|me|info|biz|site|online|store|link|ly|be)(?:\/[^\s«»"'<>()]*)?/giu;
const HANDLE = /(?<![\p{L}\p{N}_.@\/])@([a-z0-9_.]{2,30})(?![\p{L}\p{N}_])/giu;
const PHONE = /(?<![\d+])\+?\d[\d\s().-]{7,}\d(?!\d)/g;
/** Words that could be a nick the contact wrote without @. */
const BARE_HANDLE = /(?<![\p{L}\p{N}_.])[a-z][a-z0-9_.]{2,31}(?![\p{L}\p{N}_])/giu;

const normUrl = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[.,;:!?»)]+$/, '')
    .replace(/\/+$/, '');

interface ContactDetails {
  urls: string[];
  handles: string[];
  emails: string[];
  phones: string[];
}

/** The links, @handles, emails and phones in a text, normalised for comparison. */
export function contactDetailsIn(text: string, opts: { bareHandles?: boolean } = {}): ContactDetails {
  const emails = (text.match(EMAIL) ?? []).map((e) => e.toLowerCase());
  let rest = text.replace(EMAIL, ' ');
  const urls = (rest.match(URL_LIKE) ?? []).map(normUrl);
  // A t.me or instagram.com link names a handle too.
  const linked = urls.flatMap((u) => u.match(/^(?:t\.me|instagram\.com|tiktok\.com\/@?)\/?@?([a-z0-9_.]+)/)?.slice(1) ?? []);
  rest = rest.replace(URL_LIKE, ' ');
  const handles = [...rest.matchAll(HANDLE)].map((m) => m[1].toLowerCase().replace(/\.+$/, ''));
  const bare = opts.bareHandles ? (rest.match(BARE_HANDLE) ?? []).map((h) => h.toLowerCase()) : [];
  // A phone starts with +, 380 or a local 0; «18 000 - 26 000» is a price range, not a number to call.
  // Typed as a plain list: on `RegExpMatchArray | never[]`, `filter`'s parameter can resolve to `never` (ts-node did).
  const phoneLike: string[] = rest.match(PHONE) ?? [];
  const phones = phoneLike
    .filter((p) => /^\+|^\(?0|^380/.test(p.trim()))
    .map((p) => p.replace(/\D/g, ''))
    .filter((d) => d.length >= 10 && d.length <= 13)
    .map((d) => d.slice(-9));
  return { urls, handles: [...handles, ...linked, ...bare], emails, phones };
}

function amountsIn(text: string): Array<{ raw: string; value: number }> {
  const found: Array<{ raw: string; value: number }> = [];
  for (const pattern of [PRICE_AFTER, PRICE_BEFORE]) {
    for (const m of text.matchAll(pattern)) {
      const base = wholeOf(m[1]) + (m[2] ? Number(`0.${m[2]}`) : 0);
      found.push({ raw: m[0].trim(), value: m[3] ? base * 1000 : base });
    }
  }
  return found;
}

export function checkAgencyGrounding(reply: string, steps: StepLike[], input: AgencyGuardInput): GroundingViolation[] {
  const violations: GroundingViolation[] = [];
  const texts = configTexts(input.config);
  // What the team said counts like the notes: their answers and kept facts carry prices, links and offers.
  const notes = [input.knowledgeDoc ?? '', ...texts, ...(input.teamTexts ?? [])].join('\n');
  const { effects, handoff } = collectEffects(steps);

  // Claims: saying something was done must match a tool that did it.
  const booked = reply.match(CALL_BOOKED);
  if (booked) violations.push({ kind: 'call', value: booked[0] });
  const human = reply.match(HUMAN_CLAIM);
  if (human) violations.push({ kind: 'human', value: human[0] });
  const checking = reply.match(TEAM_ASKED);
  if (checking && !input.teamAsked && !effects.some((e) => e.type === 'ask_team')) {
    violations.push({ kind: 'team', value: checking[0] });
  }
  const passed = reply.match(LEAD_PASSED);
  if (passed && !input.submittedBefore && !handoff && !effects.some((e) => e.type === 'submit_lead')) {
    violations.push({ kind: 'lead', value: passed[0] });
  }
  // Anything else said to have gone to the team (3e), the lead check's phrases left to it: something this turn passed
  // it on. A sentence about their request or brief («ваш запит уже передали команді») is also true once it went earlier,
  // and a promise about it («залиште нік — і я передам ваш запит команді») is the lead flow: submit_lead follows.
  const passedOn = !!handoff || effects.some((e) => PASSED_ON.has(e.type));
  const told = toldClaims(reply.replace(LEAD_PASSED_ALL, ' ')).find(
    (c) => !passedOn && !(c.aboutLead && (input.submittedBefore || c.future)),
  );
  if (told) violations.push({ kind: 'told', value: told.value });
  const saved = reply.match(DRAFT_SAVED);
  const briefSaved = steps.some((s) =>
    s.toolResults.some((r) => r.toolName === 'update_brief' && (r.output as { ok?: boolean } | null)?.ok === true),
  );
  if (saved && !briefSaved) violations.push({ kind: 'draft', value: saved[0] });

  // Prices: only numbers the agency wrote (the services' prices are among its texts), or the contact's.
  const allowed = new Set([...numbersIn(notes), ...numbersIn(input.trailingWords)].map((n) => Math.round(n * 100)));
  const seenPrices = new Set<string>();
  for (const { raw, value } of amountsIn(reply)) {
    if (allowed.has(Math.round(value * 100)) || seenPrices.has(raw)) continue;
    seenPrices.add(raw);
    violations.push({ kind: 'price', value: raw });
  }

  // Links, handles, emails, phones: the agency's own or the contact's.
  const own = contactDetailsIn(notes);
  const theirs = contactDetailsIn(input.contactWords, { bareHandles: true });
  const known = {
    urls: new Set([...own.urls, ...theirs.urls]),
    handles: new Set([...own.handles, ...theirs.handles]),
    emails: new Set([...own.emails, ...theirs.emails]),
    phones: new Set([...own.phones, ...theirs.phones]),
  };
  const said = contactDetailsIn(reply);
  for (const url of said.urls) if (!known.urls.has(url)) violations.push({ kind: 'link', value: url });
  for (const handle of new Set(said.handles)) if (!known.handles.has(handle)) violations.push({ kind: 'link', value: `@${handle}` });
  for (const email of said.emails) if (!known.emails.has(email)) violations.push({ kind: 'link', value: email });
  for (const phone of said.phones) if (!known.phones.has(phone)) violations.push({ kind: 'link', value: `…${phone.slice(-4)}` });

  // Promises and percentages: the store notes and the config's texts are what the agency offers.
  const toolOutputs = steps.flatMap((s) => s.toolResults.filter((r) => r.toolName !== HANDOFF_TOOL).map((r) => r.output));
  violations.push(...checkPromises(reply, collectFacts(toolOutputs), notes));
  if (reply.includes(PROMPT_CANARY)) violations.push({ kind: 'leak', value: PROMPT_CANARY });
  return violations;
}
