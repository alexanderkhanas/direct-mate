import { leadingNumber, namesContact, saysForEveryone, saysForThisOne, scopeFor } from './team-answer-rules';

const OLENA = { names: ['olena.cafe', 'Олена Коваль', '@olena_tg'], phones: ['+380501112233'] };
const agencyAnswer = (teamText: string, lines = 1) => ({ about: 'agency' as const, teamText, contact: OLENA, lines });

describe("the team's outright words", () => {
  it('reads «для всіх» and its kin as store-wide', () => {
    for (const text of ['так, для всіх', 'Запам\'ятай для всіх: від 14 000', 'усім клієнтам так', 'це загальне правило']) {
      expect(saysForEveryone(text)).toBe(true);
    }
    expect(saysForEveryone('для всього проєкту')).toBe(false);
  });

  it('reads «тільки для неї», «як виняток», «цьому клієнту» as for the lead', () => {
    for (const text of ['тільки для неї 12 000', 'лише для нього', 'як виняток зробимо', 'цьому клієнту можна']) {
      expect(saysForThisOne(text)).toBe(true);
    }
    expect(saysForThisOne('для неї зробимо')).toBe(false);
  });

  it('takes a leading «№12» or «#12» as the question it answers, and nothing else', () => {
    expect(leadingNumber('№12 так, ведемо')).toBe(12);
    expect(leadingNumber('  # 7: ні')).toBe(7);
    expect(leadingNumber('забудь №7')).toBeNull();
    expect(leadingNumber('так')).toBeNull();
  });
});

describe('the backstop: a line that names the lead', () => {
  it('finds their username, nick, name in other forms, and phone however written', () => {
    expect(namesContact('Для olena.cafe зробимо 12 000', OLENA)).toBe(true);
    expect(namesContact('Пишіть @olena_tg', OLENA)).toBe(true);
    expect(namesContact('Олені зробимо знижку', OLENA)).toBe(true);
    expect(namesContact('Передзвонити на 050 111 22 33', OLENA)).toBe(true);
    expect(namesContact('Ведення LinkedIn — від 14 000 грн на місяць.', OLENA)).toBe(false);
  });
});

describe('scopeFor', () => {
  it("keeps the reader's store scope for an answer that holds for any client", () => {
    expect(scopeFor({ scope: 'store', text: 'Ведення LinkedIn — від 14 000 грн на місяць.' }, agencyAnswer('так, від 14 000'))).toEqual({ scope: 'store' });
  });

  it('never widens: a lead fact stays the lead\'s whatever the team said', () => {
    expect(scopeFor({ scope: 'contact', text: 'Для неї 12 000.' }, agencyAnswer('для всіх'))).toEqual({ scope: 'contact' });
  });

  it('narrows an answer to a question about the contact, unless the team said «для всіх»', () => {
    const about = { about: 'contact' as const, contact: OLENA, lines: 1 };
    expect(scopeFor({ scope: 'store', text: 'Безкоштовних відео не обіцяли.' }, { ...about, teamText: 'ні' })).toEqual({
      scope: 'contact',
      narrowed: 'about_contact',
    });
    expect(scopeFor({ scope: 'store', text: 'Безкоштовних відео не даємо.' }, { ...about, teamText: 'ні, і це для всіх' })).toEqual({ scope: 'store' });
  });

  it('narrows a one-line answer the team said is for this lead, but not one line of a split answer', () => {
    expect(scopeFor({ scope: 'store', text: 'LinkedIn — 12 000 грн.' }, agencyAnswer('тільки для неї 12 000'))).toEqual({
      scope: 'contact',
      narrowed: 'team_said',
    });
    expect(scopeFor({ scope: 'store', text: 'LinkedIn — від 14 000 грн.' }, agencyAnswer('від 14 000, але тільки для неї 12 000', 2))).toEqual({
      scope: 'store',
    });
  });

  it('narrows a store line that still names the lead, even after «для всіх»', () => {
    expect(scopeFor({ scope: 'store', text: 'Олені зробимо LinkedIn за 12 000.' }, agencyAnswer('для всіх'))).toEqual({
      scope: 'contact',
      narrowed: 'names_contact',
    });
  });
});
