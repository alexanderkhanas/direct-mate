import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@direct-mate/shared';
import { Request } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { BillingService } from './billing.service';
import { MonoPaymentService } from './mono-payment.service';
import { SubscriptionsService } from './subscriptions.service';

/** Paying and cancelling belong to the owner: not a manager, and not a superadmin viewing as the owner. */
function ownerOnly(user: JwtPayload): string {
  if (user.imp) throw new ForbiddenException({ message: 'Not while viewing as the owner', details: { code: 'impersonating' } });
  if (user.role !== UserRole.Owner) throw new ForbiddenException({ message: 'Only the owner can do this', details: { code: 'not_owner' } });
  return user.tenantId;
}

@ApiTags('subscriptions')
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(
    private readonly subscriptionsService: SubscriptionsService,
    private readonly billing: BillingService,
    private readonly mono: MonoPaymentService,
  ) {}

  @Get('plan')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  getPlan(@CurrentUser() user: JwtPayload) {
    return this.subscriptionsService.getPlanForTenant(user.tenantId);
  }

  @Get('plans')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  getAvailablePlans() {
    return this.subscriptionsService.getPlanConfigs();
  }

  /** The plans on sale, for the website: no sign-in. */
  @Get('public-plans')
  @Header('Cache-Control', 'public, max-age=60')
  getPublicPlans() {
    return this.subscriptionsService.getPublicPlans();
  }

  /** What is being charged, and the payments so far. */
  @Get('billing')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  getBilling(@CurrentUser() user: JwtPayload) {
    return this.billing.view(user.tenantId);
  }

  /** A payment page for a plan. */
  @Post('upgrade')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  upgrade(@CurrentUser() user: JwtPayload, @Body() body: { planType?: string }) {
    return this.billing.checkout(ownerOnly(user), String(body?.planType ?? ''));
  }

  /** Back from the payment page: asks Mono now, then answers with the plan. */
  @Post('refresh')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async refresh(@CurrentUser() user: JwtPayload) {
    await this.billing.refresh(user.tenantId);
    return this.subscriptionsService.getPlanForTenant(user.tenantId);
  }

  @Post('cancel')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async cancel(@CurrentUser() user: JwtPayload) {
    await this.billing.cancel(ownerOnly(user));
    return { ok: true };
  }

  /**
   * Mono's webhooks (public, signed): `charge` and `status`. Both only make us read the subscription from Mono. An
   * error answers 500, and Mono sends it again, up to three times; the hourly check covers the rest.
   */
  @Post('webhook/:kind')
  @HttpCode(200)
  async webhook(@Param('kind') _kind: string, @Query('ref') ref: string | undefined, @Req() req: Request & { rawBody?: Buffer }) {
    const signature = req.headers['x-sign'];
    if (typeof signature !== 'string' || !req.rawBody) throw new BadRequestException('Missing signature or body');
    if (!(await this.mono.verifySignature(req.rawBody, signature))) throw new BadRequestException('Invalid signature');
    const id = (req.body as { subscriptionId?: unknown } | undefined)?.subscriptionId;
    await this.billing.onWebhook(typeof ref === 'string' ? ref : undefined, typeof id === 'string' ? id : undefined);
    return { ok: true };
  }
}
