import { NotFoundException } from '@nestjs/common';
import { ScreenshotApprovalService } from './screenshot-approval.service';

function setup(fragment: Record<string, unknown> | null, customer: Record<string, unknown> | null = null) {
  const saved: Array<Record<string, unknown>> = [];
  const fragmentRepo = {
    findOne: jest.fn(async () => fragment),
    update: jest.fn(async () => undefined),
    manager: { query: jest.fn(async (_sql: string, _params: unknown[]) => (customer ? [customer] : [])) },
  };
  const exampleRepo = {
    create: jest.fn((e: Record<string, unknown>) => e),
    save: jest.fn(async (examples: Array<Record<string, unknown>>) => {
      saved.push(...examples);
      return examples;
    }),
  };
  return { service: new ScreenshotApprovalService(fragmentRepo as never, exampleRepo as never), fragmentRepo, saved };
}

describe('ScreenshotApprovalService.applyFragment', () => {
  it("cleans both lines of personal data before they become examples: the contact's own names, then the patterns", async () => {
    const { service, fragmentRepo, saved } = setup(
      {
        id: 'f1',
        tenantId: 't1',
        conversationId: 'c1',
        scenarioSuggestion: null,
        transcriptJson: [
          { speaker: 'customer', text: 'Привіт, це olena_cafe, мій номер 067 123 45 67. Скільки коштує тікток?' },
          { speaker: 'manager', text: 'Вітаю, Олено! Ведення TikTok від 18 000 грн на місяць' },
        ],
      },
      { username: 'olena_cafe', full_name: 'Олена Коваль', phone: null },
    );
    expect(await service.applyFragment('f1', 't1')).toEqual({ created: 1 });
    expect(fragmentRepo.manager.query.mock.calls[0][1]).toEqual(['c1', 't1']);
    expect(saved[0]).toMatchObject({
      tenantId: 't1',
      customerMessage: "Привіт, це [ім'я], мій номер [телефон]. Скільки коштує тікток?",
      managerReply: 'Вітаю! Ведення TikTok від 18 000 грн на місяць',
    });
    expect(fragmentRepo.update).toHaveBeenCalledWith('f1', { reviewStatus: 'applied' });
  });

  it('a pair with no conversation (a screenshot) gets the patterns only', async () => {
    const { service, fragmentRepo, saved } = setup({
      id: 'f2',
      tenantId: 't1',
      conversationId: null,
      scenarioSuggestion: null,
      transcriptJson: [
        { speaker: 'customer', text: 'Мій телефон 067 123 45 67' },
        { speaker: 'manager', text: 'Дякуємо!' },
      ],
    });
    await service.applyFragment('f2', 't1');
    expect(fragmentRepo.manager.query).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ customerMessage: 'Мій телефон [телефон]', managerReply: 'Дякуємо!' });
  });

  it("another store's fragment is a 404", async () => {
    await expect(setup(null).service.applyFragment('f3', 't1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
