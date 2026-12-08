/**
 * What the AI agent's Telegram bot says about the team's questions (stage 3c): the question, the reminder, the expiry,
 * and its answers to «/answer …»; since stage 3e also the one-way message about a current client (`noticeText`).
 * Plain text, no parse mode: contacts' words and the team's are quoted as they are. Owner-facing copy calls it
 * «AI-агент».
 */

export interface QuestionCopy {
  number: number;
  /** «Олена @olena.cafe». */
  contact: string;
  /** The agent's question for the team. */
  question: string | null;
  /** What the contact wrote. */
  contactWords: string | null;
}

export interface KeptCopy {
  number: number;
  scope: 'store' | 'contact';
  text: string;
  /** The fact this one replaced. */
  replaced?: number | null;
  /** The contact a lead's fact is about. */
  contact?: string | null;
  /** The team can widen it: «/answer зроби №N для всіх». */
  widenHint?: boolean;
}

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * The contact's words on one line. They are their messages since the last reply, one per line: a « / » keeps them
 * apart, so «Дякую, подивимось» and the edits after it don't read as one sentence.
 */
const inlineWords = (text: string, max: number) => cut(text.split(/\s*\n\s*/).filter(Boolean).join(' / '), max);

/** The contact's words with their line breaks kept (blank lines dropped): a message the team reads in full. */
const wordsBlock = (text: string, max: number) => {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return lines.length > max ? `${lines.slice(0, max)}…` : lines;
};

/** How to answer: in a group with privacy mode on, a reply to the bot's message always reaches it. */
export const HOW_TO_ANSWER = 'Відповісти: /answer і ваш текст, у відповідь на це повідомлення.';

export const USAGE_TEXT =
  'Напишіть відповідь після команди: /answer ваш текст. Надішліть її у відповідь на повідомлення з питанням, щоб ' +
  'AI-агент знав, на яке.';
export const READ_FAILED_TEXT =
  "⚠️ Не вдалося прочитати відповідь. Нічого не надіслано й не запам'ятано. Спробуйте ще раз за хвилину.";
/** An error part-way through: some of it may have been saved, so the team checks before sending it again. */
export const PROCESSING_FAILED_TEXT =
  '⚠️ Не вдалося обробити відповідь до кінця. Перевірте розмову в адмінці, перш ніж надсилати її ще раз.';
export const SEVERAL_STORES_TEXT =
  'Цей чат підключено до кількох магазинів. Надішліть /answer у відповідь на повідомлення з питанням.';
export const NOTHING_OPEN_TEXT = 'Відкритих питань від AI-агента зараз немає.';
export const NOTHING_DONE = "Нічого не надіслано й не запам'ятано.";
export const CORRECT_HINT = "Виправити: /answer забудь №… · Показати все: /answer покажи, що пам'ятаєш";

/** «Олена @olena.cafe», or «контакт без імені». */
export function contactLabel(c: { fullName: string | null; username: string | null }): string {
  return [c.fullName?.trim(), c.username && `@${c.username}`].filter(Boolean).join(' ') || 'контакт без імені';
}

/** The check is silent (stage 3f): the team knows the contact is waiting on them. */
export const WAITING_LINE = 'Клієнт ще не отримав відповіді: AI-агент напише йому, щойно ви відповісте.';

/** «❓ Питання №12 від AI-агента»: the question, to the store's Telegram chats. */
export function questionText(q: QuestionCopy, link: string | null): string {
  const said = q.contactWords ? inlineWords(q.contactWords, 300) : '';
  return [
    `❓ Питання №${q.number} від AI-агента`,
    `👤 ${q.contact}${said ? `: «${said}»` : ''}`,
    `AI-агент питає: ${cut(q.question ?? '', 500)}`,
    WAITING_LINE,
    '',
    HOW_TO_ANSWER,
    ...(link ? [link] : []),
  ].join('\n');
}

/**
 * «⏰ №12: клієнт чекає вже годину»: once, an hour after a live question still open (stage 3f), as a reply to it. A
 * question that never reached the chats is repeated in full.
 */
