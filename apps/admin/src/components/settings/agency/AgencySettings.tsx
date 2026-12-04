import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { AlertCircle, AlertTriangle, MessageSquare, RotateCcw } from '../../icons';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import { useT } from '../../../i18n';
import { useTenantContext } from '../../../contexts/TenantContext';
import { Button } from '../../ui/Button';
import { IconButton, Sheet } from '../../setup/ui';
import { TestChat, useResetTestChat, useTestChatWaiting } from '../../onboarding/TestChat';
import { fieldPaths, fromDraft, issueText, toDraft, validateDraft, type AgencyDraft, type AgencyIssue } from './draft';
import type { CardProps } from './parts';
import { ServicesCard } from './ServicesCard';
import { ConversationCard } from './ConversationCard';
import { CallsCard, HiringCard, QuietCard } from './OtherCards';

/** `GET /engine/config` as this group reads it; `agencyIssues` comes only for an agency store. */
interface StoreConfigResponse {
  agentProfile?: string;
  flowConfig?: Record<string, unknown> | null;
  agencyIssues?: AgencyIssue[];
}

type SaveError = AxiosError<{ error?: { details?: { agency?: AgencyIssue[] } } }>;

/**
 * The agency store's own settings (`flow_config.agency`): five cards editing one draft, saved together by the bar at
 * the end of the group. One object, because the API takes the agency config whole (it is strict, and a new store
 * needs every required part at once); the rest of `flow_config` is left alone by the API's merge.
 *
 * Errors: the same rules as the server run on Save for quick feedback, the server's own come back by field path,
 * and anything without a field is listed in the bar. A broken stored config (written by SQL) is marked on load.
 */
