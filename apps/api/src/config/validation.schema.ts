import * as Joi from 'joi';

export const validationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  DATABASE_URL: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_EXPIRES_IN: Joi.string().default('7d'),
  META_APP_SECRET: Joi.string().allow('').default(''),
  META_WEBHOOK_VERIFY_TOKEN: Joi.string().allow('').default(''),
  INSTAGRAM_APP_ID: Joi.string().allow('').default(''),
  INSTAGRAM_APP_SECRET: Joi.string().allow('').default(''),
  INSTAGRAM_LOGIN_METHOD: Joi.string().valid('instagram', 'unified').default('instagram'),
  INSTAGRAM_TOKEN_REFRESH_WORKER_ENABLED: Joi.string().valid('true', 'false').default('true'),
  OPENAI_API_KEY: Joi.string().allow('').default(''),
  OPENAI_MODEL: Joi.string().default('gpt-4o'),
  SIZE_CHART_MODEL: Joi.string().allow('').optional(),
  CONTENT_VISION_MODEL: Joi.string().allow('').optional(),
  CONTENT_VISION_REASONING_EFFORT: Joi.string().allow('').optional(),
  TRANSCRIBE_MODEL: Joi.string().allow('').optional(),
  SIZE_CHART_REASONING_EFFORT: Joi.string().allow('').optional(),
  INTERNAL_API_KEY: Joi.string().required(),
  HISTORY_IMPORT_WORKER_ENABLED: Joi.string().valid('true', 'false').default('true'),
  CONTENT_FETCH_WORKER_ENABLED: Joi.string().valid('true', 'false').default('true'),
  DEMO_ENABLED: Joi.string().valid('true', 'false').default('false'),
  DEMO_DEBOUNCE_MS: Joi.number().default(1500),
  DEMO_MAX_MESSAGE_LENGTH: Joi.number().default(500),
  DEMO_RATE_LIMIT_SESSIONS_PER_HOUR: Joi.number().default(5),
  DEMO_BUDGET_CENTS_GPT54_MINI: Joi.number().default(1500),
  DEMO_BUDGET_CENTS_GPT54: Joi.number().default(500),
  DEMO_CORS_ALLOWED_ORIGINS: Joi.string().default(
    'https://directmate.ua,https://www.directmate.ua',
  ),
});
