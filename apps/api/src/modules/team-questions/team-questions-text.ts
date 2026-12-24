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
export const HOW_TO_ANSWER = 'Відповісти: /answer ваш текст, у відповідь на це повідомлення';

export const USAGE_TEXT =
  'Напишіть відповідь після команди: /answer ваш текст. Надішліть її у відповідь на повідомлення з питанням, щоб ' +
  'AI-агент знав, на яке.';
export const READ_FAILED_TEXT =
  "⚠️ Не вдалося прочитати відповідь. Нічого не надіслано й не запам'ятано. Спробуйте ще раз за хвилину.";
/** An error part-way through: some of it may have been saved, so the team checks before sending it again. */
export const PROCESSING_FAILED_TEXT =
  '⚠️ Не вдалося обробити відповідь до кінця. Перевірте розмову в адмінці, перш ніж надсилати її ще раз.';
/**
 * A plain reply to a question (or its reminder) isn't read as an answer: a teammate's aside would reach the client. The
 * bot only says how to answer, and nothing is sent or kept.
 */
export const PLAIN_REPLY_HINT =
  'Щоб AI-агент передав це клієнту, напишіть у відповідь на питання: /answer ваш текст. Без /answer повідомлення не ' +
  'читається, нічого не надіслано.';
export const SEVERAL_STORES_TEXT =
  'Цей чат підключено до кількох магазинів. Надішліть /answer у відповідь на повідомлення з питанням.';
export const NOTHING_OPEN_TEXT = 'Відкритих питань від AI-агента зараз немає.';
export const NOTHING_DONE = "Нічого не надіслано й не запам'ятано.";

/** «Олена @olena.cafe», or «контакт без імені». */
export function contactLabel(c: { fullName: string | null; username: string | null }): string {
  return [c.fullName?.trim(), c.username && `@${c.username}`].filter(Boolean).join(' ') || 'контакт без імені';
}

/** The check is silent (stage 3f): the team knows the contact is waiting on them. */
export const WAITING_LINE = 'Клієнт поки без відповіді: AI-агент напише йому, щойно ви відповісте.';

/**
 * What the team is asked, first, then who asks and in what words. A reminder replies to the question's message, which
 * Telegram shows above it, so a delivered question's reminder leaves the contact's words out.
 */
function questionBlock(q: QuestionCopy, withWords = true): string[] {
  const said = withWords && q.contactWords ? inlineWords(q.contactWords, 300) : '';
  const asked = q.question?.trim() ? cut(q.question, 500) : '';
  return [...(asked ? [asked] : []), '', `Клієнт: ${q.contact}`, ...(said ? [`«${said}»`] : [])];
}

/** «❓ AI-агенту потрібна відповідь (№12)»: the question, to the store's Telegram chats. */
export function questionText(q: QuestionCopy, link: string | null): string {
  return [
    `❓ AI-агенту потрібна відповідь (№${q.number})`,
    ...questionBlock(q),
    '',
    WAITING_LINE,
    HOW_TO_ANSWER,
    ...(link ? [link] : []),
  ].join('\n');
}

/**
 * «⏰ Клієнт чекає вже годину (№12)»: once, an hour after a live question still open (stage 3f), as a reply to it. A
 * question that never reached the chats carries the contact's words too.
 */
