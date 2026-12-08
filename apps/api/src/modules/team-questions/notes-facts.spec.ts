import { appendFact, factLine, mergeNotes, parseFactLines, removeFact, replaceFact, TEAM_HEADING } from './notes-facts';

const NOTES = '# Як працюємо\n- За договором\n- Оплата 50/50';

describe('the team\'s lines in the notes', () => {
  it('opens the team\'s section at the end of the notes, then adds to it', () => {
    const one = appendFact(NOTES, 12, 'Мінімальний термін ведення — 3 місяці.');
    expect(one).toBe(`${NOTES}\n\n${TEAM_HEADING}\n- №12 · Мінімальний термін ведення — 3 місяці.`);
    const two = appendFact(one, 13, '  Знімаємо   в Києві ');
    expect(two.endsWith('- №12 · Мінімальний термін ведення — 3 місяці.\n- №13 · Знімаємо в Києві')).toBe(true);
    expect(appendFact(null, 1, 'Перша')).toBe(`${TEAM_HEADING}\n- №1 · Перша`);
  });

  it('adds to the section where the owner moved it, before the next heading', () => {
    const doc = `${TEAM_HEADING}\n- №3 · Три\n\n# Оплата\n- 50/50`;
    expect(appendFact(doc, 4, 'Чотири')).toBe(`${TEAM_HEADING}\n- №3 · Три\n- №4 · Чотири\n\n# Оплата\n- 50/50`);
  });

  it('reads the numbered lines however they are written, the first per number, wherever they are', () => {
    const doc = `${NOTES}\n№5: П'ять\n${TEAM_HEADING}\n- №12 · Дванадцять\n• №13 — Тринадцять\n- №12 · Дубль`;
    expect(parseFactLines(doc)).toEqual([
      { number: 5, text: "П'ять" },
      { number: 12, text: 'Дванадцять' },
      { number: 13, text: 'Тринадцять' },
    ]);
    expect(parseFactLines(null)).toEqual([]);
  });

  it('removes a line wherever it is, and the heading once its section is empty', () => {
    const doc = appendFact(appendFact(NOTES, 12, 'Дванадцять'), 13, 'Тринадцять');
    const once = removeFact(doc, 12);
    expect(once.text).toBe('Дванадцять');
    expect(parseFactLines(once.doc)).toEqual([{ number: 13, text: 'Тринадцять' }]);
    const twice = removeFact(once.doc, 13);
    expect(twice.doc).toBe(NOTES);
    expect(removeFact(NOTES, 99)).toEqual({ doc: NOTES, text: null });
    // A line the owner moved under their own heading goes too; their heading stays.
    expect(removeFact('# Ціни\n- №7 · Сім\n- Від 18 000', 7).doc).toBe('# Ціни\n- Від 18 000');
  });

  it('replaces a corrected answer in place, or adds it when the old line is gone', () => {
    const doc = appendFact(appendFact(NOTES, 12, 'Старе'), 13, 'Інше');
    const replaced = replaceFact(doc, 12, 14, 'Нове');
    expect(parseFactLines(replaced)).toEqual([
      { number: 14, text: 'Нове' },
      { number: 13, text: 'Інше' },
    ]);
    expect(parseFactLines(replaceFact(NOTES, 12, 14, 'Нове'))).toEqual([{ number: 14, text: 'Нове' }]);
  });
});

describe('mergeNotes: the owner\'s Save after the team changed the notes', () => {
  const base = appendFact(NOTES, 12, 'Дванадцять');

  it('is the owner\'s text when nothing changed meanwhile', () => {
    expect(mergeNotes(base, base, `${NOTES}\n- Нове правило`)).toBe(`${NOTES}\n- Нове правило`);
  });

  it('keeps a line the team added while the owner typed', () => {
    const stored = appendFact(base, 13, 'Тринадцять');
    const mine = base.replace('- Оплата 50/50', '- Оплата 50/50, решта після зйомки');
    const merged = mergeNotes(base, stored, mine);
    expect(merged).toContain('- Оплата 50/50, решта після зйомки');
    expect(parseFactLines(merged).map((f) => f.number)).toEqual([12, 13]);
  });

  it('removes a line the team removed, unless the owner rewrote it', () => {
    const stored = removeFact(base, 12).doc;
    expect(parseFactLines(mergeNotes(base, stored, `${base}\n- Ще одне`))).toEqual([]);
    expect(mergeNotes(base, stored, `${base}\n- Ще одне`)).not.toContain(TEAM_HEADING);
    const rewritten = base.replace('Дванадцять', 'Дванадцять, але інакше');
    expect(parseFactLines(mergeNotes(base, stored, rewritten))).toEqual([{ number: 12, text: 'Дванадцять, але інакше' }]);
  });

  it('a corrected answer replaces the old line, and the owner\'s own edit of a line wins', () => {
    const stored = replaceFact(base, 12, 14, 'Чотирнадцять');
    expect(parseFactLines(mergeNotes(base, stored, base))).toEqual([{ number: 14, text: 'Чотирнадцять' }]);
    // The team added №13 while the owner wrote their own №13 line: theirs stays, no second one.
    const theirs = appendFact(base, 13, 'Тринадцять від команди');
    const mine = appendFact(base, 13, 'Тринадцять по-моєму');
    expect(parseFactLines(mergeNotes(base, theirs, mine)).filter((f) => f.number === 13)).toEqual([
      { number: 13, text: 'Тринадцять по-моєму' },
    ]);
  });

  it('writes lines as factLine does', () => {
    expect(factLine(3, ' a  b ')).toBe('- №3 · a b');
  });
});
