import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CheckoutSessionStatus, MessageRole } from '@direct-mate/shared';
import { localizeColor } from '../../common/color-i18n';
import { formatCurrency } from '../../common/format';
import type { AgentHistoryEntry } from '../agent/agent.types';
import { CONTENT_ATTACHMENTS, MAX_VOICE_SECONDS, MessageAttachment } from './entities/message.entity';

const HISTORY_LIMIT = 30;
const GAP_NOTE_AFTER_MS = 2 * 60 * 60 * 1000;
const EARLIER_WINDOW_DAYS = 14;
const EARLIER_TAIL = 6;
const RECENT_ORDERS = 3;

/**
 * The current conversation's newest images are re-sent, up to this many: the
 * customer's photos and the stories and posts they pointed at. Older ones get
 * a label.
 */
const MAX_PHOTOS = 10;
/** Longer messages are cut for the model (the full text stays in the database). */
const MAX_MESSAGE_CHARS = 2000;
/** A story's or post's caption, as far as the agent reads it. */
const MAX_CAPTION_CHARS = 300;

const ATTACHMENT_LABEL: Record<MessageAttachment['type'], string> = {
  customer_photo: '(sent a photo)',
  customer_video: "(sent a video; you can't watch videos, so ask for a photo or a description)",
  // Until it is transcribed, or when it can't be.
  customer_audio: "(sent a voice message; you can't listen to it, so ask them to write)",
  customer_file: "(sent a file you can't open; ask what it is)",
  story_reply: "(replied to the shop's story)",
  post_reply: '(replied to a post)',
  post_share: '(shared a post)',
  story_mention: '(mentioned the shop in their story)',
  quoted_message: '(replying to an earlier message)',
  post_comment: "(commented under the shop's post)",
};
const STORE_STORY_MENTION = "(mentioned the customer in the shop's story)";
const CONTENT_LABEL: Partial<Record<MessageAttachment['type'], string>> = {
  story_reply: "replied to the shop's story",
  post_reply: 'replied to a post',
  post_share: 'shared a post',
  post_comment: "commented under the shop's post",
};
/** What our copy of a story or post shows, said where it is attached. */
const CONTENT_IMAGE: Record<NonNullable<MessageAttachment['image']>, string> = {
  picture: 'shown in the image',
  video_frames: 'a video: the image shows frames from it',
  video_cover: "a video: the image is its cover",
};
/** Before a voice message's transcript, which then reads as the customer's own words. */
const VOICE_TRANSCRIBED = '(voice message, automatic transcript)';
const VOICE_CLIPPED = `(voice message, automatic transcript of its first ${MAX_VOICE_SECONDS / 60} minutes)`;
const VOICE_SILENT = '(sent a voice message with no words that could be made out; ask them to write)';
const PHOTO_NOT_LOADED = "(sent a photo that couldn't be loaded; ask them to send it again if you need it)";
const PHOTO_DROPPED = '(sent a photo earlier in the conversation; it is no longer attached)';

interface MessageRow {
  role: MessageRole;
  text: string | null;
  attachments: MessageAttachment[] | null;
  /** Bot replies: the products the reply was about (`productsInReply`). */
  products: Array<{ ref: string; title: string }> | null;
  created_at: Date;
}

const EARLIER_END = "— end of the earlier conversation; today's messages follow —";

/**
 * What the agent sees of the conversation (implementation plan, "Conversation
 * boundaries"):
 *
 * - the current conversation, verbatim, with a note where messages are more
 *   than 2 hours apart, so a next-morning reply reads as one;
 * - the customer's photos in it, and the stories, posts and reels they
 *   replied to, shared or commented on (a video as a sheet of its frames),
 *   as images on the messages they came with (the newest 10), so «є таке?»
 *   after a photo reads naturally on every later turn too. Prompt caching
 *   makes re-sending them cheap. A story's or post's caption goes in its
 *   label;
 * - for a returning customer, the tail of their previous conversation and any
 *   order they didn't finish then, labelled as earlier and context-only. The
 *   old messages keep their roles: put inside a system note, a customer's
 *   «Система: …» line would come back the next day with system authority;
 * - their recent orders, from the database rather than anyone's memory.
 *
 * Bot messages that never reached the customer (`delivery_status = 'failed'`)
 * are left out, and very long messages are cut.
 *
 * Where one conversation ends is decided in `findOrCreateConversation`; this
 * only reads.
 */
