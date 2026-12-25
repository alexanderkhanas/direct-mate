import { useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { ArrowLeft, MessageSquare, ShoppingCart, Store, ExternalLink, Crown, Bot } from '../../components/icons';
import { api } from '../../lib/api';
import { Card } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { LoadingState } from '../../components/ui/Spinner';

const PLAN_TYPES = ['trial', 'starter', 'professional', 'business'];
const PLAN_STATUSES = ['active', 'past_due', 'cancelled', 'expired'];

export default function TenantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();

  const { data: tenant, isLoading: loadingTenant } = useQuery<any>({
    queryKey: ['admin-tenant', id],
    queryFn: () => api.get(`/admin/tenants/${id}`).then(r => r.data),
  });

  const { data: planData } = useQuery<any>({
    queryKey: ['admin-tenant-plan', id],
    queryFn: () => api.get(`/subscriptions/plan`).then(r => r.data).catch(() => null),
    enabled: false, // We'll get plan from tenant list endpoint instead
  });

  const { data: conversations } = useQuery<any>({
    queryKey: ['admin-tenant-conversations', id],
    queryFn: () => api.get(`/admin/tenants/${id}/conversations`).then(r => r.data),
  });

  const { data: orders } = useQuery<any>({
    queryKey: ['admin-tenant-orders', id],
    queryFn: () => api.get(`/admin/tenants/${id}/orders`).then(r => r.data),
  });

  if (loadingTenant) return <LoadingState />;
  if (!tenant) return <p className="text-gray-500">Tenant not found</p>;

  const convItems = conversations?.items ?? [];
  const orderItems = Array.isArray(orders) ? orders : orders?.items ?? [];

  return (
    <div className="space-y-6">
      <Link to="/admin/stores" className="text-sm text-gray-500 hover:text-gray-700 flex items-center gap-1">
        <ArrowLeft className="h-4 w-4" /> Stores
      </Link>

      <div className="flex items-center gap-4">
        <div className="h-12 w-12 rounded-xl bg-indigo-50 flex items-center justify-center">
          <Store className="h-6 w-6 text-indigo-500" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{tenant.name}</h1>
          <p className="text-sm text-gray-500">{tenant.slug} · {tenant.businessType}</p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Card>
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Conversations</p>
          <p className="text-2xl font-semibold text-gray-900 mt-1">{convItems.length}</p>
        </Card>
        <Card>
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Orders</p>
          <p className="text-2xl font-semibold text-gray-900 mt-1">{orderItems.length}</p>
        </Card>
        <Card>
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Connections</p>
          <div className="flex gap-2 mt-2">
            {tenant.connections?.map((c: any) => (
              <Badge key={c.id} variant={c.status === 'connected' ? 'connected' : 'disconnected'}>
                {c.type}
              </Badge>
            ))}
            {(!tenant.connections || tenant.connections.length === 0) && (
              <span className="text-sm text-gray-400">None</span>
            )}
          </div>
        </Card>
      </div>

      {/* Actions */}
      <div className="flex gap-3">
        <ImpersonateButton tenantId={id!} />
      </div>

      {/* Which agent answers the store */}
      <AgentProfileCard tenantId={id!} />

      {/* Subscription management */}
      <SubscriptionManager tenantId={id!} />

      {/* Recent conversations */}
      <div>
        <h2 className="text-lg font-semibold text-gray-900 mb-3">Recent Conversations</h2>
        <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100 overflow-hidden">
          {convItems.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-gray-400">No conversations</div>
          ) : convItems.slice(0, 10).map((conv: any) => (
            <div key={conv.id} className="flex items-center justify-between px-5 py-3">
              <div className="flex items-center gap-3">
                <MessageSquare className="h-4 w-4 text-gray-400" />
                <div>
                  <p className="text-sm text-gray-900">
                    {conv.customer?.username ? `@${conv.customer.username}` : conv.customer?.fullName ?? 'Unknown'}
                  </p>
                  <p className="text-xs text-gray-400">{conv.channel}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {conv.needsHandoff && <Badge variant="handoff">Handoff</Badge>}
                <Badge variant={conv.status === 'active' ? 'connected' : 'pending'}>{conv.status}</Badge>
                <span className="text-xs text-gray-400">
                  {conv.lastMessageAt ? new Date(conv.lastMessageAt).toLocaleString() : '—'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Recent orders */}
      <div>
        <h2 className="text-lg font-semibold text-gray-900 mb-3">Recent Orders</h2>
        <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100 overflow-hidden">
          {orderItems.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-gray-400">No orders</div>
          ) : orderItems.slice(0, 10).map((order: any) => (
            <div key={order.id} className="flex items-center justify-between px-5 py-3">
              <div className="flex items-center gap-3">
                <ShoppingCart className="h-4 w-4 text-gray-400" />
                <div>
                  <p className="text-sm text-gray-900">{order.customer?.fullName ?? 'Unknown'}</p>
                  <p className="text-xs text-gray-400">
                    {order.items?.map((i: any) => i.productTitle).join(', ') || 'No items'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-gray-900">
                  {order.totalAmount ? `${Number(order.totalAmount).toFixed(2)} ${order.currency}` : '—'}
                </span>
                <Badge variant={order.status === 'confirmed' ? 'connected' : 'pending'}>{order.status}</Badge>
                <span className="text-xs text-gray-400">
                  {new Date(order.createdAt).toLocaleDateString()}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Impersonate button ────────────────────────────────────────

function ImpersonateButton({ tenantId }: { tenantId: string }) {
  const impersonate = useMutation({
    mutationFn: () => api.post(`/admin/tenants/${tenantId}/impersonate`).then(r => r.data),
    onSuccess: (data: { accessToken: string }) => {
      // After `#`: the token never reaches the server or its logs. It lasts 2 hours.
      const url = `${window.location.origin}/login#impersonate=${data.accessToken}`;
      window.open(url, '_blank');
    },
  });

  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => impersonate.mutate()}
      loading={impersonate.isPending}
    >
      <ExternalLink className="h-3.5 w-3.5" />
      Open as tenant
    </Button>
  );
}

// ─── Agent profile ─────────────────────────────────────────────

type Profile = 'shop' | 'agency';

/** Mirrors `AgentProfileState` in apps/api/src/modules/engine/store-config.service.ts. */
interface AgentProfileState {
  agentProfile: string;
  operatingMode: 'learning' | 'active' | 'hybrid' | 'paused';
  /** `drafts`: the settings parse, but every service lacks its prices or summary, so the agent stays silent. */
  agencyConfig: 'valid' | 'invalid' | 'drafts' | 'missing';
  counts: { conversations: number; leads: number; products: number };
  /** Only in the switch's answer. */
  changed?: boolean;
  paused?: boolean;
}

const PROFILE_LABEL: Record<Profile, string> = {
  shop: 'Shop: catalog, sizes, orders',
  agency: 'Agency: services and leads',
};

/** What switching to `to` changes for this store: the confirmation's list. */
function switchConsequences(to: Profile, s: AgentProfileState): string[] {
  const conversations = s.counts.conversations;
  const lines: string[] = [];
  if (to === 'agency') {
    lines.push("The agency agent answers from the services in the store's Settings and collects leads; it doesn't use the catalog, carts or orders.");
    if (s.operatingMode === 'active') {
      lines.push(
        s.agencyConfig === 'valid'
          ? 'The store is active: it stays active only if it is ready for the agency agent (Instagram connected, a Telegram chat for the lead cards); otherwise it is paused.'
          : 'The store is active and has no valid agency settings: the store will be paused.',
      );
    } else if (s.operatingMode === 'learning') lines.push('Learning mode carries on: the agency agent drafts, nothing is sent.');
    else if (s.operatingMode === 'hybrid') lines.push('The store is in hybrid mode and stays in it only if it is ready for the agency agent; otherwise it is paused.');
    else lines.push('The store stays paused.');
    if (s.agencyConfig === 'missing') lines.push('There are no agency settings yet: the agent stays silent, even in the test chat, until they are filled in and saved in Settings.');
    if (s.agencyConfig === 'invalid') lines.push('The saved agency settings have errors: the agent stays silent until they are fixed in Settings.');
    if (s.agencyConfig === 'drafts') lines.push('Every saved service is a draft (no prices or summary): the agent stays silent until one is complete in Settings.');
    lines.push("The owner's menu loses Catalog, Content, Size charts and Orders, and gains Leads.");
  } else {
    lines.push(
      s.counts.products > 0
        ? `The shop agent answers from the catalog (${s.counts.products} active products).`
        : 'The shop agent answers from the catalog, and this store has no active products: it has nothing to sell.',
    );
    lines.push(`The agency settings and ${s.counts.leads} lead briefs stay saved but unused; the Leads page is hidden.`);
    if (s.operatingMode === 'learning') lines.push('Learning mode carries on: the shop agent drafts, nothing is sent.');
    if (s.operatingMode === 'hybrid') lines.push("The store is in hybrid mode, which the shop agent can't run: the store will be paused, and the replies waiting for approval are dropped.");
    lines.push("The owner's menu gets Catalog, Content, Size charts and Orders back, and loses Leads.");
  }
  if (conversations > 0) {
    lines.push(`${conversations} conversations: from their next message on, the ${to === 'agency' ? 'agency' : 'shop'} agent answers in them.`);
  }
  return lines;
}

/**
 * Which agent answers the store (`store_configs.agent_profile`), switched only here. Picking the other one shows
 * what changes first; the switch pauses an active store that isn't ready for its new agent.
 */
function AgentProfileCard({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const [pending, setPending] = useState<Profile | null>(null);
  const { data: state, isError } = useQuery<AgentProfileState>({
    queryKey: ['admin-tenant-profile', tenantId],
    queryFn: () => api.get(`/admin/tenants/${tenantId}/agent-profile`).then((r) => r.data),
  });

  const change = useMutation<AgentProfileState, AxiosError<{ error?: { message?: string } }>, Profile>({
    mutationFn: (profile) => api.patch(`/admin/tenants/${tenantId}/agent-profile`, { profile }).then((r) => r.data),
    onSuccess: (next) => {
      qc.setQueryData(['admin-tenant-profile', tenantId], next);
      setPending(null);
      // The store's own pages read the profile from its config: refresh them in case this store is the one in view.
      void qc.invalidateQueries({ queryKey: ['store-config'] });
      void qc.invalidateQueries({ queryKey: ['engine-config'] });
      void qc.invalidateQueries({ queryKey: ['onboarding-status'] });
    },
  });

  if (isError) return <Card><p className="text-sm text-red-600">Couldn't load the store's agent profile.</p></Card>;
  if (!state) return null;
  const current = state.agentProfile;

  return (
    <Card>
      <div className="flex items-center gap-2 mb-1">
        <Bot className="h-4 w-4 text-indigo-500" />
        <h2 className="text-sm font-semibold text-gray-900">Agent</h2>
        <span className="ml-auto rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
          {current} · {state.operatingMode}
          {current === 'agency' && ` · settings ${state.agencyConfig}`}
        </span>
      </div>
      <p className="text-xs text-gray-500 mb-3">Which agent answers this store's Direct. Only a superadmin can switch it.</p>
      <select
        aria-label="Agent profile"
        value={pending ?? current}
        disabled={change.isPending}
        onChange={(e) => {
          const next = e.target.value as Profile;
          change.reset();
          setPending(next === current ? null : next);
        }}
        className="w-full max-w-sm px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-900"
      >
        {(Object.keys(PROFILE_LABEL) as Profile[]).map((p) => (
          <option key={p} value={p}>
            {PROFILE_LABEL[p]}
          </option>
        ))}
        {!(current in PROFILE_LABEL) && <option value={current}>{current}</option>}
      </select>

      {pending && (
        <div className="mt-3 space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-medium text-amber-900">Switch to the {pending} agent?</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">
            {switchConsequences(pending, state).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => change.mutate(pending)} loading={change.isPending}>
              Switch to {pending}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(null)} disabled={change.isPending}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {change.isError && (
        <p className="mt-2 text-xs text-red-600">Couldn't switch: {change.error.response?.data?.error?.message ?? change.error.message}</p>
      )}
      {change.isSuccess && change.data.changed && (
        <p className="mt-2 text-xs text-emerald-600">
          Switched to {change.data.agentProfile}.{change.data.paused ? ' The store was active and is now paused.' : ''}
        </p>
      )}
    </Card>
  );
}

// ─── Subscription manager ──────────────────────────────────────

function SubscriptionManager({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();

  const { data: tenant } = useQuery<any>({
    queryKey: ['admin-tenant', tenantId],
    queryFn: () => api.get(`/admin/tenants/${tenantId}`).then(r => r.data),
  });

  // Get subscription from tenant list (includes subscription data)
  const { data: tenants } = useQuery<any[]>({
    queryKey: ['admin-tenants'],
    queryFn: () => api.get('/admin/tenants').then(r => r.data),
  });

  const sub = tenants?.find((t: any) => t.id === tenantId)?.subscription;

  const [planType, setPlanType] = useState('');
  const [status, setStatus] = useState('');
  const [convLimit, setConvLimit] = useState('');

  // Sync form with loaded data
  const initialized = planType || status;
  if (!initialized && sub) {
    setPlanType(sub.planType);
    setStatus(sub.status);
    setConvLimit(sub.conversationLimit?.toString() ?? '');
  }

  const save = useMutation({
    mutationFn: () => api.patch(`/admin/tenants/${tenantId}/subscription`, {
      planType: planType || undefined,
      status: status || undefined,
      conversationLimit: convLimit === '' ? null : parseInt(convLimit, 10),
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-tenants'] });
      qc.invalidateQueries({ queryKey: ['admin-tenant', tenantId] });
    },
  });

  return (
    <Card>
      <div className="flex items-center gap-2 mb-4">
        <Crown className="h-4 w-4 text-amber-500" />
        <h2 className="text-sm font-semibold text-gray-900">Subscription</h2>
        {sub && (
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ml-auto ${
            sub.status === 'active'
              ? sub.planType === 'trial' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
              : sub.status === 'past_due' ? 'bg-red-50 text-red-700'
              : 'bg-gray-100 text-gray-500'
          }`}>
            {sub.planType} · {sub.status}
          </span>
        )}
      </div>

      {sub?.trialEndsAt && (
        <p className="text-xs text-gray-500 mb-3">
          Trial ends: {new Date(sub.trialEndsAt).toLocaleDateString()}
          {sub.currentPeriodEnd && ` · Period ends: ${new Date(sub.currentPeriodEnd).toLocaleDateString()}`}
        </p>
      )}

      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Plan</label>
          <select
            value={planType}
            onChange={e => setPlanType(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-900"
          >
            {PLAN_TYPES.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Status</label>
          <select
            value={status}
            onChange={e => setStatus(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-900"
          >
            {PLAN_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Conv. limit</label>
          <input
            type="number"
            value={convLimit}
            onChange={e => setConvLimit(e.target.value)}
            placeholder="unlimited"
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
      </div>

      <div className="flex items-center gap-3 mt-3">
        <Button onClick={() => save.mutate()} loading={save.isPending} size="sm">
          Save
        </Button>
        {save.isSuccess && <span className="text-xs text-emerald-600">Saved</span>}
      </div>
      <MonoBilling tenantId={tenantId} />
    </Card>
  );
}

interface BillingInfo {
  subscription: { planType: string; amount: number; status: string; paidUntil: string | null } | null;
  payments: Array<{ amount: number; status: string; chargedAt: string; planType: string }>;
}

/** What Mono charges the store, and its payments. The form above doesn't touch Mono: only this button stops the charges. */
function MonoBilling({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const { data } = useQuery<BillingInfo>({
    queryKey: ['admin-tenant-billing', tenantId],
    queryFn: () => api.get(`/admin/tenants/${tenantId}/billing`).then((r) => r.data),
  });
  const cancel = useMutation({
    mutationFn: () => api.post(`/admin/tenants/${tenantId}/billing/cancel`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-tenant-billing', tenantId] });
      void qc.invalidateQueries({ queryKey: ['admin-tenants'] });
    },
  });
  if (!data) return null;
  const sub = data.subscription;
  const uah = (kopiyky: number) => `${(kopiyky / 100).toLocaleString('en-US')} UAH`;
  return (
    <div className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-600">
      <div className="flex items-center gap-3">
        <span className="flex-1">
          {sub
            ? `Mono: ${sub.planType}, ${uah(sub.amount)} a month · ${sub.status}${sub.paidUntil ? ` · paid until ${new Date(sub.paidUntil).toLocaleDateString()}` : ''}`
            : 'Mono: no subscription is being charged'}
        </span>
        {sub && (
          <button
            type="button"
            disabled={cancel.isPending}
            onClick={() => {
              if (window.confirm('Stop charging this store? Its AI agent works to the end of the paid month.')) cancel.mutate();
            }}
            className="text-red-600 hover:underline disabled:opacity-50"
          >
            Cancel at Mono
          </button>
        )}
      </div>
      {cancel.isError && <p className="mt-1 text-red-600">Mono didn't cancel it. Try again, or cancel it in Mono's cabinet.</p>}
      {data.payments.length > 0 && (
        <ul className="mt-2 space-y-0.5 tabular-nums">
          {data.payments.map((p) => (
            <li key={`${p.planType}-${p.chargedAt}`}>
              {new Date(p.chargedAt).toLocaleString()} · {p.planType} · {uah(p.amount)} · {p.status}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