export function earlyReminderText(q: QuestionCopy & { delivered: boolean }, link: string | null): string {
  return [
    `⏰ №${q.number} · ${q.contact}: клієнт чекає вже годину й поки нічого не отримав. AI-агент відповість, щойно ви напишете.`,
    ...(q.delivered ? ['', HOW_TO_ANSWER] : ['', questionText(q, null)]),
    ...(link ? [link] : []),
  ].join('\n');
}

/** A current client's message the team must act on (stage 3e). */
export interface NoticeCopy {
  /** «Олена @olena.cafe». */
  contact: string;
  /** The agent's note: what the team needs to know or do. */
  note: string;
  /** What the client wrote. */
  contactWords: string | null;
}

/**
 * «📌 Клієнт пише»: what a current client sent that the team must act on (edits, an approval, materials), to the
 * store's Telegram chats. No answer is expected: the team replies to the client in Direct. The client's words are the
 * edits themselves, so they are quoted at up to 1000 characters.
 */
export function noticeText(n: NoticeCopy, link: string | null): string {
  const said = n.contactWords ? wordsBlock(n.contactWords, 1000) : '';
  return cutMessage(
    [
      `📌 Клієнт пише: ${n.contact}`,
      cut(n.note, 500),
      ...(said ? [`💬 «${said}»`] : []),
      '',
      'AI-агент відповів, що команда отримала. Відповісти можна в Direct.',
      ...(link ? [link] : []),
    ].join('\n'),
  );
}

/**
 * «⏰ №12 без відповіді»: once, 4 hours before Instagram's window closes. A question that never reached the chats is
 * repeated in full.
 */
export function reminderText(q: QuestionCopy & { hoursLeft: number; delivered: boolean }, link: string | null): string {
  const hours = Math.max(1, Math.round(q.hoursLeft));
  return [
    `⏰ №${q.number} без відповіді. Через ${hours} год AI-агент уже не зможе написати клієнту в Instagram.`,
    ...(q.delivered ? [] : ['', questionText(q, null)]),
    ...(q.delivered ? ['', HOW_TO_ANSWER] : []),
    ...(link ? [link] : []),
  ].join('\n');
}

/** «⌛ №12 закрито без відповіді»: Instagram's 24 hours passed; the chat goes to a manager. */
export function expiredText(q: Pick<QuestionCopy, 'number' | 'contact'>, link: string | null): string {
  return [
    `⌛ №${q.number} закрито без відповіді: минуло 24 години після останнього повідомлення клієнта, і Instagram уже ` +
      'не дає AI-агенту написати.',
    `Напишіть ${q.contact} самі${link ? `: ${link}` : '.'}`,
  ].join('\n');
}

/** The bot's line for a question the team's message answered or closed. */
export const answerLines = {
  passing: (q: Pick<QuestionCopy, 'number' | 'contact'>) => `✅ №${q.number} · ${q.contact}: передаю відповідь.`,
  updated: (q: Pick<QuestionCopy, 'number' | 'contact'>) => `✅ №${q.number} · ${q.contact}: оновив відповідь, передаю.`,
  /** The conversation is with a manager: the agent passes the answer on once the contact writes again. */
  waiting: (q: Pick<QuestionCopy, 'number' | 'contact'>) =>
    `✅ №${q.number} · ${q.contact}: відповідь збережено. Чат зараз веде менеджер, тож AI-агент передасть її, коли ` +
    'клієнт напише знову.',
  relayed: (q: Pick<QuestionCopy, 'number'>, link: string | null) =>
    `ℹ️ №${q.number} уже передано клієнту. Якщо треба виправити, напишіть йому самі${link ? `: ${link}` : '.'}`,
  taken: (q: Pick<QuestionCopy, 'number' | 'contact'>, link: string | null) =>
    `👤 №${q.number} · ${q.contact}: чат ваш, AI-агент у ньому не відповідає.${link ? ` ${link}` : ''}`,
  closed: (q: Pick<QuestionCopy, 'number'>) => `ℹ️ №${q.number} уже закрито: чат веде менеджер.`,
  late: (q: Pick<QuestionCopy, 'number' | 'contact'>, link: string | null) =>
    `⌛ №${q.number}: відповідь не надіслано. Минуло 24 години після останнього повідомлення клієнта, і Instagram ` +
    `уже не дає AI-агенту написати. Напишіть ${q.contact} самі${link ? `: ${link}` : '.'}`,
};