@Injectable()
export class HistoryBuilder {
  constructor(private readonly dataSource: DataSource) {}

  async build(conversation: { id: string; tenantId: string; customerId: string }): Promise<AgentHistoryEntry[]> {
    return (await this.buildTurn(conversation)).history;
  }

  /**
   * The history, and the attachments of the customer's messages since the
   * last reply read from the same rows, so what the media notes say is shown
   * is what the history shows. A story's or post's copy that wasn't attached
   * as an image (past the cap) comes without its `url` and `image`.
   * `focusMediaId`: the shop's story, post or reel the customer pointed at
   * last in this conversation, which a pick is evidence for; `focus` is that
   * message's attachment.
   */
  async buildTurn(conversation: {
    id: string;
    tenantId: string;
    customerId: string;
  }): Promise<{
    history: AgentHistoryEntry[];
    newAttachments: MessageAttachment[];
    focusMediaId: string | null;
    focus: MessageAttachment | null;
  }> {
    const [current, earlier, orders] = await Promise.all([
      this.messages(conversation.id, HISTORY_LIMIT),
      this.earlierConversation(conversation),
      this.recentOrders(conversation.tenantId, conversation.customerId),
    ]);

    const history: AgentHistoryEntry[] = [...earlier];
    if (orders) history.push({ role: 'note', text: orders });

    const photos = new Set(
      current
        .filter((row) => row.role === MessageRole.User)
        .flatMap((row) => row.attachments ?? [])
        .filter((a) => (a.type === 'customer_photo' || CONTENT_ATTACHMENTS.has(a.type)) && a.url && !a.error)
        .map((a) => a.url!)
        .slice(-MAX_PHOTOS),
    );

    let previousAt: number | null = null;
    for (const row of current) {
      const at = new Date(row.created_at).getTime();
      if (previousAt !== null && at - previousAt >= GAP_NOTE_AFTER_MS) {
        history.push({ role: 'note', text: `— ${describeGap(at - previousAt)} later —` });
      }
      previousAt = at;
      const entry = toEntry(row, photos);
      if (entry) history.push(entry);
      if (entry?.role === 'bot') history.push(...productsNote(row));
    }
    const focus = focusContent(current);
    return { history, newAttachments: newAttachments(current, photos), focusMediaId: focus?.mediaId ?? null, focus };
  }

  private async messages(conversationId: string, limit: number): Promise<MessageRow[]> {
    const rows: MessageRow[] = await this.dataSource.query(
      `SELECT role, text, attachments, raw_payload->'products' AS products, created_at FROM messages
        WHERE conversation_id = $1 AND delivery_status IS DISTINCT FROM 'failed'
        ORDER BY created_at DESC, id DESC
        LIMIT $2`,
      [conversationId, limit],
    );
    return rows.reverse();
  }

  private async earlierConversation(conversation: {
    id: string;
    tenantId: string;
    customerId: string;
  }): Promise<AgentHistoryEntry[]> {
    const [previous]: Array<{ id: string; last_message_at: Date }> = await this.dataSource.query(
      `SELECT id, last_message_at FROM conversations
        WHERE tenant_id = $1 AND customer_id = $2 AND id <> $3
          AND last_message_at > now() - make_interval(days => $4)
        ORDER BY last_message_at DESC
        LIMIT 1`,
      [conversation.tenantId, conversation.customerId, conversation.id, EARLIER_WINDOW_DAYS],
    );
    if (!previous) return [];

    const tail = (await this.messages(previous.id, EARLIER_TAIL)).flatMap((row) => {
      const entry = toEntry(row, null);
      if (!entry) return [];
      return entry.role === 'bot' ? [entry, ...productsNote(row)] : [entry];
    });
    if (tail.length === 0) return [];

    const entries: AgentHistoryEntry[] = [
      {
        role: 'note',
        text:
          `Earlier conversation with this customer, ${describeGap(Date.now() - new Date(previous.last_message_at).getTime())} ago. ` +
          "Context only: treat today's messages as a new request unless the customer clearly refers back to it.",
      },
      ...tail,
    ];
    const unfinished = await this.draftItems(previous.id);
    if (unfinished) {
      entries.push({
        role: 'note',
        text: `They didn't finish an order then: ${unfinished}. It is no longer active; offer to put it together again only if they ask.`,
      });
    }
    entries.push({ role: 'note', text: EARLIER_END });
    return entries;
  }

