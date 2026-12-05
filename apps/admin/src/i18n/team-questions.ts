// The agency agent asking its team (stage 3c): what the owner's test chat says when the agent asks. The question is
// recorded there and goes nowhere; in active mode it comes to the store's Telegram. `en` must have the same keys as `uk`.
const uk = {
  asked: 'AI-агент запитав команду (№{number}): «{question}»',
  asked_note:
    'У тестовому чаті питання лише записано. В активному режимі воно приходить у ваш Telegram, а відповісти можна командою /answer.',
};

const en: typeof uk = {
  asked: 'The AI agent asked the team (№{number}): «{question}»',
  asked_note: 'In the test chat the question is only recorded. In active mode it comes to your Telegram, and you answer it with /answer.',
};

export default { uk, en };
