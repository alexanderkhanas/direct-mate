import { MailService } from './mail.service';

const MESSAGE = { to: 'owner@store.ua', subject: 'Тема', text: 'Текст', html: '<p>Текст</p>' };
const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

const service = (values: Record<string, string>) => new MailService({ get: (key: string) => values[key] } as never);

describe('MailService', () => {
  it("sends through Resend's API with the key, from the configured sender", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => '{"id":"e1"}' };
    }) as never;
    const mail = service({ 'mail.apiKey': 're_test', 'mail.from': 'DirectMate <no-reply@directmate.app>' });
    expect(mail.configured()).toBe(true);
    expect(await mail.send(MESSAGE)).toBe(true);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: 'DirectMate <no-reply@directmate.app>',
      to: ['owner@store.ua'],
      subject: 'Тема',
      text: 'Текст',
      html: '<p>Текст</p>',
    });
  });

  it('reports a refusal, an error or a missing key as not sent, and never throws', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 403, text: async () => 'domain not verified' })) as never;
    expect(await service({ 'mail.apiKey': 're_test' }).send(MESSAGE)).toBe(false);
    global.fetch = jest.fn(async () => Promise.reject(new Error('network down'))) as never;
    expect(await service({ 'mail.apiKey': 're_test' }).send(MESSAGE)).toBe(false);
    const keyless = service({});
    global.fetch = jest.fn() as never;
    expect(keyless.configured()).toBe(false);
    expect(await keyless.send(MESSAGE)).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
