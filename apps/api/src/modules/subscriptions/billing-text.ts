/** What a store's Telegram chat and ours hear about payments. The store's chat may be a whole team's: no amounts there. */
const day = (date: Date): string => date.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' });
const uah = (kopiyky: number): string => `${(kopiyky / 100).toLocaleString('uk-UA')} грн`;

export const STORE_TEXT = {
  paid: (plan: string, until: Date) =>
    `✅ Оплату отримано, тариф ${plan} діє до ${day(until)}. Далі оплата списуватиметься щомісяця автоматично.`,
  failed: (stopsAt: Date, url: string) =>
    `⚠️ Не вдалося списати оплату за DirectMate. AI-агент відповідатиме клієнтам до ${day(stopsAt)}. ` +
    `Перевірте картку або оплатіть тариф ще раз: ${url}`,
  stopped: (url: string) =>
    'AI-агент більше не відповідає клієнтам: оплата за DirectMate не надійшла. Повідомлення чекають на менеджерів. ' +
    `Оплатіть тариф, щоб увімкнути його знову: ${url}`,
  ending: (until: Date, url: string) =>
    `⏳ Підписку скасовано, AI-агент відповідатиме клієнтам до ${day(until)}. Щоб він працював і далі, оберіть тариф: ${url}`,
  ended: (url: string) =>
    'Оплачений період закінчився. AI-агент більше не відповідає клієнтам, повідомлення чекають на менеджерів. ' +
    `Оберіть тариф, щоб увімкнути його знову: ${url}`,
};

export const PLATFORM_TEXT = {
  paid: (store: string, plan: string, amount: number, first: boolean) =>
    `💳 ${first ? 'Нова оплата' : 'Продовження'}: ${store}, ${plan}, ${uah(amount)}`,
  failed: (store: string, plan: string, amount: number) => `⚠️ Не списалась оплата: ${store}, ${plan}, ${uah(amount)}`,
  cancelled: (store: string, plan: string, until: Date | null) =>
    `Скасовано підписку: ${store}, ${plan}${until ? `, оплачено до ${day(until)}` : ''}`,
  superseded: (store: string, plan: string, amount: number) =>
    `⚠️ Списання за старою підпискою, яку вже замінено: ${store}, ${plan}, ${uah(amount)}. Поверніть його в кабінеті mono.`,
  cancelOwed: (store: string, monoId: string) =>
    `⚠️ Не вдається скасувати стару підписку в mono: ${store}, ${monoId}. Картку клієнта можуть списати ще раз. ` +
    'Пробуємо щогодини; скасуйте в кабінеті mono, якщо не допоможе.',
  deletedStore: 'магазин, який уже видалено',
};
