import type { GraphMessage } from '../onboarding/history/graph-history.client';
import { redact, redactNames } from '../onboarding/history/redact';
import { LABEL_ONLY, type BackgroundKind, type BackgroundStage, type LastFrom, type WaitingOn } from './background-kinds';

/** Each message is cut to this many characters before the model reads it. */
export const MESSAGE_MAX_CHARS = 600;
/** The thread the model reads: its newest messages up to this many characters. */
export const THREAD_MAX_CHARS = 20_000;
export const SUMMARY_MAX_CHARS = 700;
export const LINE_MAX_CHARS = 200;
export const MAX_AGREED = 5;
export const MAX_OPEN = 3;

export const REDACTED_LINK = '[посилання]';
export const REDACTED_ACCOUNT = '[акаунт]';
/** A message with no text: a photo, a video, a sticker, a reaction, a shared post. */
export const NO_TEXT = '[вкладення, реакція або стікер]';

const HAS_WORDS = /[\p{L}\p{N}]/u;

/** A link written out: «https://…», «www.…». It never ends in the sentence's punctuation. */
const LINK = /(?:https?:\/\/|www\.)[^\s<>«»"]*[^\s<>«»".,;:!?)]/giu;
/** A bare domain, with or without a path: «olenacafe.com.ua», «linktr.ee/olena». */
const BARE_DOMAIN =
  /(?<![\p{L}\p{N}@./-])(?:[\p{L}\p{N}-]+\.)+(?:com|ua|net|org|io|me|app|link|ly|co|pro|info|biz|store|shop|site|online|tv|page|bio|ee)(?:\/(?:[^\s<>«»"]*[^\s<>«»".,;:!?)])?)?(?![\p{L}\p{N}])/giu;
/** An Instagram or Telegram handle: «@olena.cafe». Emails are already a token by the time this runs. */
const HANDLE = /(?<![\p{L}\p{N}_.])@[\p{L}\p{N}_.]{2,30}/gu;

/** Links and handles become tokens: the summary needs neither, and either can name a person or a business. */
export function redactLinksAndHandles(text: string): string {
  return text.replace(LINK, REDACTED_LINK).replace(BARE_DOMAIN, REDACTED_LINK).replace(HANDLE, REDACTED_ACCOUNT);
}

/**
 * Everything in a message that can name someone, as tokens: phones, emails, cards, addresses and the participants'
 * names (`redact`), full names and labelled names (`redactNames`), links and handles. Used on what the model reads
 * and again on what it writes.
 */
export function cleanText(text: string, names: readonly string[]): string {
  return redactLinksAndHandles(redactNames(redact(text, names)));
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** «12 листопада 2026 р.» in the store's timezone (Kyiv when it is invalid). */
export function dayLabel(iso: string, timezone: string): string {
  const date = new Date(iso);
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(date);
  try {
    return format(timezone);
  } catch {
    return format('Europe/Kyiv');
  }
}

export interface ThreadText {
  /** The lines the model reads: a date line per day, then «Контакт: …» / «Агенція: …», oldest first. */
  text: string;
  /** The contact wrote at least one word (letters or digits). Without one there is nothing to read. */
  contactHasWords: boolean;
  /** The newest message's time and author. */
  lastMessageAt: Date | null;
  lastFrom: LastFrom | null;
  /** Messages in the thread as read. */
  count: number;
  /** Older messages were left out to stay under THREAD_MAX_CHARS. */
  truncated: boolean;
}

/**
 * One conversation as the model reads it. Each message is flattened to one line (so its text can't pass for the
 * other side's line), cleaned of personal data (`cleanText`) and cut to MESSAGE_MAX_CHARS; a message without text is
 * NO_TEXT. Messages from `accountId` are the agency's. Past THREAD_MAX_CHARS the oldest messages are left out, and
 * the first line says so.
 */
export function threadText(input: {
  messages: readonly GraphMessage[];
  accountId: string;
  names: readonly string[];
  timezone: string;
}): ThreadText {
  const ordered = [...input.messages].sort((a, b) => Date.parse(a.created_time) - Date.parse(b.created_time));
  const lines = ordered.map((m) => {
    const fromAgency = m.from?.id === input.accountId;
    const raw = m.message?.replace(/\s+/g, ' ').trim() ?? '';
    return {
      at: m.created_time,
      fromAgency,
      words: !fromAgency && HAS_WORDS.test(raw),
      line: `${fromAgency ? 'Агенція' : 'Контакт'}: ${raw ? clip(cleanText(raw, input.names), MESSAGE_MAX_CHARS) : NO_TEXT}`,
    };
  });

  // The newest messages that fit, each counted with room for a date line.
  let size = 0;
  let start = lines.length;
  while (start > 0 && size + lines[start - 1].line.length + 40 <= THREAD_MAX_CHARS) {
    start -= 1;
    size += lines[start].line.length + 40;
  }
  const kept = lines.slice(start);
  const out: string[] = start > 0 ? ['(Older messages are left out.)'] : [];
  let day = '';
  for (const entry of kept) {
    const label = dayLabel(entry.at, input.timezone);
    if (label !== day) {
      out.push(`— ${label} —`);
      day = label;
    }
    out.push(entry.line);
  }
  const last = lines[lines.length - 1];
  return {
    text: out.join('\n'),
    contactHasWords: lines.some((l) => l.words),
    lastMessageAt: last ? new Date(last.at) : null,
    lastFrom: last ? (last.fromAgency ? 'agency' : 'contact') : null,
    count: lines.length,
    truncated: start > 0,
  };
}

/** What the model says about a thread, before cleaning. */
export interface ThreadReading {
  kind: Exclude<BackgroundKind, 'no_words'>;
  stage: BackgroundStage;
  waitingOn: WaitingOn;
  summary: string;
  agreed: string[];
  open: string[];
}

export interface CleanReading {
  kind: BackgroundKind;
  stage: BackgroundStage | null;
  waitingOn: WaitingOn | null;
  summary: string | null;
  agreed: string[];
  open: string[];
}

/**
 * What is kept of a reading: a label-only kind (team, personal, spam, unclear) keeps the label alone; otherwise the
 * texts are cleaned again (`cleanText`: a name the model wrote out goes), trimmed, capped and deduplicated.
 */
export function cleanReading(reading: ThreadReading, names: readonly string[]): CleanReading {
  if (LABEL_ONLY.has(reading.kind)) {
    return { kind: reading.kind, stage: null, waitingOn: null, summary: null, agreed: [], open: [] };
  }
  const clean = (text: string, max: number) => clip(cleanText(text.replace(/\s+/g, ' ').trim(), names), max);
  const list = (items: string[], max: number) => [...new Set(items.map((i) => clean(i, LINE_MAX_CHARS)).filter(Boolean))].slice(0, max);
  return {
    kind: reading.kind,
    stage: reading.stage,
    waitingOn: reading.waitingOn,
    summary: clean(reading.summary, SUMMARY_MAX_CHARS) || null,
    agreed: list(reading.agreed, MAX_AGREED),
    open: list(reading.open, MAX_OPEN),
  };
}
