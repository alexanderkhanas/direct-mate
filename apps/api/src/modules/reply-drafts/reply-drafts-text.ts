/**
 * The bot's words about a drafted reply in the store's Telegram chat (hybrid mode, docs/agency-agent stage 6). Plain
 * text, no parse mode: the contact's words and the reply go in as they are. To the store's own team: «AI-агент»,
 * never «бот».
 */
import type { TelegramButton } from '../notifications/telegram.service';
import { contactLabel } from '../team-questions/team-questions-text';

/** The team may ask for this many reworks of one reply; after that they send it or write themselves. */
export const MAX_REWORKS = 5;

/** What a card is built from: the draft's own row, so every state of it reads the same above its last line. */
export interface DraftCopy {
  contact: { fullName: string | null; username: string | null };
  contactWords: string;
  reply: string;
  /** What else goes with the reply, one line each (`extraLines`). */
  extras: string[];
  /** 0 for the first draft, 1 for its first rework. */
  round: number;
  /**
   * A reminder (stage 7): since when the contact hasn't answered the agent, as the card says it («14:02», «12 грудня,
   * 22:00»). Absent for a reply.
   */
  quietSince?: string | null;
}

/** Where a draft is: what the card's last line says and which buttons it keeps. */
export type CardState =
  | { is: 'pending' }
  /** `at`: when it will go («14:32»); null: it is going now. */
  | { is: 'approved'; by: string | null; at: string | null }
  | { is: 'sent'; by: string | null; at: string }
  /** The store was paused mid-send: part of the reply reached the contact. */
  | { is: 'partly' }
  | { is: 'rework'; by: string | null; feedback: string }
  | { is: 'replaced' }
  /** The rework ended without a reply to approve. */
  | { is: 'reworked'; into: 'silence' | 'question' | 'handoff' }
  | { is: 'skipped'; by: string | null }
  | { is: 'stale'; reason: 'contact_wrote' | 'team_answered' }
  | { is: 'cancelled'; reason: 'manager' | 'paused' | 'mode' }
  | { is: 'expired' }
  | { is: 'failed' };

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** A text with its line breaks kept (blank lines dropped), so a list in it still reads as one. */
const block = (text: string, max: number) =>
  cut(
    text
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n'),
    max,
  );

const oneLine = (text: string, max: number) => cut(text.replace(/\s+/g, ' ').trim(), max);
const who = (by: string | null) => (by ? ` (${by})` : '');

export const draftButton = {
  approve: (id: string): TelegramButton => ({ text: '✅ Надіслати', data: `rd:a:${id}` }),
  rework: (id: string): TelegramButton => ({ text: '✏️ Переробити', data: `rd:r:${id}` }),
  skip: (id: string): TelegramButton => ({ text: '🚫 Не надсилати', data: `rd:x:${id}` }),
};

/** The buttons a card keeps in this state: all three while it waits, «Не надсилати» until an approved reply goes. */
export function cardButtons(id: string, state: CardState): TelegramButton[][] | undefined {
  if (state.is === 'pending') return [[draftButton.approve(id), draftButton.rework(id)], [draftButton.skip(id)]];
  if (state.is === 'approved' && state.at) return [[draftButton.skip(id)]];
  return undefined;
}

