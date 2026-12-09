import { legacyPricesText } from './legacy-prices';

describe('legacyPricesText', () => {
  it('writes the amounts as the services sheet showed them, a line per package', () => {
    expect(
      legacyPricesText(
        [{ amount: 18000, currency: 'UAH', from: true, unit: 'на місяць' }],
        [
          { title: 'Старт', prices: [{ amount: 18000, currency: 'UAH', unit: 'на місяць' }], includes: '12 відео на місяць' },
          { title: 'Ріст', prices: [{ amount: 26000, currency: 'UAH', unit: 'на місяць' }, { amount: 700, currency: 'USD' }] },
        ],
        800,
      ),
    ).toBe(
      ['від 18 000 грн на місяць', 'Пакет «Старт»: 18 000 грн на місяць. 12 відео на місяць', 'Пакет «Ріст»: 26 000 грн на місяць; $700'].join('\n'),
    );
    expect(legacyPricesText([{ amount: 2500, currency: 'UAH', unit: 'за 60 хв' }, { amount: 800, currency: 'USD', from: true }], undefined, 800)).toBe(
      '2 500 грн за 60 хв; від $800',
    );
  });

  it('skips what is not an amount, and is empty when nothing is', () => {
    expect(legacyPricesText([{ amount: 'x', currency: 'UAH' }, null, { amount: 900, currency: 'UAH' }], [], 800)).toBe('900 грн');
    expect(legacyPricesText('від 9 000 грн', null, 800)).toBe('');
  });

  it("keeps every amount within the limit, the packages' descriptions going first", () => {
    const packages = Array.from({ length: 6 }, (_, i) => ({ title: `П${i}`, prices: [{ amount: 1000 * (i + 1), currency: 'UAH' }], includes: 'о'.repeat(390) }));
    const text = legacyPricesText([{ amount: 500, currency: 'UAH', from: true }], packages, 800);
    expect(text.length).toBeLessThanOrEqual(800);
    expect(text).toContain('Пакет «П5»: 6 000 грн');
    expect(text).not.toContain('ооо');
  });
});
