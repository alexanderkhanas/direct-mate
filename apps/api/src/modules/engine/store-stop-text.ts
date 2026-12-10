/**
 * The bot's words for «/stop» and «/resume» in a store's Telegram chat (docs/agency-agent, stage 6). Plain text, to
 * the store's own team: «AI-агент», never «бот».
 */

export const STOP_COMMAND = { command: 'stop', description: 'Поставити AI-агента на паузу' };
export const RESUME_COMMAND = { command: 'resume', description: 'Увімкнути AI-агента після паузи' };

/** How long after «/stop» the one «still paused» reminder goes. */
export const STOP_REMINDER_HOURS = 2;

const MODE_WORDS: Record<string, string> = {
  active: 'активний режим',
  learning: 'режим навчання',
  hybrid: 'гібридний режим',
};

/** What the store lacks to be switched on, in words (`OnboardingReadiness`, `applyMode`). */
const MISSING_WORDS: Record<string, string> = {
  instagram: 'Instagram не підключено',
  products: 'немає товарів',
  knowledge: 'немає нотаток магазину',
  agency_config: 'налаштування агенції не заповнені',
  telegram: 'Telegram не підключено',
  reply_permission: 'немає дозволу відповідати клієнтам',
  read_permission: 'немає дозволу читати Direct',
  profile_not_live: 'цей AI-агент ще не відповідає клієнтам',
};

const modeWord = (mode: string): string => MODE_WORDS[mode] ?? mode;

export const stopText = {
  stopped: '⏸ AI-агент на паузі: нічого не надсилає клієнтам, поки ви його не ввімкнете.\nУвімкнути: /resume',
  alreadyPaused: '⏸ AI-агент уже на паузі.\nУвімкнути: /resume',
  /** Paused with no mode to return to (a pause the store never left, or one set before this command existed). */
  pausedInSettings: (settingsLink: string | null) =>
    `⏸ AI-агент уже на паузі. Увімкнути його можна в налаштуваннях${settingsLink ? `: ${settingsLink}` : '.'}`,
  resumed: (mode: string, picksUp: number) =>
    [
      `▶️ AI-агент знову працює (${modeWord(mode)}).`,
      ...(picksUp > 0 ? [`Клієнтів, які писали під час паузи: ${picksUp}. AI-агент зараз візьметься за них.`] : []),
    ].join('\n'),
  notPaused: (mode: string) => `▶️ AI-агент не на паузі: він працює (${modeWord(mode)}).`,
  notReady: (missing: string[], settingsLink: string | null) =>
    [
      `⚠️ Не вдалося ввімкнути AI-агента: ${missing.map((key) => MISSING_WORDS[key] ?? key).join('; ')}.`,
      `Він лишається на паузі.${settingsLink ? ` Налаштування: ${settingsLink}` : ''}`,
    ].join('\n'),
  reminder: `⏸ AI-агент на паузі вже ${STOP_REMINDER_HOURS} години й нікому не відповідає.\nУвімкнути: /resume`,
};

/** In a chat that serves several stores each line names its store. */
export function forStore(name: string | null, text: string, several: boolean): string {
  return several ? `${name ?? 'Магазин'}\n${text}` : text;
}
