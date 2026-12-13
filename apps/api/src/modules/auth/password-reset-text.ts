import type { MailMessage } from '../mail/mail.service';

/** How long an emailed reset link works, and how many an account may get an hour. */
export const RESET_LINK_HOURS = 1;
export const MAX_RESETS_PER_HOUR = 3;

/** The reset email, in Ukrainian like the rest of what owners read. `link`: the `/set-password#t=…` page. */
export function resetEmail(to: string, link: string): MailMessage {
  const text = [
    'Вітаємо!',
    '',
    'Ви попросили змінити пароль до DirectMate. Щоб створити новий, відкрийте посилання:',
    link,
    '',
    `Воно діє ${RESET_LINK_HOURS} годину і спрацює один раз.`,
    'Якщо ви не просили змінити пароль, просто проігноруйте цей лист: старий пароль залишиться.',
    '',
    'Команда DirectMate',
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827;line-height:1.5;max-width:480px;margin:0 auto;padding:24px">
<p>Вітаємо!</p>
<p>Ви попросили змінити пароль до DirectMate. Щоб створити новий, натисніть кнопку:</p>
<p style="margin:24px 0"><a href="${link}" style="background:#111827;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;display:inline-block">Створити новий пароль</a></p>
<p style="color:#4b5563;font-size:14px">Посилання діє ${RESET_LINK_HOURS} годину і спрацює один раз. Якщо кнопка не відкривається, скопіюйте його:<br><span style="word-break:break-all">${link}</span></p>
<p style="color:#4b5563;font-size:14px">Якщо ви не просили змінити пароль, просто проігноруйте цей лист: старий пароль залишиться.</p>
<p>Команда DirectMate</p>
</body></html>`;
  return { to, subject: 'Відновлення пароля DirectMate', text, html };
}
