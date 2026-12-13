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
};

export default { uk, en };