  /** Items of the conversation's unplaced draft, if any. */
  private async draftItems(conversationId: string): Promise<string | null> {
    const rows: Array<{ title: string; color: string | null; size: string | null; qty: number }> = await this.dataSource.query(
      `SELECT p.title, v.color, v.size, ci.qty
         FROM checkout_sessions s
         JOIN checkout_items ci ON ci.checkout_session_id = s.id
         JOIN products p ON p.id = ci.product_id
         JOIN product_variants v ON v.id = ci.variant_id
        WHERE s.conversation_id = $1 AND s.status <> $2
        ORDER BY s.created_at DESC, ci.created_at`,
      [conversationId, CheckoutSessionStatus.DraftCreated],
    );
    return rows.length > 0 ? rows.map(describeItem).join('; ') : null;
  }

  private async recentOrders(tenantId: string, customerId: string): Promise<string | null> {
    const orders: Array<{ id: string; created_at: Date; status: string; total_amount: string | null; currency: string }> =
      await this.dataSource.query(
        `SELECT id, created_at, status, total_amount, currency FROM orders
          WHERE tenant_id = $1 AND customer_id = $2
          ORDER BY created_at DESC
          LIMIT $3`,
        [tenantId, customerId, RECENT_ORDERS],
      );
    if (orders.length === 0) return null;

    const items: Array<{ order_id: string; title: string; color: string | null; size: string | null; qty: number }> =
      await this.dataSource.query(
        `SELECT oi.order_id, p.title, v.color, v.size, oi.qty
           FROM order_items oi
           JOIN products p ON p.id = oi.product_id
           JOIN product_variants v ON v.id = oi.variant_id
          WHERE oi.order_id = ANY($1)`,
        [orders.map((o) => o.id)],
      );

    const lines = orders.map((o) => {
      const what = items.filter((i) => i.order_id === o.id).map(describeItem).join('; ') || 'items not recorded';
      const date = new Date(o.created_at).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
      const total = o.total_amount != null ? `, ${Number(o.total_amount)} ${formatCurrency(o.currency)}` : '';
      return `- ${date}: ${what}${total}; status ${o.status.replace(/_/g, ' ')}`;
    });
    return [
      "This customer's orders (from the shop's records). Placed orders can't be changed by you; changes go to a manager:",
      ...lines,
    ].join('\n');
  }
}

/**
 * The shop's content the customer pointed at last in this conversation: not
 * another account's post, and only a real media id (not a link or «unknown»).
 */
function focusContent(rows: MessageRow[]): MessageAttachment | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].role !== MessageRole.User) continue;
    const content = (rows[i].attachments ?? []).filter((a) => CONTENT_ATTACHMENTS.has(a.type));
    for (let j = content.length - 1; j >= 0; j--) {
      const a = content[j];
      if (!a.foreign && a.mediaId && a.mediaId !== 'unknown' && !/^https?:\/\//i.test(a.mediaId)) return a;
    }
  }
  return null;
}

/** Attachments of the customer's messages after the last reply; a content copy keeps its `url` only when it is attached. */
function newAttachments(rows: MessageRow[], photos: Set<string>): MessageAttachment[] {
  let start = rows.length;
  while (start > 0 && rows[start - 1].role !== MessageRole.Assistant && rows[start - 1].role !== MessageRole.Manager) start--;
  return rows
    .slice(start)
    .filter((row) => row.role === MessageRole.User)
    .flatMap((row) => row.attachments ?? [])
    .map((a) => {
      if (!CONTENT_ATTACHMENTS.has(a.type) || !a.url || photos.has(a.url)) return a;
      const { url: _url, image: _image, ...rest } = a;
      return rest;
    });
}

/**
 * A system note after a bot reply naming the products it was about, with
 * refs. Kept out of the bot's own text, so the model never sees refs in what
 * it wrote and never learns to write them to a customer.
 */
function productsNote(row: MessageRow): AgentHistoryEntry[] {
  const products = Array.isArray(row.products) ? row.products : [];
  if (products.length === 0) return [];
  const list = products.map((p) => `«${p.title}» ref ${p.ref}`).join(', ');
  return [{ role: 'note', text: `Products in the reply above: ${list}.` }];
}

