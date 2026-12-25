import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { AdminService } from './admin.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { BillingService } from '../subscriptions/billing.service';
import { StoreConfigService } from '../engine/store-config.service';

const IMPERSONATION_SECONDS = 2 * 3600;

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('superadmin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly billing: BillingService,
    private readonly jwtService: JwtService,
    private readonly storeConfig: StoreConfigService,
  ) {}

  @Get('tenants')
  listTenants() {
    return this.adminService.listTenants();
  }

  @Get('tenants/:id')
  async getTenantDetails(@Param('id') id: string) {
    const tenant = await this.adminService.getTenantDetails(id);
    if (!tenant) throw new NotFoundException(`Tenant ${id} not found`);
    return tenant;
  }

  @Get('tenants/:id/conversations')
  getTenantConversations(
    @Param('id') id: string,
    @Query('status') status?: string,
    @Query('needsHandoff') needsHandoff?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.adminService.getTenantConversations(id, {
      status,
      needsHandoff: needsHandoff !== undefined ? needsHandoff === 'true' : undefined,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get('tenants/:id/orders')
  getTenantOrders(@Param('id') id: string) {
    return this.adminService.getTenantOrders(id);
  }

  @Get('stats')
  getGlobalStats() {
    return this.adminService.getGlobalStats();
  }

  // ─── Agent profile: which agent answers for the store ───────────

  /** The store's profile, mode, agency config state and counts: what the switch's confirmation lists. */
  @Get('tenants/:id/agent-profile')
  async getAgentProfile(@Param('id', ParseUUIDPipe) tenantId: string) {
    const state = await this.storeConfig.agentProfileState(tenantId);
    if (!state) throw new NotFoundException(`Tenant ${tenantId} not found`);
    return state;
  }

  /** Switch the store's agent (`shop` | `agency`). An active store moving to an agent that can't go live is paused. */
  @Patch('tenants/:id/agent-profile')
  async setAgentProfile(
    @Param('id', ParseUUIDPipe) tenantId: string,
    @Body() body: { profile?: string },
    @CurrentUser() admin: JwtPayload,
  ) {
    const change = await this.storeConfig.setAgentProfile(tenantId, String(body?.profile ?? ''), admin.email);
    if (!change.ok && change.reason === 'not_found') throw new NotFoundException(`Tenant ${tenantId} not found`);
    if (!change.ok) {
      throw new BadRequestException({ message: `Unknown agent profile «${body?.profile}»`, details: { reason: change.reason } });
    }
    return { ...change.state, changed: change.changed, paused: change.paused };
  }

  // ─── Subscription management ────────────────────────────────────

  @Patch('tenants/:id/subscription')
  async updateSubscription(
    @Param('id') tenantId: string,
    @Body() body: { planType?: string; status?: string; conversationLimit?: number | null },
  ) {
    const plan = await this.adminService.updateSubscription(tenantId, body);
    this.subscriptionsService.invalidateCache(tenantId);
    return plan;
  }

  /** What Mono charges the store, and its payments. */
  @Get('tenants/:id/billing')
  getBilling(@Param('id', ParseUUIDPipe) tenantId: string) {
    return this.billing.view(tenantId);
  }

  /** Stops the charges, as the owner's «Скасувати підписку» does. */
  @Post('tenants/:id/billing/cancel')
  async cancelBilling(@Param('id', ParseUUIDPipe) tenantId: string) {
    await this.billing.cancel(tenantId);
    return { ok: true };
  }

  // ─── Plan config management ────────────────────────────────────

  @Get('plan-configs')
  getPlanConfigs() {
    return this.subscriptionsService.getAllPlanConfigs();
  }

  @Patch('plan-configs/:planType')
  updatePlanConfig(
    @Param('planType') planType: string,
    @Body() body: { price?: number; conversationLimit?: number | null; igAccountsLimit?: number; productsLimit?: number | null; connectionsLimit?: number; teamMembersLimit?: number; historyDays?: number; displayName?: string; isActive?: boolean },
  ) {
    return this.subscriptionsService.updatePlanConfig(planType, body);
  }

  // ─── Enhanced analytics ────────────────────────────────────────

  @Get('analytics')
  getAdminAnalytics() {
    return this.adminService.getAdminAnalytics();
  }

  // ─── Impersonation: generate token to view tenant's admin panel ──

  // The token acts as the owner but belongs to the superadmin (`imp`): it counts while the superadmin's
  // own sessions do (SessionsService), works even when the owner can't sign in, and lasts 2 hours.
  @Post('tenants/:id/impersonate')
  async impersonate(@Param('id') tenantId: string, @CurrentUser() admin: JwtPayload) {
    const user = await this.adminService.getTenantOwner(tenantId);
    if (!user) throw new NotFoundException('No owner found for this tenant');

    const payload: JwtPayload = { sub: user.id, email: user.email, role: user.role, tenantId, imp: admin.sub, iatMs: Date.now() };
    const token = this.jwtService.sign(payload, { expiresIn: IMPERSONATION_SECONDS });

    return { accessToken: token };
  }
}
