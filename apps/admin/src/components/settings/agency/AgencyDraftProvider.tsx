import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { api } from '../../../lib/api';
import { useT } from '../../../i18n';
import { useTenantContext } from '../../../contexts/TenantContext';
import { fieldPaths, fromDraft, issueText, toDraft, validateDraft, type AgencyDraft, type AgencyIssue } from './draft';
import type { CardProps } from './parts';

/** `GET /engine/config` as the agency settings read it; `agencyIssues` comes only for an agency store. */
interface StoreConfigResponse {
  agentProfile?: string;
  flowConfig?: Record<string, unknown> | null;
  agencyIssues?: AgencyIssue[];
}

type SaveError = AxiosError<{ error?: { details?: { agency?: AgencyIssue[] } } }>;

export interface AgencyDraftState {
  /** What every agency card takes. */
  card: CardProps;
  /** The error text by field path: the admin's own checks after the first Save, then the server's. */
  errors: Record<string, string>;
  /** The paths a field on screen shows an error at; anything else is listed in the save bar. */
  known: Set<string>;
  orphans: Array<[path: string, text: string]>;
  errorCount: number;
  dirty: boolean;
  justSaved: boolean;
  failed: boolean;
  saving: boolean;
  /** No agency config stored yet. */
  missing: boolean;
  /** The stored config doesn't parse (written by SQL): the agent is silent. */
  brokenStored: boolean;
  /** Whether the draft changed the saved value at this path (`services`, `style.maxReplyChars`). */
  changedAt: (path: string) => boolean;
  save: () => void;
  cancel: () => void;
  chatOpen: boolean;
  setChatOpen: (open: boolean) => void;
  /** Bumped when the first error should be shown: the page opens its section, then scrolls to it. */
  revealTick: number;
  reveal: () => void;
}

const AgencyDraftContext = createContext<AgencyDraftState | null>(null);

export function useAgencyDraft(): AgencyDraftState {
  const state = useContext(AgencyDraftContext);
  if (!state) throw new Error('useAgencyDraft outside AgencyDraftProvider');
  return state;
}

/** JSON with object keys sorted, so two equal values compare equal whatever order their keys were written in. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function valueAt(obj: Record<string, unknown>, path: string): unknown {
  let current: unknown = obj;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * The agency store's own settings (`flow_config.agency`) as one draft, shared by cards that sit in several sections of
 * the Settings page and saved together by one bar. One object, because the API takes the agency config whole (it is
 * strict, and a new store needs every required part at once); the rest of `flow_config` is left alone by the API's
 * merge.
 *
 * Errors: the same rules as the server run on Save for quick feedback, the server's own come back by field path, and
 * anything without a field is listed in the bar. A broken stored config (written by SQL) is marked on load.
 */
export function AgencyDraftProvider({ children }: { children: ReactNode }) {
  const { t } = useT();
  const qc = useQueryClient();
  const { isSuperadmin } = useTenantContext();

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
  const [revealTick, setRevealTick] = useState(0);
  const reveal = () => setRevealTick((n) => n + 1);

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

  // What the draft would save, against the saved config read the same way: which parts have unsaved changes.
  const savedOut = useMemo(() => fromDraft(toDraft(stored)), [storedJson]); // eslint-disable-line react-hooks/exhaustive-deps
  const draftOut = useMemo(() => (dirty ? fromDraft(draft) : null), [dirty, draft]);
  const changedAt = (path: string) => !!draftOut && stableJson(valueAt(draftOut, path)) !== stableJson(valueAt(savedOut, path));

  const saveMutation = useMutation<StoreConfigResponse, SaveError, Record<string, unknown>>({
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
        reveal();
      } else {
        setFailed(true);
      }
    },
  });

  const save = () => {
    setChecked(true);
    if (validateDraft(draft).length > 0) {
      reveal();
      return;
    }
    saveMutation.mutate(fromDraft(draft));
  };

  const cancel = () => {
    applied.current = storedJson;
    setDraft(toDraft(stored));
    setDirty(false);
    setChecked(false);
    setFailed(false);
    setServerIssues(config?.agencyIssues ?? []);
  };

  const value: AgencyDraftState = {
    card: {
      draft,
      update,
      err: (path) => errors[path],
      errUnder: (path) => errors[path] ?? Object.entries(errors).find(([p]) => p.startsWith(`${path}.`))?.[1],
      superadmin: isSuperadmin,
    },
    errors,
    known,
    orphans,
    errorCount: Object.keys(errors).length,
    dirty,
    justSaved,
    failed,
    saving: saveMutation.isPending,
    missing: stored == null,
    brokenStored: stored != null && (config?.agencyIssues?.length ?? 0) > 0,
    changedAt,
    save,
    cancel,
    chatOpen,
    setChatOpen,
    revealTick,
    reveal,
  };

  return <AgencyDraftContext.Provider value={value}>{children}</AgencyDraftContext.Provider>;
}