export function earlyReminderText(q: QuestionCopy & { delivered: boolean }, link: string | null): string {
  return [
    `⏰ Клієнт чекає вже годину (№${q.number})`,
    ...questionBlock(q, !q.delivered),
    '',
    'AI-агент відповість, щойно ви напишете.',
    HOW_TO_ANSWER,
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
export function noticeText(n: NoticeCopy, link: string | null, { late = false }: { late?: boolean } = {}): string {
  const said = n.contactWords ? wordsBlock(n.contactWords, 1000) : '';
  return cutMessage(
    [
      ...(late ? ['⏰ Надіслано із запізненням: Telegram не прийняв одразу'] : []),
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
 * «⏰ Лишилося 4 год, щоб відповісти клієнту (№12)»: once, 4 hours before Instagram's window closes, as a reply to the
 * question. A question that never reached the chats carries the contact's words too.
 */
export function reminderText(q: QuestionCopy & { hoursLeft: number; delivered: boolean }, link: string | null): string {
  const hours = Math.max(1, Math.round(q.hoursLeft));
  return [
    `⏰ Лишилося ${hours} год, щоб відповісти клієнту (№${q.number})`,
    ...questionBlock(q, !q.delivered),
    '',
    'Потім Instagram не дасть AI-агенту написати, і чат перейде до менеджера.',
    HOW_TO_ANSWER,
    ...(link ? [link] : []),
  ].join('\n');
}

/** «⌛ Питання закрито без відповіді (№12)»: Instagram's 24 hours passed; the chat goes to a manager. */
export function expiredText(q: QuestionCopy, link: string | null): string {
  return [
    `⌛ Питання закрито без відповіді (№${q.number})`,
    ...questionBlock(q, false),
    '',
    'Минуло 24 години після останнього повідомлення клієнта, і Instagram уже не дає AI-агенту написати. Чат тепер ' +
      'веде менеджер: напишіть клієнту самі.',
    ...(link ? [link] : []),
  ].join('\n');
}

/**
 * The bot's lines for a question the team's message answered or closed: who it is about first, then what happens. The
 * question's number is left out where the message is a reply to it, so the only «№» in a confirmation is the notes
 * line's. `answer` is the reply the reader drew for the contact; the agent words it in its own reply.
 */
export const answerLines = {
  passing: (q: Pick<QuestionCopy, 'contact'>, answer: string) =>
    `✅ ${q.contact}\nAI-агент зараз передасть клієнту: «${answer}»`,
  updated: (q: Pick<QuestionCopy, 'contact'>, answer: string) =>
    `✅ ${q.contact}: відповідь оновлено\nAI-агент зараз передасть клієнту: «${answer}»`,
  /** The conversation is with a manager: the agent passes the answer on once the contact writes again. */
  waiting: (q: Pick<QuestionCopy, 'contact'>, answer: string) =>
    `✅ ${q.contact}: відповідь збережено\nЧат зараз веде менеджер, тож AI-агент передасть її, коли клієнт напише ` +
    `знову: «${answer}»`,
  relayed: (q: Pick<QuestionCopy, 'number'>, link: string | null) =>
    `ℹ️ Відповідь на питання №${q.number} уже передано клієнту. Щоб виправити, напишіть клієнту самі${link ? `: ${link}` : '.'}`,
  taken: (q: Pick<QuestionCopy, 'contact'>, link: string | null) =>
    `👤 ${q.contact}: чат ваш, AI-агент у ньому не відповідає.${link ? ` ${link}` : ''}`,
  closed: (q: Pick<QuestionCopy, 'number'>) => `ℹ️ Питання №${q.number} уже закрито: чат веде менеджер.`,
  late: (q: Pick<QuestionCopy, 'contact'>, link: string | null) =>
    `⌛ ${q.contact}: відповідь не надіслано. Минуло 24 години після останнього повідомлення клієнта, і Instagram ` +
    `уже не дає AI-агенту написати. Напишіть клієнту самі${link ? `: ${link}` : '.'}`,
};

/**
 * «💾 Запам'ятав для всіх клієнтів: «…»» for a store-wide answer (a line in the agency's notes), «💾 Запам'ятав тільки
 * для цього клієнта (…): «…»» for a lead's: the exact line kept, then its number with the one command it needs (forget,
 * and widen for a lead's). Names aren't declined, so the lead is named in brackets.
 */
export function keptLine(fact: KeptCopy): string {
  const replaced = fact.replaced != null ? `, замість №${fact.replaced}` : '';
  const forget = `Прибрати: /answer забудь №${fact.number}`;
  if (fact.scope === 'store') {
    return `💾 Запам'ятав для всіх клієнтів: «${fact.text}»\nЦе рядок №${fact.number} у нотатках агенції${replaced}. ${forget}`;
  }
  const whom = `тільки для цього клієнта${fact.contact ? ` (${fact.contact})` : ''}`;
  const widen = fact.widenHint ? `Для всіх клієнтів: /answer зроби №${fact.number} для всіх · ` : '';
  return `💾 Запам'ятав ${whom}: «${fact.text}»\nЦе факт №${fact.number}${replaced}. ${widen}${forget}`;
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
  const [only] = open;
  const openPart =
    open.length === 1
      ? ['', `Відкрите питання №${only.number} · ${only.contact}:`, `«${inlineWords(only.contactWords || only.question || '', 300)}»`]
      : open.length > 1
        ? ['', 'Відкриті питання:', ...openLines(open)]
        : [];
  return cutMessage(
    [
      '🤔 Не зрозумів повідомлення, тож нічого не зробив.',
      ...openPart,
      '',
      'Що можна написати:',
      '/answer ваш текст: відповідь клієнту',
      "/answer запам'ятай для всіх: …: додати в нотатки агенції",
      "/answer покажи, що пам'ятаєш: список запам'ятаного",
    ].join('\n'),
  );
}

/** Telegram's limit for one message. */
function cutMessage(text: string): string {
  return text.length > 4000 ? `${text.slice(0, 3990)}\n…` : text;
}
