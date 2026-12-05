import { NotFoundException } from '@nestjs/common';
import { TeamQuestionsController } from './team-questions.controller';

const OWNER = { sub: 'u1', email: 'owner@demo.test', role: 'owner', tenantId: 't1' };
const FACT = '6f1c2b1e-8a43-4c5e-9f0a-1b2c3d4e5f60';

function setup(removed = true) {
  const team = {
    facts: jest.fn(async () => [{ id: FACT, number: 7 }]),
    removeFact: jest.fn(async () => removed),
  };
  return { controller: new TeamQuestionsController(team as never), team };
}

describe('TeamQuestionsController', () => {
  it("lists only the signed-in user's store", async () => {
    const { controller, team } = setup();
    expect(await controller.list(OWNER)).toEqual([{ id: FACT, number: 7 }]);
    expect(team.facts).toHaveBeenCalledWith('t1');
  });

  it("removes a fact of the user's store", async () => {
    const { controller, team } = setup();
    await expect(controller.remove(OWNER, FACT)).resolves.toBeUndefined();
    expect(team.removeFact).toHaveBeenCalledWith('t1', FACT);
  });

  it("answers 404 for another store's fact and for an id that isn't one", async () => {
    await expect(setup(false).controller.remove(OWNER, FACT)).rejects.toBeInstanceOf(NotFoundException);
    const malformed = setup();
    await expect(malformed.controller.remove(OWNER, 'not-a-uuid')).rejects.toBeInstanceOf(NotFoundException);
    expect(malformed.team.removeFact).not.toHaveBeenCalled();
  });
});
