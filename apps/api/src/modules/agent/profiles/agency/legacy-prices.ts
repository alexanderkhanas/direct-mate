/**
 * An agency service's prices as they were stored before they became one text (migration 1782600000000): up to six
 * amounts (`amount`, `currency`, «від», what it is for) and packages, each with a name, its own amounts and what it
 * includes. `legacyPricesText` writes them the way the agent's services sheet showed them then, so a converted store
 * reads the same to the agent: the service's prices on the first line («від 18 000 грн на місяць; $800»), then a
 * line per package («Пакет «Старт»: 18 000 грн на місяць. 12 відео на місяць»).
 *
 * Only the migration uses it. Kept apart from the migration file so it can be tested.
 */

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const records = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.map(record).filter((r): r is Record<string, unknown> => !!r) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** «від 18 000 грн на місяць», «$800», «2 500 грн за 60 хв». */
function legacyPrice(price: Record<string, unknown>): string {
  if (typeof price.amount !== 'number' || !Number.isFinite(price.amount)) return '';
  const amount = price.amount.toLocaleString('en-US').replace(/,/g, ' ');
  const money = price.currency === 'USD' ? `$${amount}` : `${amount} грн`;
  return `${price.from === true ? 'від ' : ''}${money}${str(price.unit) ? ` ${str(price.unit)}` : ''}`;
}

const priceList = (prices: unknown): string => records(prices).map(legacyPrice).filter(Boolean).join('; ');

/**
 * The text for `prices`. Longer than `max` (many packages with long descriptions): the packages' descriptions go
 * first, every amount stays; then whole lines from the end.
 */
export function legacyPricesText(prices: unknown, packages: unknown, max: number): string {
  const own = priceList(prices);
  const packageLines = (withIncludes: boolean) =>
    records(packages)
      .map((p) => {
        const amounts = priceList(p.prices);
        const includes = withIncludes ? str(p.includes) : '';
        const head = [str(p.title) ? `Пакет «${str(p.title)}»` : 'Пакет', amounts].filter(Boolean).join(': ');
        return amounts || includes ? `${head}${includes ? `. ${includes}` : ''}` : '';
      })
      .filter(Boolean);
  const full = [own, ...packageLines(true)].filter(Boolean);
  if (full.join('\n').length <= max) return full.join('\n');
  const lines = [own, ...packageLines(false)].filter(Boolean);
  while (lines.length > 1 && lines.join('\n').length > max) lines.pop();
  return lines.join('\n').slice(0, max);
}
