// The agency agent and its team, as the owner's test chat shows it: a question it asks (stage 3c), a current client's
// message it passes on (stage 3e), and a complaint it leaves to the team without a word (stage 3e). Recorded there and
// sent nowhere; in active mode they come to the store's Telegram. `en` must have the same keys as `uk`.
const uk = {
  asked: 'AI-агент запитав команду (№{number}): «{question}»',
  asked_note:
    'У тестовому чаті питання лише записано. В активному режимі воно приходить у ваш Telegram, а відповісти можна командою /answer.',
  told: 'AI-агент передав команді: «{note}»',
  told_note: 'У тестовому чаті повідомлення лише записано. В активному режимі воно приходить у ваш Telegram.',
  complaint: 'Схоже на скаргу: AI-агент нічого не відповів і передав розмову команді.',
  complaint_note: 'В активному режимі команда отримає сповіщення в Telegram, а клієнту відповість людина.',
};

const en: typeof uk = {
  asked: 'The AI agent asked the team (№{number}): «{question}»',
  asked_note: 'In the test chat the question is only recorded. In active mode it comes to your Telegram, and you answer it with /answer.',
  told: 'The AI agent passed on to the team: «{note}»',
  told_note: 'In the test chat the message is only recorded. In active mode it comes to your Telegram.',
  complaint: 'This looks like a complaint: the AI agent sent nothing and passed the conversation to the team.',
  complaint_note: 'In active mode the team gets a Telegram notice, and a person answers the client.',
};

export default { uk, en };
