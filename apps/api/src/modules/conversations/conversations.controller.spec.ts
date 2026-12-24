import { ConversationStatus } from '@direct-mate/shared';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';

const OWNER: JwtPayload = { sub: 'u1', email: 'o@agency.ua', role: 'owner', tenantId: 't1' };

function setup() {
  const row = { id: 'c1', tenantId: 't1', status: ConversationStatus.Active, needsHandoff: true, autoResumeAt: new Date(0) as Date | null };
  const repo = {
    findOne: jest.fn(async ({ where }: { where: { id: string; tenantId?: string } }) =>
      where.id === row.id && (!where.tenantId || where.tenantId === row.tenantId) ? row : null,
    ),
    findOneOrFail: jest.fn(async () => row),
    update: jest.fn(async (_id: string, patch: object) => void Object.assign(row, patch)),
  };
  const service = new ConversationsService(repo as never, {} as never, {} as never, {} as never, {} as never);
  return { row, repo, controller: new ConversationsController(service, {} as never) };
}

describe('«Take over» in the admin', () => {
  it('needs no body, and an auto-resume time left from before no longer hands the chat back', async () => {
    const { row, controller } = setup();
    await controller.takeover(OWNER, 'c1');
    expect(row).toMatchObject({ status: ConversationStatus.HumanInControl, needsHandoff: false, autoResumeAt: null });
  });

  it("can't take over another store's conversation", async () => {
    const { repo, controller } = setup();
    await expect(controller.takeover({ ...OWNER, tenantId: 't2' }, 'c1')).rejects.toThrow('not found');
    expect(repo.update).not.toHaveBeenCalled();
  });
});
