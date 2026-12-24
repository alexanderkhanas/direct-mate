import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { DemoController } from './demo.controller';
import { DemoEnabledGuard } from './demo-enabled.guard';

const guard = (enabled: unknown) => new DemoEnabledGuard({ get: () => enabled } as never);

describe('public demo', () => {
  it("doesn't exist unless switched on", () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, DemoController)).toEqual([DemoEnabledGuard]);
    expect(() => guard(false).canActivate()).toThrow(NotFoundException);
    expect(() => guard(undefined).canActivate()).toThrow(NotFoundException);
    expect(guard(true).canActivate()).toBe(true);
  });

  it("limits by nginx's address, not by one the caller wrote", async () => {
    const limiter = { acceptSession: jest.fn(() => ({ ok: true })) };
    const demo = { hasAnyTenant: () => true, getTenantId: () => 't1' };
    const buffer = { appendAndSchedule: jest.fn(async () => ({})) };
    const controller = new DemoController(demo as never, buffer as never, limiter as never, {} as never);
    const req = { headers: { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '6.6.6.6' }, ip: '6.6.6.6' };
    await controller.message({ sessionKey: 's1', text: 'hi' } as never, req as never, {} as never);
    expect(limiter.acceptSession).toHaveBeenCalledWith('203.0.113.7', 's1', 'demo-women-clothes');
  });
});
