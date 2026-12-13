// The public page a password link opens (`/set-password#t=…`, `npm run password-link`). `en` must have the same keys as `uk`.
const uk = {
  title: 'Створіть пароль',
  for_account: 'Для акаунта {email}',
  password: 'Новий пароль',
  repeat: 'Повторіть пароль',
  hint: 'Щонайменше 8 символів.',
  too_short: 'Пароль має містити щонайменше 8 символів.',
  mismatch: 'Паролі не збігаються.',
  save: 'Зберегти пароль',
  checking: 'Перевіряємо посилання…',
  saved_title: 'Пароль збережено',
  saved_text:
    'Тепер увійдіть із ним. Якщо для акаунта потрібен ще й код із телефону, його налаштування почнеться одразу після входу.',
  to_login: 'Увійти',
  invalid_title: 'Посилання недійсне',
  invalid_text:
    'Його вже використали, або минув його строк. Попросіть нове посилання в команди DirectMate.',
  error: 'Не вдалося зберегти пароль. Спробуйте ще раз.',

  forgot_link: 'Забули пароль?',
  forgot_title: 'Відновлення пароля',
  forgot_text:
    'Вкажіть email, з яким входите. Надішлемо на нього посилання, щоб створити новий пароль.',
  forgot_send: 'Надіслати посилання',
  forgot_sent_title: 'Перевірте пошту',
  forgot_sent_text:
    'Якщо акаунт із адресою {email} є, ми надіслали на неї лист із посиланням. Воно діє 1 годину. Немає листа за кілька хвилин? Перевірте «Спам».',
  forgot_back: 'Повернутися до входу',
  forgot_error: 'Не вдалося надіслати запит. Спробуйте ще раз за хвилину.',
};

const en: typeof uk = {
  title: 'Create your password',
  for_account: 'For the account {email}',
  password: 'New password',
  repeat: 'Repeat the password',
  hint: 'At least 8 characters.',
  too_short: 'The password needs at least 8 characters.',
  mismatch: 'The passwords don’t match.',
  save: 'Save password',
  checking: 'Checking the link…',
  saved_title: 'Password saved',
  saved_text:
    'Now sign in with it. If the account also needs a code from your phone, its setup starts right after you sign in.',
  to_login: 'Sign in',
  invalid_title: 'This link doesn’t work',
  invalid_text:
    'It was already used, or it has expired. Ask the DirectMate team for a new one.',
  error: 'The password couldn’t be saved. Please try again.',

  forgot_link: 'Forgot your password?',
  forgot_title: 'Reset your password',
  forgot_text:
    'Enter the email you sign in with. We’ll send it a link to create a new password.',
  forgot_send: 'Send the link',
  forgot_sent_title: 'Check your email',
  forgot_sent_text:
    'If there is an account with {email}, we sent it an email with a link. It works for 1 hour. No email in a few minutes? Check your spam folder.',
  forgot_back: 'Back to sign in',
  forgot_error: 'The request couldn’t be sent. Please try again in a minute.',
};

export default { uk, en };
