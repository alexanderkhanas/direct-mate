import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DraftItemDto, DraftSettleDto, OnboardingController } from './onboarding.controller';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';

const OWNER: JwtPayload = { sub: 'u1', email: 'owner@agency.test', role: 'owner', tenantId: 't1' };

function setup() {
  const history = {
    reset: jest.fn(async () => ({ import: null })),
    rejectDraftItem: jest.fn(async () => ({ import: null })),
    settleDraftParts: jest.fn(async () => ({ import: null })),
  };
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

describe('OnboardingController: «Відхилити» on a draft item', () => {
  const errors = (body: Record<string, unknown>) => validateSync(plainToInstance(DraftItemDto, body)).map((e) => e.property);
  const draftedAt = '2026-12-08T10:00:00.000Z';

  it("passes the store's own owner through, for their store", async () => {
    const { controller, history } = setup();
    await controller.historyDraftReject(OWNER, { draftedAt, item: 'questions:2', rejected: true });
    expect(history.rejectDraftItem).toHaveBeenCalledWith('t1', { draftedAt, item: 'questions:2', rejected: true });
  });

  it('takes only an item id the draft uses', () => {
    expect(errors({ draftedAt, item: 'questions:2', rejected: true })).toEqual([]);
    expect(errors({ draftedAt, item: 'tone', rejected: false })).toEqual([]);
    expect(errors({ draftedAt, item: 'cities:0', rejected: true })).toEqual(['item']);
    expect(errors({ draftedAt, item: 'tone ', rejected: true })).toEqual(['item']);
    expect(errors({ draftedAt, item: 'services:100', rejected: true })).toEqual(['item']);
    expect(errors({ draftedAt, item: 'tone', rejected: 'yes' })).toEqual(['rejected']);
  });
});

describe('OnboardingController: parts of Settings saved with the draft in them', () => {
  const errors = (body: Record<string, unknown>) => validateSync(plainToInstance(DraftSettleDto, body)).map((e) => e.property);
  const draftedAt = '2026-12-08T10:00:00.000Z';

  it("passes the store's own owner through, for their store", async () => {
    const { controller, history } = setup();
    await controller.historyDraftSettle(OWNER, { draftedAt, parts: ['services', 'tone'] });
    expect(history.settleDraftParts).toHaveBeenCalledWith('t1', { draftedAt, parts: ['services', 'tone'] });
  });

  it('takes only the parts the draft fills, at least one', () => {
    expect(errors({ draftedAt, parts: ['services', 'conversation', 'contacts', 'notes', 'tone'] })).toEqual([]);
    expect(errors({ draftedAt, parts: [] })).toEqual(['parts']);
    expect(errors({ draftedAt, parts: ['team'] })).toEqual(['parts']);
    expect(errors({ draftedAt, parts: 'services' })).toEqual(['parts']);
  });
});
