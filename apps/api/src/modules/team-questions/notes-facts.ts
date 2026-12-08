/**
 * The team's store-wide answers live in the agency's notes («Нотатки агенції», `store_configs.knowledge_doc`) as
 * numbered lines under one heading, so everything the agent knows about the agency is in the one field the owner edits:
 *
 *   # Відповіді команди
 *   - №12 · Мінімальний термін ведення — 3 місяці.
 *
 * A line is found by its «№12» wherever the owner moved it; one whose number they removed is ordinary text. Pure: the
 * service reads and writes the notes around these, under a lock on the store's row.
 */

export const TEAM_HEADING = '# Відповіді команди';

/** «- №12 · текст» (also «№12: текст», «• №12 — текст»): the number and the text after it. */
const FACT_LINE = /^\s*[-•*]?\s*№\s?(\d+)\s*[·:.\-–—]?\s*(.*)$/u;
const HEADING = /^#{1,6}\s/;

export function factLine(number: number, text: string): string {
  return `- №${number} · ${text.replace(/\s+/g, ' ').trim()}`;
}

function numberOf(line: string): number | null {
  const match = FACT_LINE.exec(line);
  return match ? Number(match[1]) : null;
}

/** The numbered lines, first one per number, in the order the notes hold them. */
export function parseFactLines(doc: string | null | undefined): Array<{ number: number; text: string }> {
  const seen = new Set<number>();
  const out: Array<{ number: number; text: string }> = [];
  for (const line of (doc ?? '').split('\n')) {
    const match = FACT_LINE.exec(line);
    if (!match) continue;
    const number = Number(match[1]);
    if (seen.has(number)) continue;
    seen.add(number);
    out.push({ number, text: match[2].trim() });
  }
  return out;
}

/** Blank lines at the ends dropped, and never more than one in a row. */
function tidy(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The line goes last in the team's section, which is opened at the end of the notes when there is none. */
export function appendFact(doc: string | null | undefined, number: number, text: string): string {
  const line = factLine(number, text);
  const lines = (doc ?? '').split('\n');
  const heading = lines.findIndex((l) => l.trim() === TEAM_HEADING);
  if (heading < 0) return tidy([...(doc ?? '').trimEnd().split('\n'), '', TEAM_HEADING, line]);
  // The section runs to the next heading; the line goes after its last non-blank line.
  let end = lines.findIndex((l, i) => i > heading && HEADING.test(l));
  if (end < 0) end = lines.length;
  let at = end;
  while (at > heading + 1 && !lines[at - 1].trim()) at -= 1;
  return tidy([...lines.slice(0, at), line, ...lines.slice(at)]);
}

/** Every line numbered `number` taken out, and the team's heading too once its section is empty. Null text: none. */
export function removeFact(doc: string | null | undefined, number: number): { doc: string; text: string | null } {
  let text: string | null = null;
  const kept = (doc ?? '').split('\n').filter((line) => {
    if (numberOf(line) !== number) return true;
    text ??= FACT_LINE.exec(line)![2].trim();
    return false;
  });
  const heading = kept.findIndex((l) => l.trim() === TEAM_HEADING);
  if (heading >= 0) {
    let end = kept.findIndex((l, i) => i > heading && HEADING.test(l));
    if (end < 0) end = kept.length;
    if (kept.slice(heading + 1, end).every((l) => !l.trim())) kept.splice(heading, end - heading);
  }
  return { doc: tidy(kept), text };
}

/** The line numbered `old` becomes the new one in place; with no such line, the new one is appended. */
export function replaceFact(doc: string | null | undefined, old: number, number: number, text: string): string {
  const lines = (doc ?? '').split('\n');
  const at = lines.findIndex((l) => numberOf(l) === old);
  if (at < 0) return appendFact(doc, number, text);
  const rest = lines.filter((l, i) => i <= at || numberOf(l) !== old);
  rest[at] = factLine(number, text);
  return tidy(rest);
}

/** Lines of `a` not matched one for one in `b`, blank ones left out. */
function missingFrom(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const line of b) left.set(line, (left.get(line) ?? 0) + 1);
  const out: string[] = [];
  for (const line of a) {
    if (!line.trim()) continue;
    const n = left.get(line) ?? 0;
    if (n > 0) left.set(line, n - 1);
    else out.push(line);
  }
  return out;
}

/**
 * The owner's Save when the notes changed after they began editing (the team's answers in Telegram add, replace and
 * remove numbered lines meanwhile): their text, with what changed since `base` carried over line by line. A line the
 * other side removed goes when the owner left it as it was; a line it added is added (a numbered one into the team's
 * section) unless the owner's text already has it. On a line both changed, the owner's version stays.
 */
export function mergeNotes(base: string, stored: string, mine: string): string {
  if (stored === base) return mine;
  const baseLines = base.split('\n');
  const storedLines = stored.split('\n');
  const removed = missingFrom(baseLines, storedLines);
  const added = missingFrom(storedLines, baseLines).filter((l) => l.trim() !== TEAM_HEADING);
  let lines = mine.split('\n');
  for (const line of removed) {
    const at = lines.indexOf(line);
    if (at >= 0) lines.splice(at, 1);
  }
  let doc = tidy(lines);
  for (const line of added) {
    if (doc.split('\n').includes(line)) continue;
    const match = FACT_LINE.exec(line);
    if (match) {
      const number = Number(match[1]);
      // Already there in the owner's words (they edited it): theirs stays.
      if (doc.split('\n').some((l) => numberOf(l) === number)) continue;
      doc = appendFact(doc, number, match[2]);
    } else {
      lines = doc.split('\n');
      doc = tidy([...lines, line]);
    }
  }
  // A team section the owner's text emptied of lines loses its heading.
  const heading = doc.split('\n').findIndex((l) => l.trim() === TEAM_HEADING);
  if (heading >= 0 && !parseFactLines(doc).length) return removeFact(doc, -1).doc;
  return doc;
}