function stateLine(state: CardState): string {
  switch (state.is) {
    case 'pending':
      return 'Щоб змінити, натисніть «Переробити» або дайте відповідь на це повідомлення.';
    case 'approved':
      return state.at ? `✅ Схвалено${who(state.by)} · надішлю о ${state.at}` : `✅ Схвалено${who(state.by)} · надсилаю`;
    case 'sent':
      return `✅ Надіслано о ${state.at}${state.by ? ` · схвалено: ${state.by}` : ''}`;
    case 'partly':
      return '⏸ AI-агент на паузі: клієнт отримав лише частину цієї відповіді. Решту не надіслано.';
    case 'rework':
      return `✏️ Переробляю за відгуком${who(state.by)}: «${oneLine(state.feedback, 300)}»`;
    case 'replaced':
      return '✏️ Замінено новою чернеткою ↓';
    case 'reworked':
      return state.into === 'question'
        ? '✏️ Після відгуку AI-агент запитав команду й нічого не надсилає клієнту, поки не отримає відповідь.'
        : state.into === 'handoff'
          ? '✏️ Після відгуку AI-агент передав розмову менеджеру й нічого не надсилає клієнту.'
          : '✏️ Після відгуку AI-агент нічого не надсилає клієнту.';
    case 'skipped':
      return `🚫 Не надіслано${who(state.by)}. AI-агент відповість, коли клієнт напише знову.`;
    case 'stale':
      return state.reason === 'team_answered'
        ? '↩️ Команда відповіла на питання AI-агента: готую нову чернетку.'
        : '↩️ Клієнт написав ще: готую нову чернетку.';
    case 'cancelled':
      return state.reason === 'manager'
        ? '👤 Менеджер відповів у Direct: чернетку скасовано.'
        : state.reason === 'paused'
          ? '⏸ AI-агент на паузі: не надіслано.'
          : 'ℹ️ Режим роботи змінено: чернетку скасовано.';
    case 'expired':
      return '⌛ Не надіслано: минуло 24 години, Instagram уже не дасть написати клієнту.';
    case 'failed':
      return '⚠️ Не вдалося надіслати. Напишіть клієнту в Direct.';
  }
}

/**
 * The card: who, what they wrote, what the AI agent would answer, what goes with it, then where the draft is. A
 * reminder (stage 7) says so instead, with since when the contact hasn't answered.
 */
export function cardText(draft: DraftCopy, state: CardState, link: string | null): string {
  const kind = draft.quietSince ? '🔔 Нагадування' : '📝 Чернетка відповіді';
  const title = draft.round > 0 ? `${kind}, варіант ${draft.round + 1}` : kind;
  const lines = [`${title} · ${contactLabel(draft.contact)}`, ''];
  if (draft.quietSince) lines.push(`Клієнт не відповідає з ${draft.quietSince}.`, '');
  else if (draft.contactWords.trim()) lines.push('Клієнт:', `«${block(draft.contactWords, 1000)}»`, '');
  lines.push(draft.quietSince ? 'AI-агент нагадає:' : 'AI-агент відповість:', `«${block(draft.reply, 1800)}»`, '');
  if (draft.extras.length > 0) lines.push(...draft.extras, '');
  lines.push(stateLine(state));
  if (link) lines.push(link);
  return lines.join('\n');
}

/** What goes out with the reply besides its text, in the team's words. */
export function extraLines(with_: {
  welcomeLine: boolean;
  /** The first line of each «що входить» text sent as its own message. */
  serviceTexts: string[];
  lead: boolean;
  leadUpdate: boolean;
  /** What the agent passes on to the team about a current client. */
  teamNote: string | null;
  /** The team's answers this reply passes on, by the questions' numbers. */
  answers: number[];
}): string[] {
  const lines: string[] = [];
  if (with_.answers.length > 0) {
    lines.push(`У відповіді: те, що команда відповіла на питання ${with_.answers.map((n) => `№${n}`).join(', ')}.`);
  }
  if (with_.welcomeLine) lines.push('Перед відповіддю піде вітальний рядок.');
  for (const text of with_.serviceTexts) lines.push(`Окремим повідомленням: «${oneLine(text.split('\n')[0] ?? '', 80)}» і далі за списком.`);
  if (with_.lead) lines.push('Разом із відповіддю команда отримає заявку.');
  // Sent when the draft was made: the brief already holds it, whatever becomes of this reply.
  if (with_.leadUpdate) lines.push('Картку заявки вже оновлено тим, що додав контакт.');
  if (with_.teamNote) lines.push(`Разом із відповіддю команда отримає повідомлення: «${oneLine(with_.teamNote, 300)}».`);
  return lines;
}

