import { TeamDeliveryAlerts } from './team-delivery-alerts.service';

const MINUTE = 60 * 1000;

describe('TeamDeliveryAlerts', () => {
  function setup() {
    const telegram = { notifyPlatform: jest.fn(async (_text: string) => true) };
    const service = new TeamDeliveryAlerts({ query: async () => [{ name: 'TapTap', slug: 'taptap' }] } as never, telegram as never);
    const report = (tenantId: string, minutesAgo: number) =>
      service.undelivered({ tenantId, what: 'Картка ліда', since: new Date(Date.now() - minutesAgo * MINUTE) });
    return { telegram, report };
  }

  it('tells us after half an hour, once per store in six hours', async () => {
    const t = setup();
    await t.report('t1', 10);
    expect(t.telegram.notifyPlatform).not.toHaveBeenCalled();
    await t.report('t1', 31);
    await t.report('t1', 36);
    expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(1);
    expect(t.telegram.notifyPlatform.mock.calls[0][0]).toContain('🏪 «TapTap» (taptap)');
    await t.report('t2', 40);
    expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(2);
  });

  it("says it again next time when Telegram didn't take it", async () => {
    const t = setup();
    t.telegram.notifyPlatform.mockResolvedValueOnce(false);
    await t.report('t1', 31);
    await t.report('t1', 36);
    expect(t.telegram.notifyPlatform).toHaveBeenCalledTimes(2);
  });
});
