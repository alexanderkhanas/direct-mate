import type { StyleViolation } from '../agent.types';
import { BANNED_PHRASES, RUSSISMS } from './style-guide.uk';

const MAX_REPLY_CHARS = 900;

/**
 * Deterministic style check before sending: russisms, call-centre phrases,
 * and anything the store banned (`brandConfig.disallowedPhrases`, e.g. 💛 for
 * a menswear store). Adds no latency to a clean reply.
 *
 * `maxChars` and `allowRules` are the agency's `style` settings (a longer cap;
 * a banned phrase its managers do use). Left out, the shop's defaults apply.
 */
export function checkStyle(
  text: string,
  opts: { disallowedPhrases: string[]; maxChars?: number; allowRules?: readonly string[] },
): StyleViolation[] {
  const violations: StyleViolation[] = [];
  const allowed = new Set(opts.allowRules ?? []);
  for (const rule of [...RUSSISMS, ...BANNED_PHRASES]) {
    if (allowed.has(rule.id)) continue;
    const match = text.match(rule.pattern);
    if (match) violations.push({ rule: rule.id, match: match[0], fix: `use ${rule.right} instead` });
  }
  // Instagram splits a text over 1,000 bytes (~500 Cyrillic characters) into
  // separate DMs; a reply this long is no longer a chat message.
  const maxChars = opts.maxChars ?? MAX_REPLY_CHARS;
  if (text.length > maxChars) {
    violations.push({
      rule: 'too_long',
      match: `${text.length} characters`,
      fix: `keep the reply under ${maxChars} characters: fewer products, shorter sentences`,
    });
  }
  const lower = text.toLowerCase();
  for (const phrase of opts.disallowedPhrases) {
    if (phrase && lower.includes(phrase.toLowerCase())) {
      violations.push({ rule: 'store_disallowed', match: phrase, fix: 'this store never uses it; remove it' });
    }
  }
  return violations;
}
