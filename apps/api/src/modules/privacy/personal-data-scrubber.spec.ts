jest.mock('fs/promises', () => ({ unlink: jest.fn(async () => undefined) }));

import { unlink } from 'fs/promises';
import {
  CLEAR_BACKGROUND_USERNAMES,
  CLEAR_BRIEFS,
  CLEAR_CUSTOMERS,
  CLEAR_LEAD_FACTS,
  CLEAR_REPLY_DRAFTS,
  CLEAR_TEAM_NOTICES,
  CLEAR_TEAM_QUESTIONS,
  CLEAR_TRACES,
  PersonalDataScrubber,
} from './personal-data-scrubber';
import type { MessageAttachment } from '../conversations/entities/message.entity';

interface Row {
  id: string;
  text: string | null;
  attachments: MessageAttachment[] | null;
}

/**
 * A store `t1` with one quiet conversation; the runner answers each query by
 * what it starts with and records the writes.
 */
function setup(messages: Row[], pairs: Array<{ id: string; transcript_json: unknown; bot_reply: string | null }> = []) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const runner = {
    isTransactionActive: false,
    connect: jest.fn(async () => undefined),
    startTransaction: jest.fn(async () => {
      runner.isTransactionActive = true;
    }),
    commitTransaction: jest.fn(async () => {
      runner.isTransactionActive = false;
    }),
    rollbackTransaction: jest.fn(async () => {
      runner.isTransactionActive = false;
    }),
    release: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.trim();
      if (s.startsWith('SELECT c.id, c.customer_id')) return [{ id: 'c1', customer_id: 'u1' }];
      if (s.startsWith('SELECT username')) return [{ username: 'olena_k', full_name: 'Олена К', phone: null }];
      if (s.startsWith('SELECT i.full_name')) return [{ full_name: 'Іваненко Олена', phone: '+380671234567' }];
      if (s.startsWith('SELECT contact_telegram')) return [{ username: '@olena_cafe', full_name: null, phone: '0501112233' }];
      if (s.startsWith('SELECT id, text, attachments')) return messages;
      if (s.startsWith('SELECT id, transcript_json, bot_reply')) return pairs;
      writes.push({ sql: s, params });
      if (s.startsWith('UPDATE checkout_customer_info')) return [[{ id: 'i1' }], 1];
      if (s.startsWith('UPDATE conversation_traces')) return [[{ id: 'tr1' }, { id: 'tr2' }], 2];
      if (s.startsWith('UPDATE lead_briefs')) return [[{ id: 'b1' }], 1];
      if (s.startsWith('UPDATE team_questions')) return [[{ id: 'q1' }], 1];
      if (s.startsWith('UPDATE team_notices')) return [[{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }], 3];
      if (s.startsWith('UPDATE reply_drafts')) return [[{ id: 'd1' }, { id: 'd2' }], 2];
      if (s.startsWith('UPDATE team_facts')) return [[{ id: 'f1' }, { id: 'f2' }], 2];
      if (s.startsWith('UPDATE customers')) return [[{ id: 'u1' }], 1];
      if (s.startsWith('UPDATE contact_backgrounds')) return [[{ id: 'bg1' }, { id: 'bg2' }], 2];
      return [[], 1];
    }),
  };
  const dataSource = {
    query: jest.fn(async () => [{ id: 't1', slug: 'taptap', days: 3 }]),
    createQueryRunner: () => runner,
  };
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { scrubber: new PersonalDataScrubber(dataSource as never, logger), runner, writes, logger };
}

const MESSAGES: Row[] = [
  { id: 'm1', text: 'Іваненко Олена, 067 123 45 67, відділення 25', attachments: null },
  { id: 'm2', text: 'Є чорна худі M?', attachments: null },
  {
    id: 'm3',
    text: null,
    attachments: [{ type: 'customer_audio', mediaId: 'a', url: '/uploads/customer-media/t1/voice.mp3', transcript: 'Мій інст olena_k' }],
  },
];

beforeEach(() => jest.mocked(unlink).mockClear());

