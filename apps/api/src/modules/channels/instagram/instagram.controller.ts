import {
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';

import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { InstagramService } from './instagram.service';
import { webhookSummary } from './webhook-summary';

@ApiTags('channels')
@Controller('channels/instagram')
export class InstagramController {
  private readonly logger = new Logger(InstagramController.name);

  constructor(private readonly instagramService: InstagramService) {}

  @Get('webhook')
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    return this.instagramService.verifyWebhook(mode, token, challenge);
  }

  @Post('webhook')
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string,
    @Body() body: Record<string, unknown>,
  ) {
    // Every webhook must be signed by Meta. An unsigned request used to be
    // processed as a real message: anyone could start paid agent runs or pause
    // the bot with a fake manager echo.
    if (!req.rawBody || !signature || !this.instagramService.verifySignature(req.rawBody, signature)) {
      this.logger.warn(`Webhook rejected: ${signature ? 'invalid' : 'missing'} signature`);
      throw new UnauthorizedException('Invalid webhook signature');
    }

    this.logger.log(`Webhook ${webhookSummary(body)}`);

    // Fire-and-forget: acknowledge immediately, process async
    this.instagramService.handleWebhook(body as any).catch((err) => {
      // The message and stack only: a database error object also carries the query's parameters, a DM's text among them.
      this.logger.error(`Webhook not handled: ${(err as Error).message}`, (err as Error).stack);
    });
    return { received: true };
  }
}
