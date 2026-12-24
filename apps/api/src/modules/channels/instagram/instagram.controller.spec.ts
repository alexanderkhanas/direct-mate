import { Logger, UnauthorizedException } from '@nestjs/common';
import { InstagramController } from './instagram.controller';
import { webhookSummary } from './webhook-summary';

const SECRETS = ['Хочу записатись', '+380671234567', 'https://lookaside.fbsbx.com/photo?signature=abc', 'olena.k', 'sender-77'];

const DM = {
  object: 'instagram',
  entry: [
    {
      id: '1784',
      messaging: [
        {
          sender: { id: 'sender-77' },
          recipient: { id: '1784' },
          message: {
            mid: 'mid-1',
            text: 'Хочу записатись, +380671234567',
            attachments: [{ type: 'image', payload: { url: 'https://lookaside.fbsbx.com/photo?signature=abc' } }],
          },
        },
        { sender: { id: '1784' }, recipient: { id: 'sender-77' }, message: { mid: 'mid-2', text: 'Хочу записатись', is_echo: true } },
        { message_edit: { mid: 'mid-3', num_edit: 1 } },
        { sender: { id: 'sender-77' }, reaction: { mid: 'mid-1', emoji: '❤' } },
      ],
      changes: [{ field: 'comments', value: { id: 'c-9', text: 'Хочу записатись', from: { id: 'sender-77', username: 'olena.k' } } }],
    },
  ],
};

function setup(signed: boolean) {
  const lines: string[] = [];
  const record = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(record);
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(record);
  const service = { verifySignature: jest.fn(() => signed), handleWebhook: jest.fn(async (_body: unknown) => undefined) };
  const controller = new InstagramController(service as never);
  const post = () => controller.handleWebhook({ rawBody: Buffer.from('{}') } as never, 'sha256=x', DM);
  return { lines, service, post };
}

afterEach(() => jest.restoreAllMocks());

describe('Instagram webhook log', () => {
  it('names the account, the kinds and the ids, never the words, names, senders or links', async () => {
    const { lines, service, post } = setup(true);
    await expect(post()).resolves.toEqual({ received: true });
    expect(service.handleWebhook).toHaveBeenCalledWith(DM);
    expect(lines).toEqual(['Webhook account 1784: message mid-1, echo mid-2, edit mid-3, other, comments c-9']);
    for (const secret of SECRETS) expect(lines.join('\n')).not.toContain(secret);
  });

  it("logs nothing of a request Meta didn't sign", async () => {
    const { lines, service, post } = setup(false);
    await expect(post()).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.handleWebhook).not.toHaveBeenCalled();
    expect(lines).toEqual(['Webhook rejected: invalid signature']);
  });

  it("logs a failure's message, not the query parameters a database error carries", async () => {
    const { lines, service, post } = setup(true);
    service.handleWebhook.mockRejectedValue(Object.assign(new Error('duplicate key'), { parameters: ['Хочу записатись'] }));
    await post();
    await new Promise((r) => setImmediate(r));
    expect(lines.join('\n')).toContain('Webhook not handled: duplicate key');
    for (const secret of SECRETS) expect(lines.join('\n')).not.toContain(secret);
  });

  it('survives a body it does not know', () => {
    for (const body of [null, undefined, {}, { entry: 'x' }, { entry: [] }]) expect(webhookSummary(body)).toBe('with no entries');
    expect(webhookSummary({ entry: [null, { id: '1' }] })).toBe('account ?: no events; account 1: no events');
  });
});