describe('PersonalDataScrubber', () => {
  it('scrubs the messages that hold personal data, clears checkout, traces and the customer, then deletes the files', async () => {
    const { scrubber, runner, writes } = setup(MESSAGES);
    const [result] = await scrubber.run();

    expect(result).toEqual({
      tenantId: 't1', slug: 'taptap', days: 3,
      conversations: 1, messages: 2, files: 1, checkouts: 1, traces: 2, briefs: 1, teamQuestions: 1, teamNotices: 3, replyDrafts: 2,
      teamFacts: 2, customers: 1, backgrounds: 2, learningPairs: 0,
    });
    // m2 has nothing to take out and isn't written.
    const messageWrites = writes.filter((w) => w.sql.startsWith('UPDATE messages'));
    expect(messageWrites.map((w) => w.params[0])).toEqual(['m1', 'm3']);
    expect(messageWrites[0].params).toEqual(['m1', "[ім'я], [телефон], відділення [номер]", null]);
    expect(messageWrites[1].params[1]).toBeNull();
    expect(JSON.parse(messageWrites[1].params[2] as string)).toEqual([
      { type: 'customer_audio', mediaId: 'a', transcript: "Мій інст [ім'я]", removedAt: expect.any(String) },
    ]);

    const marked = writes.find((w) => /UPDATE conversations\s+SET personal_data_scrubbed_at = now\(\)/.test(w.sql));
    expect(marked).toBeDefined();
    expect(writes.find((w) => w.sql.startsWith('UPDATE instagram_media_mappings'))?.params).toEqual([
      't1',
      ['/uploads/customer-media/t1/voice.mp3'],
    ]);
    expect(runner.commitTransaction).toHaveBeenCalled();
    expect(runner.rollbackTransaction).not.toHaveBeenCalled();
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(jest.mocked(unlink).mock.calls[0][0]).toMatch(/uploads\/customer-media\/t1\/voice\.mp3$/);
  });

  it('a dry run counts the same, then rolls back and deletes nothing', async () => {
    const { scrubber, runner } = setup(MESSAGES);
    const [result] = await scrubber.run({ dryRun: true });

    expect(result).toMatchObject({
      conversations: 1, messages: 2, files: 1, checkouts: 1, traces: 2, briefs: 1, teamQuestions: 1, teamNotices: 3, replyDrafts: 2,
      teamFacts: 2, customers: 1,
      backgrounds: 2,
    });
    expect(runner.rollbackTransaction).toHaveBeenCalled();
    expect(runner.commitTransaction).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it("takes a lead brief's Telegram nick and phone out of the messages, and clears the brief's contact and answers", async () => {
    const { scrubber, writes } = setup([{ id: 'm4', text: 'Мій тг @olena_cafe, телефон 050 111 22 33', attachments: null }]);
    await scrubber.run();
    expect(writes.find((w) => w.sql.startsWith('UPDATE messages'))?.params).toEqual(['m4', "Мій тг [ім'я], телефон [телефон]", null]);
    expect(writes.find((w) => w.sql.startsWith('UPDATE lead_briefs'))?.params).toEqual(['c1', 't1']);
    for (const field of ['contact_telegram = NULL', 'contact_phone = NULL', 'contact_name = NULL', "answers = '{}'::jsonb", 'summary = NULL', 'preferred_call_time = NULL', 'card_changes = NULL']) {
      expect(CLEAR_BRIEFS).toContain(field);
    }
    expect(CLEAR_BRIEFS).not.toMatch(/\b(kind|services|status|submitted_at)\s*=/);
  });

  it("clears the conversation's questions to the team, and the team's facts about a lead with the lead's data (3c)", async () => {
    const { scrubber, writes } = setup(MESSAGES);
    await scrubber.run();
    expect(writes.find((w) => w.sql.startsWith('UPDATE team_questions'))?.params).toEqual(['c1', 't1']);
    for (const field of ['question = NULL', 'contact_words = NULL', 'answer = NULL']) expect(CLEAR_TEAM_QUESTIONS).toContain(field);
    expect(CLEAR_TEAM_QUESTIONS).not.toMatch(/\b(number|status|asked_at)\s*=/);
    // A lead's facts go when the customer has nothing left to scrub, before the customer's own row is cleared.
    const order = writes.map((w) => w.sql);
    const facts = order.findIndex((s) => s.startsWith('UPDATE team_facts'));
    expect(facts).toBeGreaterThan(-1);
    expect(facts).toBeLessThan(order.findIndex((s) => s.startsWith('UPDATE customers')));
    expect(writes[facts].params).toEqual(['t1', 3]);
    expect(CLEAR_LEAD_FACTS).toContain("f.scope = 'contact'");
    expect(CLEAR_LEAD_FACTS).toContain('text = NULL');
    // Store facts stay: they hold nothing about one person.
    expect(CLEAR_LEAD_FACTS).not.toContain("scope = 'store'");
  });

  it("clears the note and the client's words of the conversation's messages to the team, keeping mode and date (3e)", async () => {
    const { scrubber, writes } = setup(MESSAGES);
    await scrubber.run();
    expect(writes.find((w) => w.sql.startsWith('UPDATE team_notices'))?.params).toEqual(['c1', 't1']);
    for (const field of ['text = NULL', 'contact_words = NULL']) expect(CLEAR_TEAM_NOTICES).toContain(field);
    expect(CLEAR_TEAM_NOTICES).toContain('WHERE conversation_id = $1 AND tenant_id = $2');
    expect(CLEAR_TEAM_NOTICES).not.toMatch(/\b(mode|created_at|telegram_messages)\s*=/);
  });

  it("clears what a closed draft of a reply held (hybrid mode, stage 6), per conversation, and leaves an open one", async () => {
    const { scrubber, writes } = setup(MESSAGES);
    await scrubber.run();
    expect(writes.find((w) => w.sql.startsWith('UPDATE reply_drafts'))?.params).toEqual(['c1', 't1']);
    for (const field of ['contact_words = NULL', 'reply_text = NULL', "extras = '[]'::jsonb", 'feedback = NULL', 'outcome = NULL']) {
      expect(CLEAR_REPLY_DRAFTS).toContain(field);
    }
    expect(CLEAR_REPLY_DRAFTS).toContain('WHERE conversation_id = $1 AND tenant_id = $2');
    expect(CLEAR_REPLY_DRAFTS).toContain("status NOT IN ('pending', 'approved', 'rework', 'sending')");
    expect(CLEAR_REPLY_DRAFTS).not.toMatch(/\b(status|approved_by|telegram_messages|sent_at)\s*=/);
  });

  it("cleans learning mode's pairs from the conversation like its messages, keeping the pair for «Навчання»", async () => {
    const { scrubber, writes } = setup(MESSAGES, [
      {
        id: 'p1',
        transcript_json: [
          { speaker: 'customer', text: 'Я Іваненко Олена, 067 123 45 67, скільки коштує?' },
          { speaker: 'manager', text: 'Вітаю, Олено! Від 18 000 грн' },
        ],
        bot_reply: 'Олена, від 18 000 грн на місяць',
      },
      { id: 'p2', transcript_json: [{ speaker: 'customer', text: 'Скільки коштує?' }, { speaker: 'manager', text: 'Від 18 000' }], bot_reply: null },
    ]);
    const [result] = await scrubber.run();
    expect(result.learningPairs).toBe(1);
    const pairWrites = writes.filter((w) => w.sql.startsWith('UPDATE extracted_conversation_fragments'));
    // p2 has nothing to take out and isn't written.
    expect(pairWrites.map((w) => w.params[0])).toEqual(['p1']);
    expect(JSON.parse(pairWrites[0].params[1] as string)).toEqual([
      { speaker: 'customer', text: "Я [ім'я], [телефон], скільки коштує?" },
      { speaker: 'manager', text: 'Вітаю! Від 18 000 грн' },
    ]);
    expect(pairWrites[0].params[2]).not.toContain('Олена');
  });

  it("clears the username of an agency's backgrounds once the read is the store's days old, keeping the summary (5a)", async () => {
    const { scrubber, writes } = setup(MESSAGES);
    await scrubber.run();
    expect(writes.find((w) => w.sql.startsWith('UPDATE contact_backgrounds'))?.params).toEqual(['t1', 3]);
    expect(CLEAR_BACKGROUND_USERNAMES).toContain('username = NULL');
    expect(CLEAR_BACKGROUND_USERNAMES).toContain("read_at < now() - make_interval(days => $2)");
    expect(CLEAR_BACKGROUND_USERNAMES).not.toMatch(/\b(summary|agreed|open_items|kind)\s*=/);
  });

  it('keeps why a turn was silent: the trace step never touches silent_reason or the engagement rule', () => {
    expect(CLEAR_TRACES).not.toContain('silent_reason');
    expect(CLEAR_TRACES).not.toContain('engagement_rule');
  });

  it("keeps a contact's standing: codes and dates, so a muted contact stays muted after the scrub", () => {
    for (const column of ['agent_standing', 'engage_asked_at']) expect(CLEAR_CUSTOMERS).not.toContain(column);
    for (const field of ['username = NULL', 'full_name = NULL', 'phone = NULL', 'metadata = NULL']) expect(CLEAR_CUSTOMERS).toContain(field);
  });

  it('rolls back and logs a store that fails, without throwing', async () => {
    const { scrubber, runner, logger } = setup(MESSAGES);
    runner.query.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    await expect(scrubber.run()).resolves.toEqual([]);
    expect(runner.rollbackTransaction).toHaveBeenCalled();
    expect(runner.release).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('taptap'));
    expect(unlink).not.toHaveBeenCalled();
  });
});