/**
 * «💾 Додав у нотатки агенції, №7: «…»» for a store-wide answer (a line in the agency's notes), «💾 Тільки для цього
 * клієнта (…), факт №7: «…»» for a lead's: the exact line kept, its number, and how to widen a lead's fact. Names aren't
 * declined, so the lead is named in brackets.
 */
export function keptLine(fact: KeptCopy): string {
  const replaced = fact.replaced != null ? ` (замість №${fact.replaced})` : '';
  if (fact.scope === 'store') return `💾 Додав у нотатки агенції, №${fact.number}${replaced}: «${fact.text}»`;
  const whom = `Тільки для цього клієнта${fact.contact ? ` (${fact.contact})` : ''}`;
  const widen = fact.widenHint ? `\nЩоб для всіх: /answer зроби №${fact.number} для всіх` : '';
  return `💾 ${whom}, факт №${fact.number}${replaced}: «${fact.text}»${widen}`;
}

/** «🗑 Прибрав із нотаток агенції №7: «…»» / «🗑 Забув факт №7: «…»». */
export function forgotLine(fact: { number: number; scope: 'store' | 'contact'; text: string }): string {
  return fact.scope === 'store'
    ? `🗑 Прибрав із нотаток агенції №${fact.number}: «${fact.text}»`
    : `🗑 Забув факт №${fact.number}: «${fact.text}»`;
}

/** «📋 У нотатках агенції: …»: the team's numbered lines in the notes, and how many leads have facts of their own. */
export function listText(store: Array<{ number: number; text: string }>, contactCount: number): string {
  const lines = store.length > 0
    ? ['📋 Відповіді команди в нотатках агенції:', ...store.map((f) => `№${f.number} «${cut(f.text, 300)}»`)]
    : ['📋 У нотатках агенції поки немає відповідей команди.'];
  if (contactCount > 0) lines.push('', `Ще для окремих клієнтів: ${contactCount}.`);
  if (store.length > 0) lines.push('', "Прибрати: /answer забудь №… · Додати: /answer запам'ятай для всіх: …");
  lines.push('Нотатки цілком: Налаштування → Знання й тон.');
  return cutMessage(lines.join('\n'));
}

/** The open questions, one line each, for asking back. */
function openLines(open: QuestionCopy[]): string[] {
  return open.map((q) => `№${q.number} · ${q.contact}: «${inlineWords(q.contactWords || q.question || '', 120)}»`);
}

/** «❓ На яке питання ця відповідь?»: several are open and the message named none. */
export function whichQuestionText(open: QuestionCopy[]): string {
  return cutMessage(
    [
      '❓ На яке питання ця відповідь? Відкриті:',
      ...openLines(open),
      '',
      'Надішліть /answer у відповідь на повідомлення з питанням або почніть із номера: /answer №12 ваш текст',
      NOTHING_DONE,
    ].join('\n'),
  );
}

/** «🤔 Не зрозумів…»: the reader couldn't place the message. */
export function unclearText(open: QuestionCopy[]): string {
  return cutMessage(
    [
      `🤔 Не зрозумів, що зробити з цим повідомленням. ${NOTHING_DONE}`,
      ...(open.length > 0 ? ['', 'Відкриті питання:', ...openLines(open)] : []),
      '',
      'Відповісти на питання: /answer у відповідь на його повідомлення.',
      "Запам'ятати для всіх: /answer запам'ятай для всіх: …",
      "Показати, що пам'ятаю: /answer покажи, що пам'ятаєш",
    ].join('\n'),
  );
}

/** Telegram's limit for one message. */
function cutMessage(text: string): string {
  return text.length > 4000 ? `${text.slice(0, 3990)}\n…` : text;
}
