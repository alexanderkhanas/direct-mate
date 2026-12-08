import { ForbiddenException } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';

const OWNER: JwtPayload = { sub: 'u1', email: 'owner@agency.test', role: 'owner', tenantId: 't1' };

function setup() {
  const history = { reset: jest.fn(async () => ({ import: null })) };
  const controller = new OnboardingController({} as never, {} as never, {} as never, history as never, {} as never);
  return { controller, history };
}

describe('OnboardingController: «Почати з нуля»', () => {
  it('lets a superadmin reset the read of the picked store, in their own session or viewing it as the owner', async () => {
    const own = setup();
    await own.controller.historyReset({ ...OWNER, role: 'superadmin', tenantId: 't9' });
    expect(own.history.reset).toHaveBeenCalledWith('t9');

    const viewing = setup();
    await viewing.controller.historyReset({ ...OWNER, imp: 'sa1' });
    expect(viewing.history.reset).toHaveBeenCalledWith('t1');
  });

  it("refuses the store's own people", async () => {
    const { controller, history } = setup();
    expect(() => controller.historyReset(OWNER)).toThrow(ForbiddenException);
    expect(history.reset).not.toHaveBeenCalled();
  });
});
