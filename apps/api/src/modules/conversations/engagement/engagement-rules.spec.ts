import { DEMO_AGENCY_CONFIG } from '../../../scripts/seed/knowledge/demo-agency';
import type { AgentHistoryEntry } from '../../agent/agent.types';
import { trailingCustomerWords } from '../../agent/customer-text';
import { parseAgencyConfig, type AgencyConfig } from '../../agent/profiles/agency/agency-config';
import { applyRules, asksAboutServices, onNeverAnswerList, usernameKey, type EngagementFacts } from './engagement-rules';

function config(edit: (raw: Record<string, any>) => void = () => undefined): AgencyConfig {
  const raw = structuredClone(DEMO_AGENCY_CONFIG) as Record<string, any>;
  edit(raw);
  const parsed = parseAgencyConfig(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.config;
}

const LISTED = config((raw) => {
  raw.engagement = { neverAnswer: ['@Olya.Team', 'https://www.instagram.com/actor_kyiv/?igsh=abc123'] };
  raw.campaigns = [...raw.campaigns, { keywords: ['+'], instruction: 'Плюс у коментарі: консультація зі знижкою з акції.' }];
});

const facts = (over: Partial<EngagementFacts> = {}): EngagementFacts => ({
  standing: null,
  standingReason: null,
  username: 'olena.cafe',
  config: LISTED,
  repliedBefore: false,
  words: 'Скільки коштує ведення тікток?',
  ...over,
});

/** The new messages as HistoryBuilder writes them: `said` is what the contact typed or dictated, labels left out. */
const contact = (text: string, said?: string): AgentHistoryEntry => ({ role: 'customer', text, ...(said !== undefined && { said }) });
const wordsOf = (...entries: AgentHistoryEntry[]) => trailingCustomerWords(entries);

describe('engagement rules, in order', () => {
  it('silences a contact the team muted, before anything else', () => {
    for (const reason of ['team_no', 'team_not_lead']) {
      expect(applyRules(facts({ standing: 'mute', standingReason: reason, repliedBefore: true, words: 'СТАРТ' }))).toEqual({
        decision: { answer: false, rule: 'muted', silentReason: 'muted' },
        change: null,
      });
    }
  });

  it('silences a username on the never-answer list and mutes it, over «engage» too', () => {
    expect(applyRules(facts({ username: 'olya.team' }))).toEqual({
      decision: { answer: false, rule: 'never_answer_list', silentReason: 'never_answer_list' },
      change: { standing: 'mute', reason: 'never_answer_list' },
    });
    expect(applyRules(facts({ username: 'olya.team', standing: 'engage', standingReason: 'team_yes', repliedBefore: true })).change).toEqual({
      standing: 'mute',
      reason: 'never_answer_list',
    });
    // Already muted by the list: nothing to write.
    expect(applyRules(facts({ username: 'OLYA.TEAM', standing: 'mute', standingReason: 'never_answer_list' }))).toEqual({
      decision: { answer: false, rule: 'never_answer_list', silentReason: 'never_answer_list' },
      change: null,
    });
  });

  it('lifts the list\'s mute once the name is off the list, and the rules go on', () => {
    const lifted = applyRules(facts({ username: 'olena.cafe', standing: 'mute', standingReason: 'never_answer_list' }));
    expect(lifted).toEqual({ decision: null, change: { standing: null } });
    expect(applyRules(facts({ standing: 'mute', standingReason: 'never_answer_list', repliedBefore: true }))).toEqual({
      decision: { answer: true, rule: 'replied_before' },
      change: { standing: null },
    });
  });

  it("keeps the list's mute when the name is unknown (the scrub cleared it) or the settings can't be read", () => {
    for (const over of [{ username: null }, { config: null }]) {
      expect(applyRules(facts({ standing: 'mute', standingReason: 'never_answer_list', ...over }))).toEqual({
        decision: { answer: false, rule: 'never_answer_list', silentReason: 'never_answer_list' },
        change: null,
      });
    }
  });

  it('silences every turn of a store whose settings do not parse, once the standing has had its say', () => {
    expect(applyRules(facts({ config: null, repliedBefore: true, standing: 'engage', standingReason: 'team_yes' })).decision).toEqual({
      answer: false,
      rule: 'config_invalid',
      silentReason: 'config_invalid',
    });
    expect(applyRules(facts({ config: null, standing: 'mute', standingReason: 'team_no' })).decision?.rule).toBe('muted');
  });

  it('lets every turn through once the agent has replied in the conversation, even one with no words', () => {
    expect(applyRules(facts({ repliedBefore: true, words: '' })).decision).toEqual({ answer: true, rule: 'replied_before' });
  });

  it('lets every turn through once the agent asked its team about the conversation, before any reply of its own (3f)', () => {
    // The silent check: the turn with the team's answer, or a nudge while waiting, never meets the screen.
    expect(applyRules(facts({ askedTeam: true, words: 'Ну що там?' })).decision).toEqual({ answer: true, rule: 'asked_team' });
    expect(applyRules(facts({ askedTeam: true, words: '' })).decision).toEqual({ answer: true, rule: 'asked_team' });
    // A reply decides first; a mute and the list still win.
    expect(applyRules(facts({ askedTeam: true, repliedBefore: true })).decision?.rule).toBe('replied_before');
    expect(applyRules(facts({ askedTeam: true, standing: 'mute', standingReason: 'team_not_lead' })).decision?.rule).toBe('muted');
    expect(applyRules(facts({ askedTeam: true, username: 'olya.team' })).decision?.rule).toBe('never_answer_list');
  });

  it('answers a campaign code word, a «+» too, before the no-words rule', () => {
    expect(applyRules(facts({ words: 'старт' })).decision).toEqual({ answer: true, rule: 'campaign' });
    expect(applyRules(facts({ words: '+' })).decision).toEqual({ answer: true, rule: 'campaign' });
    expect(applyRules(facts({ words: 'стартап' })).decision).toBeNull();
  });

  it('silences what has no words: emoji, a sticker, a story reply or mention alone, a voice message nobody could read', () => {
    const silent = { answer: false, rule: 'no_words', silentReason: 'no_words' };
    const noWords = [
      wordsOf(contact('🔥🔥🔥')),
      wordsOf(contact('(sent a photo)', '')), // a sticker or a photo alone
      wordsOf(contact("(replied to the shop's story, shown in the image)", '')),
      wordsOf(contact("(replied to the shop's story, shown in the image) 😍", '😍')), // a story reaction
      wordsOf(contact('(mentioned the shop in their story)', '')),
      wordsOf(contact('(shared a post, shown in the image)', '')),
      wordsOf(contact("(sent a voice message; you can't listen to it, so ask them to write)", '')),
      wordsOf(contact('(sent a photo)', ''), contact('👍')),
    ];
    for (const words of noWords) expect(applyRules(facts({ words })).decision).toEqual(silent);
  });

  it('counts a transcript and the words typed with a story reply as words', () => {
    const transcript = wordsOf(contact('(voice message, automatic transcript) Скільки коштує тікток?', 'Скільки коштує тікток?'));
    expect(applyRules(facts({ words: transcript })).decision).toBeNull();
    const storyReply = wordsOf(contact("(replied to the shop's story, shown in the image) ціна?", 'ціна?'));
    expect(applyRules(facts({ words: storyReply })).decision).toBeNull();
  });

  it('answers a contact the team said to answer, without the screen', () => {
    expect(applyRules(facts({ standing: 'engage', standingReason: 'team_yes' })).decision).toEqual({ answer: true, rule: 'engaged' });
    // No words still comes first.
    expect(applyRules(facts({ standing: 'engage', standingReason: 'team_yes', words: '😍' })).decision?.rule).toBe('no_words');
  });

  it('leaves everything else to the screen', () => {
    expect(applyRules(facts())).toEqual({ decision: null, change: null });
  });
});

describe('the never-answer list', () => {
  it('compares usernames trimmed, without «@», in lower case, and a profile link by its last path segment', () => {
    expect(usernameKey('  @Olena.Cafe ')).toBe('olena.cafe');
    expect(usernameKey('https://www.instagram.com/olena.cafe/')).toBe('olena.cafe');
    expect(usernameKey('instagram.com/Olena.Cafe?igsh=xyz#top')).toBe('olena.cafe');
    expect(onNeverAnswerList('actor_kyiv', LISTED)).toBe(true);
    expect(onNeverAnswerList('@ACTOR_KYIV', LISTED)).toBe(true);
    expect(onNeverAnswerList('actor', LISTED)).toBe(false);
    expect(onNeverAnswerList('', LISTED)).toBe(false);
    expect(onNeverAnswerList('olya.team', config())).toBe(false);
  });
});

describe('a silenced turn worth asking the team about', () => {
  const demo = config();

  it('holds a price word in any form, the Russian ones too, as a whole word', () => {
    for (const words of ['Яка ціна?', 'скиньте прайс-лист', 'Вартість ведення?', 'Скільки?', 'а скіки', 'Що коштуватиме зйомка?', 'Цена?', 'сколько стоит', 'какая стоимость']) {
      expect(asksAboutServices(words, demo)).toBe(true);
    }
    for (const words of ['Цінний досвід, дякую', 'Оль, завтра зйомка о 10', 'стоимостьюх']) {
      expect(asksAboutServices(words, demo)).toBe(false);
    }
  });

  it("names a service by its title or another name customers use, as whole words", () => {
    expect(asksAboutServices('Хочемо рекламний ролик для кавʼярні', demo)).toBe(true);
    expect(asksAboutServices('цікавить ТІКТОК', demo)).toBe(true);
    expect(asksAboutServices('тттт', demo)).toBe(false);
  });
});
