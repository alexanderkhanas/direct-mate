import { REDACTED, redact, redactNames } from '../onboarding/history/redact';
import type { MessageAttachment } from '../conversations/entities/message.entity';

/** What the store's records hold about the customer: replaced wherever it appears, before the patterns run. */
export interface KnownPersonalData {
  /** Usernames and names: the Instagram profile's, the checkout's ПІБ. */
  names: string[];
  /** Phones as stored (checkout, customer record), matched by their last nine digits however they are written. */
  phones: string[];
}

/** A known phone written any way: «+380 67 123 45 67», «067-123-4567», «671234567». */
function phonePattern(phone: string): RegExp | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 9) return null;
  const tail = digits.slice(-9).split('').join('[\\s().-]{0,2}');
  return new RegExp(`(?<![\\d+])(?:\\+?\\d{1,3}[\\s().-]{0,2})?(?:0[\\s().-]{0,2})?${tail}(?!\\d)`, 'g');
}

/**
 * A stored message without the customer's personal data: the known phones and
 * names first, then `redact`'s patterns (phones, emails, cards, IBAN, branch
 * numbers, addresses, a name after a greeting), then names in general
 * (`redactNames`). Each becomes a token («[телефон]», «[ім'я]»), so what is
 * left still reads. Running it again changes nothing.
 */
export function scrubText(text: string, known: KnownPersonalData): string {
  let out = text;
  for (const phone of known.phones) {
    const pattern = phonePattern(phone);
    if (pattern) out = out.replace(pattern, REDACTED.phone);
  }
  return redactNames(redact(out, known.names));
}

/**
 * A message's attachments, scrubbed: a voice message's transcript and a quoted
 * message's text go through `scrubText`, and our copy of the customer's own
 * photo or voice message (under `customerMediaPrefix`, the store's folder) is
 * dropped from the attachment and listed in `files` for deletion. Copies of
 * the shop's stories and posts stay.
 */
export function scrubAttachments(
  attachments: MessageAttachment[] | null,
  known: KnownPersonalData,
  customerMediaPrefix: string,
  removedAt: string,
): { attachments: MessageAttachment[] | null; files: string[]; changed: boolean } {
  if (!attachments || attachments.length === 0) return { attachments, files: [], changed: false };
  const files: string[] = [];
  let changed = false;
  const out = attachments.map((a) => {
    const next: MessageAttachment = { ...a };
    if (next.transcript) next.transcript = scrubText(next.transcript, known);
    if (next.quotedText) next.quotedText = scrubText(next.quotedText, known);
    if (next.url && next.url.startsWith(customerMediaPrefix)) {
      files.push(next.url);
      delete next.url;
      next.removedAt = removedAt;
    }
    if (next.transcript !== a.transcript || next.quotedText !== a.quotedText || next.url !== a.url) changed = true;
    return next;
  });
  return { attachments: out, files, changed };
}
