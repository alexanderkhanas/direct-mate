// The agency agent and its team, as the owner's test chat shows it: a question it asks (stage 3c), silently since
// stage 3f, with a box to answer it as the team; a current client's message it passes on (stage 3e), and a complaint
// it leaves to the team without a word (stage 3e). Recorded there and sent nowhere; in active mode they come to the
// store's Telegram. `en` must have the same keys as `uk`.
const uk = {
  asked: 'AI-агент мовчки запитав команду (№{number}): «{question}»',
  asked_note:
    'Клієнт поки нічого не отримав: AI-агент відповість, щойно відповість команда. В активному режимі питання приходить у ваш Telegram, а відповідають командою /answer. Тут можна відповісти за команду.',
  answer_label: 'Відповідь команди',
  answer_placeholder: 'Що відповіла б команда',
  answer_send: 'Відповісти як команда',
  answered: 'Команда відповіла: «{text}». AI-агент пише клієнту…',
  bot_said: 'Наш Telegram-бот відповів: {text}',
  told: 'AI-агент передав команді: «{note}»',
  told_note: 'У тестовому чаті повідомлення лише записано. В активному режимі воно приходить у ваш Telegram.',
  complaint: 'Схоже на скаргу: AI-агент нічого не відповів і передав розмову команді.',
  complaint_note: 'В активному режимі команда отримає сповіщення в Telegram, а клієнту відповість людина.',
};

const en: typeof uk = {
  asked: 'The AI agent quietly asked the team (№{number}): «{question}»',
  asked_note:
    "The client hasn't received anything yet: the AI agent replies as soon as the team answers. In active mode the question comes to your Telegram and is answered with /answer. Here you can answer for the team.",
  answer_label: "The team's answer",
  answer_placeholder: 'What the team would answer',
  answer_send: 'Answer as the team',
  answered: 'The team answered: «{text}». The AI agent is writing to the client…',
  bot_said: 'Our Telegram bot replied: {text}',
  told: 'The AI agent passed on to the team: «{note}»',
  told_note: 'In the test chat the message is only recorded. In active mode it comes to your Telegram.',
  complaint: 'This looks like a complaint: the AI agent sent nothing and passed the conversation to the team.',
  complaint_note: 'In active mode the team gets a Telegram notice, and a person answers the client.',
};

export default { uk, en };
