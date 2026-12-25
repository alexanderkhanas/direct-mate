/**
 * The plans on the pricing page. Prices and limits are edited in the superadmin panel (Plan config,
 * `subscription_plan_configs`), and the site follows it in two ways:
 * - each deploy saves the current ones to `plans.live.json` (deploy.yml, not in git), built into the pages;
 * - /pricing reads them again in the browser (`livePlans.ts`), so a change shows without a deploy.
 * The numbers below are the fallback when neither is there (local builds, CI). Which plans exist, whom each is for
 * and their order are set here.
 */
export type PlanId = 'starter' | 'professional' | 'business';

/** 4699 → «4 699» (a no-break space between thousands, as Ukrainian writes it). */
export function uah(amount: number): string {
  return amount.toLocaleString('uk-UA').replace(/\s/g, ' ');
}

/** A plan's limits, after the API's columns. null = no limit. */
export interface PlanLimits {
  /** `conversation_limit`, a month. */
  conversations: number | null;
  /** `ig_accounts_limit`. */
  instagramAccounts: number;
  /** `products_limit`. */
  products: number | null;
  /** `connections_limit`: product sources. The API holds 99 for «без обмежень» (`UNLIMITED_SOURCES`). */
  sources: number | null;
  /** `team_members_limit`. */
  users: number;
  /** `history_days`; 365 reads «рік». */
  historyDays: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  /** Who it is for: the line under the name. */
  audience: string;
  /** UAH a month. */
  price: number;
  limits: PlanLimits;
}

const FALLBACK_PLANS: Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    audience: 'Для одного магазину з невеликим каталогом',
    price: 4699,
    limits: { conversations: 1000, instagramAccounts: 1, products: 500, sources: 1, users: 1, historyDays: 30 },
  },
  {
    id: 'professional',
    name: 'Professional',
    audience: 'Для магазину з командою менеджерів',
    price: 6999,
    limits: { conversations: 3000, instagramAccounts: 3, products: 2000, sources: 2, users: 3, historyDays: 90 },
  },
  {
    id: 'business',
    name: 'Business',
    audience: 'Для кількох брендів і великого каталогу',
    price: 8593,
    limits: { conversations: null, instagramAccounts: 10, products: null, sources: null, users: 5, historyDays: 365 },
  },
];

/** From this many product sources on, the page says «без обмежень». */
const UNLIMITED_SOURCES = 99;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * The plans with what the API says about them (`GET /subscriptions/public-plans`). A plan it doesn't name, or a value
 * that isn't a number we can show, keeps what we had: a broken answer never puts an empty price on the page.
 */
export function withLivePlans(plans: Plan[], live: unknown): Plan[] {
  if (!Array.isArray(live)) return plans;
  return plans.map((plan) => {
    const found = live.find((item) => item?.id === plan.id);
    if (!found || !isCount(found.price)) return plan;
    const next = (found.limits ?? {}) as Partial<Record<keyof PlanLimits, unknown>>;
    const count = (key: 'instagramAccounts' | 'users' | 'historyDays') => (isCount(next[key]) ? next[key] : plan.limits[key]);
    const countOrNone = (key: 'conversations' | 'products' | 'sources') =>
      next[key] === null || isCount(next[key]) ? (next[key] as number | null) : plan.limits[key];
    const sources = countOrNone('sources');
    return {
      ...plan,
      name: typeof found.name === 'string' && found.name.trim() ? found.name : plan.name,
      price: found.price,
      limits: {
        conversations: countOrNone('conversations'),
        instagramAccounts: count('instagramAccounts'),
        products: countOrNone('products'),
        sources: sources !== null && sources >= UNLIMITED_SOURCES ? null : sources,
        users: count('users'),
        historyDays: count('historyDays'),
      },
    };
  });
}

/** Written by the deploy; absent anywhere else, and then the glob is empty. */
const saved = Object.values(import.meta.glob('./plans.live.json', { eager: true, import: 'default' }))[0];

export const PLANS: Plan[] = withLivePlans(FALLBACK_PLANS, saved);
export const MIN_PRICE = Math.min(...PLANS.map((plan) => plan.price));
export const MAX_PRICE = Math.max(...PLANS.map((plan) => plan.price));

/** One line of a plan card; `value` (the number, or «без обмежень») is the bold part. */
export interface LimitLine {
  before: string;
  value: string;
  after: string;
}

const pluralRules = new Intl.PluralRules('uk');

/** The noun's form for n: 1 акаунт, 3 акаунти, 10 акаунтів. */
function plural(n: number, [one, few, many]: [string, string, string]): string {
  const form = pluralRules.select(n);
  return form === 'one' ? one : form === 'few' ? few : many;
}

const UNLIMITED = 'без обмежень';
const line = (before: string, value: string, after = ''): LimitLine => ({ before, value, after });

/** A plan's limits as the pricing page lists them: «1 000 розмов на місяць», «До 500 товарів», … */
export function limitLines(limits: PlanLimits): LimitLine[] {
  const { conversations, instagramAccounts, products, sources, users, historyDays } = limits;
  return [
    conversations === null
      ? line('Розмови ', UNLIMITED)
      : line('', uah(conversations), ` ${plural(conversations, ['розмова', 'розмови', 'розмов'])} на місяць`),
    line('', uah(instagramAccounts), ` ${plural(instagramAccounts, ['акаунт', 'акаунти', 'акаунтів'])} Instagram`),
    products === null ? line('Товари ', UNLIMITED) : line('До ', uah(products), ' товарів'),
    sources === null
      ? line('Джерела товарів ', UNLIMITED)
      : line('', uah(sources), ` ${plural(sources, ['джерело', 'джерела', 'джерел'])} товарів`),
    line('', uah(users), ` ${plural(users, ['користувач', 'користувачі', 'користувачів'])}`),
    line('Історія розмов: ', historyDays === 365 ? 'рік' : `${historyDays} ${plural(historyDays, ['день', 'дні', 'днів'])}`),
  ];
}
