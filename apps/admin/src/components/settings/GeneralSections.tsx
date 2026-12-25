import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trash2 } from '../icons';
import { api } from '../../lib/api';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { useT } from '../../i18n';
import { apiErrorCode } from '../auth/TwoFactor';
import { useDirectPermissions, type DirectPermission } from '../onboarding/directPermissions';
import { SITE_URL } from '../../lib/site';

/*
 * Settings cards every store has, whatever its agent: the operating mode, the Instagram permissions
 * and deleting the account (the subscription: `SubscriptionSection.tsx`). The shop's Settings page lists them in one column; an agency's places them in sections.
 */

type OperatingMode = 'learning' | 'active' | 'hybrid' | 'paused';

interface StoreConfigData {
  operatingMode: OperatingMode;
  learningStartedAt: string | null;
  /** Set by «/stop» in the store's Telegram chat: when, and the mode it interrupted. */
  stoppedAt?: string | null;
  stoppedFromMode?: Exclude<OperatingMode, 'paused'> | null;
}

/**
 * `agency`: the API checks the agency's own requirements (`agency_config`, `telegram`) and the refusal names them.
 * An agency store also gets «Гібридний» (stage 6): the AI agent drafts, and each reply goes out only after the team's
 * «Надіслати» in Telegram. The API refuses it for a shop.
 */