export function AgencySettings() {
  const { t } = useT();
  const qc = useQueryClient();
  const { isSuperadmin } = useTenantContext();
  const desktop = useMediaQuery('(min-width: 1024px)');
  const groupRef = useRef<HTMLDivElement>(null);

  const { data: config } = useQuery<StoreConfigResponse>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });
  const stored = config?.flowConfig?.agency;
  const storedJson = JSON.stringify(stored ?? null);

  const [draft, setDraft] = useState<AgencyDraft>(() => toDraft(stored));
  const [dirty, setDirty] = useState(false);
  /** Show the admin's own checks: from the first Save until a save goes through. */
  const [checked, setChecked] = useState(false);
  const [serverIssues, setServerIssues] = useState<AgencyIssue[]>(() => config?.agencyIssues ?? []);
  const [failed, setFailed] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);

  // A newer stored config while nothing is being edited (a save in another tab): the draft follows it. The first
  // render already started from it; Save and Cancel set the draft themselves.
  const applied = useRef(storedJson);
  useEffect(() => {
    if (dirty || applied.current === storedJson) return;
    applied.current = storedJson;
    setDraft(toDraft(stored));
    setServerIssues(config?.agencyIssues ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedJson]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  const update: CardProps['update'] = (fn) => {
    setDraft((current) => {
      const next = structuredClone(current);
      fn(next);
      return next;
    });
    setDirty(true);
    setJustSaved(false);
    setFailed(false);
    setServerIssues([]);
  };

  const errors = useMemo(() => {
    const byPath: Record<string, string> = {};
    if (checked) for (const e of validateDraft(draft)) byPath[e.path] ??= t(`agency.err.${e.msg}`, e.params);
    for (const issue of serverIssues) byPath[issue.path] ??= issueText(issue, t);
    return byPath;
  }, [checked, draft, serverIssues, t]);
  const known = useMemo(() => fieldPaths(draft), [draft]);
  const orphans = Object.entries(errors).filter(([path]) => !known.has(path));
  const errorCount = Object.keys(errors).length;

  const cardProps: CardProps = {
    draft,
    update,
    err: (path) => errors[path],
    errUnder: (path) => errors[path] ?? Object.entries(errors).find(([p]) => p.startsWith(`${path}.`))?.[1],
    superadmin: isSuperadmin,
  };

  /** Scroll to the first field with an error, once the cards with errors have opened. */
  const showFirstError = () =>
    window.setTimeout(() => {
      const target = groupRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-agency-error="true"]');
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
        target.focus({ preventScroll: true });
      }
    }, 50);

  const save = useMutation<StoreConfigResponse, SaveError, Record<string, unknown>>({
    mutationFn: (agency) => api.patch<StoreConfigResponse>('/engine/config', { flowConfig: { agency } }).then((r) => r.data),
    onSuccess: (saved) => {
      applied.current = JSON.stringify(saved.flowConfig?.agency ?? null);
      setDraft(toDraft(saved.flowConfig?.agency));
      setDirty(false);
      setChecked(false);
      setServerIssues([]);
      setFailed(false);
      setJustSaved(true);
      qc.setQueryData<StoreConfigResponse>(['store-config'], (old) => ({ ...old, ...saved, agencyIssues: [] }));
      void qc.invalidateQueries({ queryKey: ['store-config'] });
      void qc.invalidateQueries({ queryKey: ['engine-config'] });
    },
    onError: (error) => {
      const issues = error.response?.data?.error?.details?.agency;
      if (Array.isArray(issues) && issues.length > 0) {
        setServerIssues(issues);
        setChecked(true);
        showFirstError();
      } else {
        setFailed(true);
      }
    },
  });

  const onSave = () => {
    setChecked(true);
    if (validateDraft(draft).length > 0) {
      showFirstError();
      return;
    }
    save.mutate(fromDraft(draft));
  };

  const onCancel = () => {
    applied.current = storedJson;
    setDraft(toDraft(stored));
    setDirty(false);
    setChecked(false);
    setFailed(false);
    setServerIssues(config?.agencyIssues ?? []);
  };

  const missing = stored == null;
  const brokenStored = !missing && (config?.agencyIssues?.length ?? 0) > 0;

  return (
    <div ref={groupRef} className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-gray-900">{t('agency.group_title')}</h2>
          <p className="text-xs text-gray-500 mt-0.5">{t('agency.group_desc')}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setChatOpen(true)}>
          <MessageSquare className="h-3.5 w-3.5" />
          {t('agency.try_agent')}
        </Button>
      </div>

      {missing && (
        <Banner tone="amber" title={t('agency.missing_title')}>
          {t('agency.missing_text')}
        </Banner>
      )}
      {brokenStored && (
        <Banner tone="red" title={t('agency.invalid_title')}>
          {t('agency.invalid_text')}
        </Banner>
      )}

      <ServicesCard {...cardProps} />
      <ConversationCard {...cardProps} />
      <HiringCard {...cardProps} />
      <CallsCard {...cardProps} />
      <QuietCard {...cardProps} />

      {(dirty || justSaved || failed) && (
        <div className="sticky bottom-0 z-10 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-lg" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('flex-1 text-sm', errorCount > 0 && dirty ? 'text-red-600' : 'text-gray-700')}>
              {!dirty && justSaved
                ? t('agency.saved')
                : errorCount > 0
                  ? t('agency.has_errors', { n: errorCount })
                  : t('agency.unsaved')}
            </span>
            {dirty && errorCount > 0 && (
              <Button variant="ghost" size="sm" onClick={showFirstError}>
                {t('agency.show_first')}
              </Button>
            )}
            {!dirty && justSaved && (
              <Button variant="secondary" size="sm" onClick={() => setChatOpen(true)}>
                <MessageSquare className="h-3.5 w-3.5" />
                {t('agency.saved_try')}
              </Button>
            )}
            {dirty && (
              <>
                <Button variant="ghost" size="sm" onClick={onCancel} disabled={save.isPending}>
                  {t('agency.cancel')}
                </Button>
                <Button size="sm" onClick={onSave} loading={save.isPending}>
                  {t('agency.save')}
                </Button>
              </>
            )}
          </div>
          {orphans.length > 0 && (
            <div className="mt-2 text-xs text-red-600">
              <p className="font-medium">{t('agency.other_errors')}</p>
              <ul className="mt-0.5 space-y-0.5">
                {orphans.map(([path, text]) => (
                  <li key={path}>
                    {path || 'flow_config.agency'}: {text}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {failed && <p className="mt-2 text-xs text-red-600">{t('agency.save_failed')}</p>}
        </div>
      )}

      <Sheet
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        title={t('agency.test_chat_title')}
        side={desktop ? 'right' : 'bottom'}
        tall
        header={<ChatHeader />}
      >
        <TestChat agency hideHeader className="flex-1 border-t border-dm-line" />
      </Sheet>
    </div>
  );
}

function Banner({ tone, title, children }: { tone: 'amber' | 'red'; title: string; children: ReactNode }) {
  const Icon = tone === 'red' ? AlertCircle : AlertTriangle;
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-xl border px-4 py-3',
        tone === 'red' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800',
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 flex-none" />
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm mt-0.5">{children}</p>
      </div>
    </div>
  );
}

/** The test chat sheet's header: what it is, and «Почати заново». */
function ChatHeader() {
  const { t } = useT();
  const reset = useResetTestChat();
  const waiting = useTestChatWaiting();
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <h2 className="text-[15px] font-semibold leading-tight text-dm-ink">{t('agency.test_chat_title')}</h2>
        <span className="truncate text-xs leading-snug text-dm-muted">{t('agency.test_chat_sub')}</span>
      </div>
      <IconButton label={t('setup_bot.reset')} onClick={() => reset.mutate()} disabled={reset.isPending || waiting}>
        <RotateCcw className="h-5 w-5" />
      </IconButton>
    </div>
  );
}
