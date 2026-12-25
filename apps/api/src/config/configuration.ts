export default () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '3000', 10),
  app: {
    backendBaseUrl: process.env.BACKEND_BASE_URL ?? 'http://host.docker.internal:3000',
    baseUrl: process.env.APP_BASE_URL ?? 'http://localhost:3000',
    adminUrl: process.env.ADMIN_BASE_URL ?? 'http://localhost:5173',
  },
  database: {
    url: process.env.DATABASE_URL,
  },
  jwt: {
    secret: process.env.JWT_SECRET ?? 'insecure-default',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  },
  meta: {
    appSecret: process.env.META_APP_SECRET ?? '',
    webhookVerifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN ?? '',
    appId: process.env.META_APP_ID ?? '',
    // The "Instagram API (Unified Login)" configuration in the App Dashboard.
    loginConfigId: process.env.META_LOGIN_CONFIG_ID ?? '',
    oauthRedirectUri: process.env.INSTAGRAM_OAUTH_REDIRECT_URI ?? '',
    // Instagram API with Instagram Login (instagram.com): the Instagram app under
    // the Meta app's "API setup with Instagram login". Its secret also signs
    // that login's webhooks.
    instagramAppId: process.env.INSTAGRAM_APP_ID ?? '',
    instagramAppSecret: process.env.INSTAGRAM_APP_SECRET ?? '',
    // The login new connections use: `instagram` (the default; any account can
    // connect) or `unified` (Facebook Login for Business with system-user
    // tokens, which Meta opens only to people with a role on the app until the
    // business is a Tech Provider). Existing connections keep theirs.
    loginMethod: process.env.INSTAGRAM_LOGIN_METHOD === 'unified' ? 'unified' : 'instagram',
  },
  admin: {
    baseUrl: process.env.ADMIN_BASE_URL ?? 'http://localhost:5173',
  },
  // Email (the password reset) through Resend: without a key nothing is sent.
  mail: {
    // RESEND_API_KEY is accepted too: the name Resend's own docs use.
    apiKey: process.env.MAIL_API_KEY || process.env.RESEND_API_KEY || '',
    from: process.env.MAIL_FROM || 'DirectMate <no-reply@directmate.app>',
  },
  encryption: {
    key: process.env.ENCRYPTION_KEY ?? '',
  },
  openai: {
    apiKey: process.env.OPENAI_API_KEY ?? '',
    // Used by InstagramContentService (vision matching) and
    // ScreenshotExtractionService. Vision tasks need a stronger model.
    visionModel: process.env.OPENAI_VISION_MODEL ?? 'gpt-4o',
  },
  // Product attributes read from photos (catalog/attributes). The background
  // worker is off unless enabled: it spends model calls on every new or
  // changed product. `npm run attributes:extract` runs it for one store.
  attributes: {
    model: process.env.ATTRIBUTES_MODEL ?? 'gpt-6.1-terra',
    reasoningEffort: process.env.ATTRIBUTES_REASONING_EFFORT || 'low',
    workerEnabled: process.env.ATTRIBUTES_WORKER_ENABLED === 'true',
    tickMs: parseInt(process.env.ATTRIBUTES_WORKER_TICK_MS ?? '60000', 10),
    batch: parseInt(process.env.ATTRIBUTES_WORKER_BATCH ?? '10', 10),
    backoffMinutes: parseInt(process.env.ATTRIBUTES_WORKER_BACKOFF_MIN ?? '30', 10),
  },
  // Reads an uploaded size chart image into a table (size-charts/size-chart-reader).
  // Needs vision; one call per chart the owner uploads.
  sizeCharts: {
    model: process.env.SIZE_CHART_MODEL || process.env.ATTRIBUTES_MODEL || 'gpt-6.1-terra',
    reasoningEffort: process.env.SIZE_CHART_REASONING_EFFORT || 'low',
  },
  // Reads a store's recent Instagram DMs once at setup (onboarding/history).
  // On for the API; the CLI scripts that boot AppModule turn it off, so a
  // simulator run never spends the app's Meta budget or claims a store.
  historyImport: {
    workerEnabled: process.env.HISTORY_IMPORT_WORKER_ENABLED !== 'false',
  },
  // Reads each connected store's Instagram content into instagram_media_mappings
  // (InstagramContentService.tick): stories every 30 minutes, posts and reels
  // hourly. On for the API; the CLI scripts that boot AppModule turn it off.
  contentFetch: {
    workerEnabled: process.env.CONTENT_FETCH_WORKER_ENABLED !== 'false',
  },
  // The nightly personal-data scrub (PersonalDataScrubService), for stores with
  // tenant_settings.personal_data_scrub_days set. On for the API; the CLI scripts turn it off.
  privacy: {
    scrubWorkerEnabled: process.env.PERSONAL_DATA_SCRUB_WORKER_ENABLED !== 'false',
  },
  // The visual check: a story, post or reel compared with catalog photos, once per piece of content.
  contentVision: {
    model: process.env.CONTENT_VISION_MODEL || process.env.ATTRIBUTES_MODEL || 'gpt-6.1-terra',
    reasoningEffort: process.env.CONTENT_VISION_REASONING_EFFORT || 'low',
  },
  // Customers' voice messages, transcribed for the agent (VoiceMessagesService).
  voice: {
    transcribeModel: process.env.TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe',
  },
  agent: {
    // v2 tool-calling agent (docs/v2-agent). The model id picks the provider;
    // a store can override it with tenant_settings.ai_settings.model.
    model: process.env.AGENT_MODEL ?? 'gpt-5.4-mini',
    // Model calls per attempt. A turn is usually 2-4; hitting the cap hands off.
    maxSteps: parseInt(process.env.AGENT_MAX_STEPS ?? '6', 10),
    timeoutMs: parseInt(process.env.AGENT_TIMEOUT_MS ?? '45000', 10),
    // Optional OpenAI reasoning effort. GPT-6: none | low | medium | high |
    // xhigh | max; GPT-5.4: none | low | medium | high. Unset = the
    // provider's default; tune from traces.
    reasoningEffort: process.env.AGENT_REASONING_EFFORT || undefined,
    // Optional sampling temperature. OpenAI accepts it only with reasoning
    // effort `none`; otherwise it is dropped (see AgentModelFactory).
    temperature: process.env.AGENT_TEMPERATURE ? parseFloat(process.env.AGENT_TEMPERATURE) : undefined,
    // Stronger model that scores Ukrainian quality in the simulator (Phase 6).
    judgeModel: process.env.JUDGE_MODEL ?? 'gpt-5.4',
    // Live channels: a customer past this many messages an hour is handed to a
    // manager instead of answered. No person types that fast; a script does.
    maxCustomerMessagesPerHour: parseInt(process.env.AGENT_MAX_CUSTOMER_MESSAGES_PER_HOUR ?? '60', 10),
    // OpenAI's moderation check on every reply before it is sent (free).
    moderation: process.env.AGENT_MODERATION !== 'false',
    // What the prompt carries of the catalog: 'list' = one line per product
    // (cost grows with the catalog); 'overview' = categories with counts and
    // price ranges, and the model finds products with its tools.
    catalogPrompt: process.env.AGENT_CATALOG_PROMPT === 'overview' ? 'overview' : 'list',
  },
  instagram: {
    // Wait this long after a customer's last message before answering, so
    // «photo + "є таке?"» or a burst of short messages get one reply.
    debounceMs: parseInt(process.env.INSTAGRAM_DEBOUNCE_MS ?? '5000', 10),
    // Decides whether a comment under a post is a question for the shop.
    commentGateModel: process.env.INSTAGRAM_COMMENT_GATE_MODEL ?? 'gpt-5.4-mini',
    // Renews Instagram Login tokens (60 days) once a day. On for the API; the
    // CLI scripts that boot AppModule turn it off.
    tokenRefreshWorkerEnabled: process.env.INSTAGRAM_TOKEN_REFRESH_WORKER_ENABLED !== 'false',
  },
  // The agency agent's engagement screen (EngagementService, rule 7): a small model says whether a contact's new
  // messages are for the agent (a client, a job seeker, a vendor) or not. The comment gate's model unless set.
  engagement: {
    screenModel: process.env.ENGAGEMENT_SCREEN_MODEL || process.env.INSTAGRAM_COMMENT_GATE_MODEL || 'gpt-5.4-mini',
  },
  // The agency agent asks its team (TeamQuestionsService, stage 3c). `answerModel` reads the team's «/answer …» in
  // Telegram: which question it answers, the reply for the contact, what to keep. The agent's model unless set.
  // The worker checks open questions every 10 minutes (the reminder at 20 h, the expiry at 24 h) and registers the
  // bot's command menu at startup; on for the API, the CLI scripts turn it off.
  teamQuestions: {
    answerModel: process.env.TEAM_ANSWER_MODEL || process.env.AGENT_MODEL || 'gpt-5.4-mini',
    workerEnabled: process.env.TEAM_QUESTIONS_WORKER_ENABLED !== 'false',
  },
  // Hybrid mode (ReplyDraftsService, stage 6): the 10-minute check of drafts waiting for the team in Telegram (the
  // reminders, the expiry at 24 h, cards that reached no chat). On for the API, the CLI scripts turn it off.
  replyDrafts: {
    workerEnabled: process.env.REPLY_DRAFTS_WORKER_ENABLED !== 'false',
  },
  // What a store's team should have got in Telegram and didn't (LeadCardsService, HandoffNoticesService): the
  // 5-minute check that tries again. On for the API, the CLI scripts turn it off.
  teamDelivery: {
    workerEnabled: process.env.TEAM_DELIVERY_WORKER_ENABLED !== 'false',
  },
  // A reminder to a lead who stopped answering the agent (FollowUpsService, stage 7): the 10-minute check that marks
  // conversations due one. On for the API, the CLI scripts turn it off.
  followUps: {
    workerEnabled: process.env.FOLLOW_UPS_WORKER_ENABLED !== 'false',
  },
  // What happened in an agency store's Direct before the agent joined (ContactBackgroundsService, stage 5a): the model
  // that reads each earlier conversation into a summary. The agent's model unless set.
  contactBackgrounds: {
    model: process.env.CONTACT_BACKGROUND_MODEL || process.env.AGENT_MODEL || 'gpt-5.4-mini',
  },
  anthropic: {
    // For `claude-*` agent models once the Anthropic provider is installed
    // (Phase 6 model comparison).
    apiKey: process.env.ANTHROPIC_API_KEY ?? '',
  },
  internal: {
    apiKey: process.env.INTERNAL_API_KEY ?? '',
  },
  n8n: {
    orderSyncWebhookUrl: process.env.N8N_ORDER_SYNC_WEBHOOK_URL ?? '',
  },
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET ?? '',
    botUsername: process.env.TELEGRAM_BOT_USERNAME ?? 'DirectMateBot',
    // The founder's chat with the bot: sign-ups, Shopify connects, stores going
    // live. Unset = no platform notifications.
    platformChatId: process.env.PLATFORM_TELEGRAM_CHAT_ID ?? '',
  },
  mcp: {
    // The Claude connector: a remote MCP server in this API. Off by default.
    enabled: process.env.MCP_ENABLED === 'true',
    // Public origin of the MCP host (the OAuth issuer). The connector URL
    // owners paste into Claude is `${publicUrl}/mcp`.
    publicUrl: (process.env.MCP_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
    // The sign-in cookie must reach the admin's API calls. In production the
    // MCP host and the admin are subdomains of one site: set the parent
    // domain (`directmate.app`). Empty = this host only.
    cookieDomain: process.env.MCP_COOKIE_DOMAIN ?? '',
    // Development and test only: a static bearer token for one tenant, for
    // MCP Inspector and curl. Ignored in production.
    devTenantId: process.env.MCP_DEV_TENANT_ID ?? '',
    devToken: process.env.MCP_DEV_TOKEN ?? '',
  },
  // The owner's test chat (admin setup and Claude's try_agent): real model
  // calls on a free sign-up, so capped per store per 24 hours. 0 = no cap.
  testChat: {
    dailyLimit: parseInt(process.env.TEST_CHAT_DAILY_LIMIT ?? '100', 10),
  },
  support: {
    // «Налаштуйте за мене» opens t.me/<this>?text=… with the message filled in.
    telegramUsername: process.env.SUPPORT_TELEGRAM_USERNAME ?? '',
  },
  // plata by mono (BillingService). Outside production only the test key is read, so a click on a developer's computer
  // can never charge a real card. The test key is a personal token from https://api.monobank.ua/.
  mono: {
    apiKey: (process.env.NODE_ENV === 'production' ? process.env.MONO_PLATA_API_KEY : process.env.MONO_PLATA_TEST_API_KEY)?.trim() ?? '',
  },
  // The hourly check of stores' payments at Mono. On for the API, the CLI scripts turn it off.
  billing: {
    workerEnabled: process.env.BILLING_WORKER_ENABLED !== 'false',
  },
  demo: {
    /** The public demo routes: off unless switched on (`DemoEnabledGuard`). */
    enabled: process.env.DEMO_ENABLED === 'true',
    debounceMs: parseInt(process.env.DEMO_DEBOUNCE_MS ?? '1500', 10),
    maxMessageLength: parseInt(process.env.DEMO_MAX_MESSAGE_LENGTH ?? '500', 10),
    rateLimit: {
      sessionsPerHour: parseInt(
        process.env.DEMO_RATE_LIMIT_SESSIONS_PER_HOUR ?? '5',
        10,
      ),
    },
    budget: {
      classifierCentsPerDay: parseInt(
        process.env.DEMO_BUDGET_CENTS_GPT54_MINI ?? '1500',
        10,
      ),
      fallbackCentsPerDay: parseInt(
        process.env.DEMO_BUDGET_CENTS_GPT54 ?? '500',
        10,
      ),
    },
    cors: {
      allowedOrigins: (
        process.env.DEMO_CORS_ALLOWED_ORIGINS ??
        'https://directmate.ua,https://www.directmate.ua'
      )
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    },
  },
});