/** The toast a tap gets. */
export const tapToast = {
  approved: 'Схвалено',
  skipped: 'Не надсилаю',
  whatToChange: 'Напишіть, що змінити',
  /** The question under the card couldn't be posted: how to do it by hand. */
  howToRework: 'Напишіть у відповідь на чернетку, що змінити',
  alreadyApproved: 'Уже схвалено',
  alreadySent: 'Уже надіслано',
  reworking: 'Чернетку вже переробляю',
  contactWrote: 'Клієнт щойно написав ще: готую нову чернетку',
  notHybrid: 'AI-агент уже не в гібридному режимі: чернетку скасовано',
  gone: 'Ця чернетка вже неактуальна',
};

/** «Переробити» was tapped: the question under the card, by name when Telegram gave one, and the reply box's grey hint. */
export const reworkQuestion = (by: string | null) => ({
  text: `✏️ ${by ? `${by}, що` : 'Що'} змінити в цій відповіді?\nНапишіть у відповідь на це повідомлення, наприклад: «коротше, без ціни, запитай про місто».`,
  hint: 'Що змінити?',
});

/**
 * The team's feedback asks the agent to remember something beyond this reply («запам'ятай», «завжди», «для всіх»,
 * «більше не питай»). A false match only adds the line about Settings to the bot's answer.
 */
export function asksToRemember(text: string): boolean {
  return /пам['’ʼ]?ят|запам|завжди|для всіх|всім клієнтам|надалі|більше не|ніколи не|в майбутньому|remember|always|from now on/i.test(text);
}

/** The bot's answer to a reply written to a card. */
export const feedbackAnswer = {
  accepted: '✏️ Переробляю. Нова чернетка буде за хвилину. Врахую це й далі в цій розмові.',
  /**
   * The team asked to remember it for good: the agent keeps it for this conversation only. `settings`: the admin's
   * Settings page, where the owner changes it for every conversation (null without an admin address).
   */
  rememberHere: (settings: string | null) =>
    [
      '✏️ Переробляю. Нова чернетка буде за хвилину. Врахую це й далі в цій розмові.',
      "Для всіх розмов сам не запам'ятовую: змініть це в налаштуваннях AI-агента. Питання клієнтам у розділі «Розмова», тон і нотатки в «Знання й тон».",
      ...(settings ? [`${settings}/conversation`] : []),
    ].join('\n'),
  reworking: "Уже переробляю за попереднім відгуком. Допишіть цей до нової чернетки, коли вона з'явиться.",
  sent: 'Цю відповідь уже надіслано клієнту. Щоб виправити, напишіть йому в Direct.',
  gone: 'Ця чернетка вже неактуальна: відгук не враховано.',
  limit: `Це вже варіант ${MAX_REWORKS + 1}. Натисніть «Надіслати», якщо він підходить, або напишіть клієнту самі в Direct.`,
};

export const reminderText = {
  early: '⏰ Чернетка чекає вже годину: клієнт без відповіді.',
  late: (hoursLeft: number) =>
    `⏰ Лишилося ${hoursLeft} год, щоб відповісти клієнту: потім Instagram не дасть AI-агенту написати.`,
  /** The same for a reminder held for approval (stage 7): nobody is waiting for it. */
  earlyFollowUp: '⏰ Нагадування клієнту чекає вже годину.',
  lateFollowUp: (hoursLeft: number) =>
    `⏰ Лишилося ${hoursLeft} год, щоб надіслати нагадування: потім Instagram не дасть AI-агенту написати.`,
};

/** «14:02» when it was today in the store's timezone, else «12 грудня, 22:00». */
export function sinceLabel(at: Date, timezone: string, now: Date = new Date()): string {
  const day = (d: Date, timeZone: string) => new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone }).format(d);
  let zone = timezone;
  try {
    day(at, zone);
  } catch {
    zone = 'Europe/Kyiv';
  }
  const clock = clockTime(at, zone);
  return day(at, zone) === day(now, zone) ? clock : `${day(at, zone)}, ${clock}`;
}

/** «14:32» in the store's timezone. */
export function clockTime(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone }).format(at);
  } catch {
    return new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Kyiv' }).format(at);
  }
}

/** The whole message stays under Telegram's limit. */
export const cutMessage = (text: string) => (text.length > 4000 ? `${text.slice(0, 3990)}\n…` : text);