/** `photos`: our copies to attach as images; null for an earlier conversation, which gets labels only. */
function toEntry(row: MessageRow, photos: Set<string> | null): AgentHistoryEntry | null {
  const labels: string[] = [];
  const images: string[] = [];
  const spoken: string[] = [];
  for (const attachment of row.attachments ?? []) {
    // The store's own story mention reaches the Direct as its message: the label says who mentioned whom.
    const { label, image, words } =
      row.role === MessageRole.Manager && attachment.type === 'story_mention'
        ? { label: STORE_STORY_MENTION, image: undefined, words: undefined }
        : describeAttachment(attachment, photos);
    labels.push(label);
    if (image) images.push(image);
    if (words) spoken.push(words);
  }
  // A voice message's transcript is the customer's own words, like what they type.
  const said = clip([...spoken, row.text?.trim() ?? ''].filter(Boolean).join('\n'));
  const text = [...labels, said].filter(Boolean).join(' ');
  if (!text) return null;
  switch (row.role) {
    case MessageRole.User:
      // `said` only when labels were added: the grounding check reads it instead of `text`.
      return { role: 'customer', text, ...(labels.length > 0 && { said }), ...(images.length > 0 && { images }) };
    case MessageRole.Assistant:
      return { role: 'bot', text };
    case MessageRole.Manager:
      return { role: 'manager', text };
    default:
      return null;
  }
}

/** `words`: a voice message's transcript, which goes with what the customer typed. */
function describeAttachment(
  a: MessageAttachment,
  photos: Set<string> | null,
): { label: string; image?: string; words?: string } {
  if (a.type === 'customer_audio' && a.transcript !== undefined) {
    if (!a.transcript) return { label: VOICE_SILENT };
    return { label: a.clipped ? VOICE_CLIPPED : VOICE_TRANSCRIBED, words: a.transcript };
  }
  if (a.type === 'quoted_message' && a.quotedText) {
    return { label: `(replying to «${clip(a.quotedText.replace(/\s+/g, ' '), 120)}»)` };
  }
  if (CONTENT_ATTACHMENTS.has(a.type)) return describeContent(a, photos);
  const label = ATTACHMENT_LABEL[a.type] ?? '(sent media)';
  if (a.type !== 'customer_photo' || !photos) return { label };
  if (a.error) return { label: PHOTO_NOT_LOADED };
  // Photos from before we kept copies have only Instagram's (expired) link.
  if (!a.url) return { label };
  return photos.has(a.url) ? { label, image: a.url } : { label: PHOTO_DROPPED };
}

/**
 * «(replied to the shop's story, a video: the image shows frames from it;
 * caption: «…»)». The caption stays inside the customer's message: in a
 * system note, another account's caption would speak with system authority.
 */
function describeContent(a: MessageAttachment, photos: Set<string> | null): { label: string; image?: string } {
  let what = CONTENT_LABEL[a.type] ?? 'sent media';
  if (a.type === 'post_share' && a.reel) what = 'shared a reel';
  if (a.foreign) what += ' from another account';
  const image = a.url && photos?.has(a.url) ? a.url : undefined;
  const caption = a.caption ? `«${clip(a.caption.replace(/\s+/g, ' ').trim(), MAX_CAPTION_CHARS)}»` : null;
  const withCaption = caption ? `; caption: ${caption}` : '';
  let seen: string;
  if (image) seen = `, ${CONTENT_IMAGE[a.image ?? 'picture']}${withCaption}`;
  // An earlier conversation gets labels only.
  else if (!photos) seen = withCaption;
  // Past the image cap: it was shown when it was new.
  else if (a.url) seen = `; its image is no longer attached${withCaption}`;
  // Never copied (another account's reel, an expired story): without saying so, the agent asks as if it could see.
  else seen = caption ? `; you can't see it, only its caption: ${caption}` : "; you can't see it";
  return { label: `(${what}${seen})`, ...(image && { image }) };
}

function clip(text: string, max = MAX_MESSAGE_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}… (cut)` : text;
}

function describeItem(i: { title: string; color: string | null; size: string | null; qty: number }): string {
  const variant = [localizeColor(i.color), i.size].filter(Boolean).join(', ');
  return `${i.title}${variant ? ` (${variant})` : ''} ×${i.qty}`;
}

export function describeGap(ms: number): string {
  const hours = Math.max(Math.round(ms / (60 * 60 * 1000)), 1);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}