export function OperatingModeSection({ agency = false }: { agency?: boolean }) {
  const { t } = useT();
  const qc = useQueryClient();
  const { data: config } = useQuery<StoreConfigData>({
    queryKey: ['engine-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });

  const save = useMutation({
    mutationFn: (mode: OperatingMode) => api.patch('/engine/config', { operatingMode: mode }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['engine-config'] }),
  });

  const currentMode: OperatingMode = config?.operatingMode ?? 'active';
  // The API refuses to turn the bot on until the store has what it needs to answer.
  const notReady: string[] = save.isError ? ((save.error as any)?.response?.data?.error?.details?.missing ?? []) : [];

  // In the order a store usually moves through them: watch, approve each reply, answer on its own.
  const modes: { value: OperatingMode; label: string; desc: string }[] = [
    { value: 'learning', label: t('operating_mode.learning'), desc: t('operating_mode.learning_desc') },
    ...(agency || currentMode === 'hybrid'
      ? [{ value: 'hybrid' as const, label: t('operating_mode.hybrid'), desc: t('operating_mode.hybrid_desc') }]
      : []),
    { value: 'active', label: t('operating_mode.active'), desc: t('operating_mode.active_desc') },
    { value: 'paused', label: t('operating_mode.paused'), desc: t('operating_mode.paused_desc') },
  ];

  return (
    <Card>
      <h2 className="text-sm font-semibold text-gray-900 mb-1">{t('operating_mode.title')}</h2>
      <p className="text-xs text-gray-500 mb-4">{t('operating_mode.subtitle')}</p>
      <div className="space-y-2">
        {modes.map((m) => {
          return (
            <button
              key={m.value}
              onClick={() => {
                if (m.value === 'active' && currentMode === 'learning') {
                  if (!window.confirm(t('operating_mode.go_live_confirm'))) return;
                }
                save.mutate(m.value);
              }}
              className={`w-full text-left p-3 rounded-lg border transition-colors ${
                currentMode === m.value
                  ? 'border-amber-400 bg-amber-50'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-gray-900">{m.label}</span>
                {currentMode === m.value && (
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                )}
              </div>
              <p className="text-xs text-gray-500 mt-0.5">{m.desc}</p>
            </button>
          );
        })}
      </div>
      {currentMode === 'learning' && config?.learningStartedAt && (
        <p className="text-xs text-gray-400 mt-3">
          {t('operating_mode.learning_since', {
            date: new Date(config.learningStartedAt).toLocaleDateString(),
          })}
        </p>
      )}
      {currentMode === 'paused' && config?.stoppedAt && config.stoppedFromMode && (
        <p className="text-xs text-amber-700 mt-3">
          {t('operating_mode.stopped_from_telegram', {
            date: new Date(config.stoppedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }),
            mode: t(`operating_mode.${config.stoppedFromMode}`),
          })}
        </p>
      )}
      {save.isSuccess && (
        <p className="text-xs text-emerald-600 mt-2">{t('operating_mode.saved')}</p>
      )}
      {notReady.length > 0 && (
        <p className="text-xs text-red-600 mt-2">
          {t('operating_mode.not_ready')}{' '}
          {notReady.map((m) => t(`operating_mode.requirement_${m}`)).join(', ')}.
        </p>
      )}
    </Card>
  );
}

/**
 * «Дозволи для Instagram»: the owner's two permissions for the Direct, each on
 * its own. Withdrawing one the current mode uses pauses the AI agent.
 */
export function DirectPermissionsSection() {
  const { t } = useT();
  const { permissions, set } = useDirectPermissions();
  if (!permissions) return null;
  const order: DirectPermission[] = ['reply_to_customers', 'read_messages'];

  return (
    <Card>
      <h2 className="text-sm font-semibold text-gray-900 mb-1">{t('setup_launch.perm_title')}</h2>
      <p className="text-xs text-gray-500 mb-4">{t('setup_launch.perm_lead')}</p>
      <div className="space-y-3">
        {order.map((p) => {
          const state = permissions[p];
          return (
            <label key={p} className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-gray-300"
                checked={state.allowed}
                disabled={set.isPending}
                onChange={(e) => {
                  const allowed = e.target.checked;
                  if (!allowed && !window.confirm(t(`setup_launch.perm_withdraw_${p}`))) return;
                  set.mutate({ permission: p, allowed });
                }}
              />
              <span>
                <span className="block text-sm font-medium text-gray-900">{t(`setup_launch.perm_${p}`)}</span>
                <span className="block text-xs text-gray-500 mt-0.5">{t(`setup_launch.perm_${p}_desc`)}</span>
                {state.since && (
                  <span className="block text-xs text-gray-400 mt-0.5">
                    {t('settings_ext.permission_since', { date: new Date(state.since).toLocaleDateString() })}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      {set.data?.operatingMode === 'paused' && <p className="text-xs text-amber-700 mt-3">{t('setup_launch.perm_paused')}</p>}
      {set.isError && <p className="text-xs text-red-600 mt-3">{t('setup_launch.perm_failed')}</p>}
    </Card>
  );
}

export function DeleteAccountSection() {
  const { t } = useT();
  const [confirmText, setConfirmText] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);

  const deleteAccount = useMutation({
    mutationFn: () => api.delete('/auth/account'),
    onSuccess: () => {
      localStorage.removeItem('accessToken');
      window.location.href = SITE_URL;
    },
  });

  return (
    <Card>
      <h2 className="text-sm font-semibold text-red-600 mb-1">{t('settings_ext.delete_account_title')}</h2>
      <p className="text-xs text-gray-500 mb-4">{t('settings_ext.delete_account_desc')}</p>

      {!showConfirm ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setShowConfirm(true)}
          className="text-red-600 border-red-200 hover:bg-red-50 hover:border-red-300"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {t('settings_ext.delete_account_button')}
        </Button>
      ) : (
        <div className="p-4 bg-red-50 rounded-lg border border-red-200 space-y-3">
          <p className="text-sm text-red-700">{t('settings_ext.delete_account_warning')}</p>
          <Input
            label={t('settings_ext.delete_account_confirm_label')}
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="DELETE"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => deleteAccount.mutate()}
              loading={deleteAccount.isPending}
              disabled={confirmText !== 'DELETE'}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {t('settings_ext.delete_account_confirm')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setShowConfirm(false); setConfirmText(''); }}>
              {t('common.cancel')}
            </Button>
          </div>
          {deleteAccount.isError && (
            <p className="text-xs text-red-600">{t(apiErrorCode(deleteAccount.error) === 'subscription_not_cancelled' ? 'billing.delete_blocked' : 'settings_ext.delete_account_error')}</p>
          )}
        </div>
      )}
    </Card>
  );
}
