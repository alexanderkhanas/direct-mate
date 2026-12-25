import { PLANS, limitLines, uah, withLivePlans } from '../data/plans';

/**
 * /pricing: shows the prices and limits as they are in the superadmin panel now, in case they changed since the site
 * was built. If they can't be read, the page keeps the ones it was built with.
 */
export async function showLivePlans(): Promise<void> {
  try {
    const res = await fetch('/api/subscriptions/public-plans');
    if (!res.ok) return;
    for (const plan of withLivePlans(PLANS, await res.json())) {
      const card = document.querySelector(`[data-plan="${plan.id}"]`);
      if (!card) continue;
      setText(card.querySelector('[data-plan-name]'), plan.name);
      setText(card.querySelector('[data-plan-price]'), uah(plan.price));
      const lines = limitLines(plan.limits);
      card.querySelectorAll('[data-plan-limit]').forEach((item, i) => {
        const line = lines[i];
        if (!line || item.textContent?.trim() === `${line.before}${line.value}${line.after}`.trim()) return;
        const value = document.createElement('strong');
        value.className = item.querySelector('strong')?.className ?? '';
        value.textContent = line.value;
        item.replaceChildren(line.before, value, line.after);
      });
    }
  } catch {
    // offline, or the API is restarting: the built-in prices stay
  }
}

function setText(element: Element | null, text: string): void {
  if (element && element.textContent !== text) element.textContent = text;
}
