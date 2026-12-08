import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ExtractedConversationFragment } from './entities/extracted-conversation-fragment.entity';
import { ManagerExample } from '../settings/entities/manager-example.entity';
import { scrubText, type KnownPersonalData } from '../privacy/scrub-text';

@Injectable()
export class ScreenshotApprovalService {
  private readonly logger = new Logger(ScreenshotApprovalService.name);

  constructor(
    @InjectRepository(ExtractedConversationFragment)
    private readonly fragmentRepo: Repository<ExtractedConversationFragment>,
    @InjectRepository(ManagerExample)
    private readonly exampleRepo: Repository<ManagerExample>,
  ) {}

  /**
   * Takes an approved fragment and creates ManagerExample records
   * from consecutive customer/manager turn pairs in the transcript. Both lines
   * are cleaned of personal data on the way (`scrubText`: the contact's own
   * names when the pair names its conversation, then the patterns), so an
   * example kept for good never holds what the scrub would have removed.
   */
  async applyFragment(
    fragmentId: string,
    tenantId: string,
  ): Promise<{ created: number }> {
    const fragment = await this.fragmentRepo.findOne({
      where: { id: fragmentId, tenantId },
    });

    if (!fragment) {
      throw new NotFoundException('Fragment not found');
    }

    const transcript = fragment.transcriptJson as Array<{
      speaker: string;
      text: string;
    }>;

    const known = await this.knownAbout(fragment);
    const examples: ManagerExample[] = [];

    for (let i = 0; i < transcript.length - 1; i++) {
      const current = transcript[i];
      const next = transcript[i + 1];

      if (current.speaker === 'customer' && next.speaker === 'manager') {
        examples.push(
          this.exampleRepo.create({
            tenantId,
            scenario: fragment.scenarioSuggestion,
            customerMessage: scrubText(current.text, known),
            managerReply: scrubText(next.text, known),
            tags: ['screenshot-import'],
            isActive: true,
          }),
        );
      }
    }

    if (examples.length > 0) {
      await this.exampleRepo.save(examples);
    }

    await this.fragmentRepo.update(fragmentId, { reviewStatus: 'applied' });

    this.logger.log(
      `Applied fragment ${fragmentId}: created ${examples.length} manager examples`,
    );

    return { created: examples.length };
  }

  /** The contact's username and name, for a pair that names its conversation; else only the patterns apply. */
  private async knownAbout(fragment: ExtractedConversationFragment): Promise<KnownPersonalData> {
    if (!fragment.conversationId) return { names: [], phones: [] };
    const [row]: Array<{ username: string | null; full_name: string | null; phone: string | null }> = await this.fragmentRepo.manager.query(
      `SELECT cu.username, cu.full_name, cu.phone FROM conversations c JOIN customers cu ON cu.id = c.customer_id
        WHERE c.id = $1 AND c.tenant_id = $2`,
      [fragment.conversationId, fragment.tenantId],
    );
    return {
      names: [row?.username, row?.full_name].filter((n): n is string => !!n),
      phones: row?.phone ? [row.phone] : [],
    };
  }
}
