import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EngagementController } from './engagement.controller';

const OWNER = { sub: 'u1', email: 'owner@demo.test', role: 'owner', tenantId: 't1' };
const CONTACT = '6f1c2b1e-8a43-4c5e-9f0a-1b2c3d4e5f60';

function setup(result: 'cleared' | 'not_found' | 'list' = 'cleared') {
  const engagement = {
    contacts: jest.fn(async () => [{ id: CONTACT }]),
    clearStanding: jest.fn(async () => result),
  };
  const neverAnswer = {
    add: jest.fn(async () => ({ names: ['@olena.cafe'] })),
    remove: jest.fn(async () => ({ names: [] })),
  };
  return { controller: new EngagementController(engagement as never, neverAnswer as never), engagement, neverAnswer };
}

describe('EngagementController', () => {
  it("lists only the signed-in user's store", async () => {
    const { controller, engagement } = setup();
    expect(await controller.contacts(OWNER)).toEqual([{ id: CONTACT }]);
    expect(engagement.contacts).toHaveBeenCalledWith('t1');
  });

  it('undoes a standing in the user\'s store with { standing: null }', async () => {
    const { controller, engagement } = setup();
    expect(await controller.update(OWNER, CONTACT, { standing: null })).toEqual({ id: CONTACT, standing: null });
    expect(engagement.clearStanding).toHaveBeenCalledWith('t1', CONTACT);
  });

  it('refuses any other change, and a mute from the never-answer list', async () => {
    const { controller, engagement } = setup();
    for (const body of [{}, { standing: 'mute' }, { standing: 'engage' }, null]) {
      await expect(controller.update(OWNER, CONTACT, body as never)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(engagement.clearStanding).not.toHaveBeenCalled();

    const listed = setup('list');
    const err = await listed.controller.update(OWNER, CONTACT, { standing: null }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ details: { reason: 'never_answer_list' } });
  });

  it("answers 404 for another store's contact and for an id that isn't one", async () => {
    const other = setup('not_found');
    await expect(other.controller.update(OWNER, CONTACT, { standing: null })).rejects.toBeInstanceOf(NotFoundException);

    const malformed = setup();
    await expect(malformed.controller.update(OWNER, 'not-a-uuid', { standing: null })).rejects.toBeInstanceOf(NotFoundException);
    expect(malformed.engagement.clearStanding).not.toHaveBeenCalled();
  });

  it("changes the never-answer list of the signed-in user's store only", async () => {
    const { controller, neverAnswer } = setup();
    expect(await controller.addToNeverAnswer(OWNER, { username: 'olena.cafe' })).toEqual({ names: ['@olena.cafe'] });
    expect(neverAnswer.add).toHaveBeenCalledWith('t1', 'olena.cafe');
    expect(await controller.removeFromNeverAnswer(OWNER, 'olena.cafe')).toEqual({ names: [] });
    expect(neverAnswer.remove).toHaveBeenCalledWith('t1', 'olena.cafe');
    await controller.addToNeverAnswer(OWNER, null as never);
    expect(neverAnswer.add).toHaveBeenLastCalledWith('t1', undefined);
  });
});
