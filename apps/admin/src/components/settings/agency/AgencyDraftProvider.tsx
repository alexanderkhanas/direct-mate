import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { api } from '../../../lib/api';
import { useT } from '../../../i18n';
import { useTenantContext } from '../../../contexts/TenantContext';
import { useHistoryImport, useSettleDraft, type AgencySettingsDraft, type DraftPart } from '../../onboarding/historyImport';
import { fieldPaths, fromDraft, issueText, toDraft, validateDraft, type AgencyDraft, type AgencyIssue } from './draft';
import { FORM_PARTS, mergeSuggestions, removeSuggestion, suggestionAlive, type FormPart, type Suggestion } from './directDraft';
import type { CardProps } from './parts';
import type { SectionId } from './sections';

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
  /** The owner changed something. Suggestions from the Direct alone don't count: see `direct.inForm`. */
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
  /** The page shows this section: the draft from the Direct fills it the first time (see `direct`). */
  openSection: (id: SectionId) => void;
  direct: DirectState;
}

/**
 * The draft from the read of the Direct (`AgencySettingsDraft`) in Settings. A form section the owner opens gets what
 * the draft has for it and the settings lack, unsaved and marked (`mergeSuggestions`); the Save keeps it and settles
 * those sections for this draft. The notes and the tone fill their own cards (`useDirectPart`).
 */
export interface DirectState {
  draft: AgencySettingsDraft | null;
  /** Suggestions in the form, not saved yet, by section; and what an unopened section would get. */
  waiting: Partial<Record<FormPart, number>>;
  /** Of `waiting`, those already in the form (opened sections): what the Save bar counts. */
  inForm: Partial<Record<FormPart, number>>;
  opened: (id: SectionId) => boolean;
  /** Takes a section's suggestions out of the form and settles it: nothing from this draft is suggested there again. */
  dismiss: (part: FormPart) => void;
  /** Settles parts saved by their own cards (the notes, the tone). */
  settle: (parts: DraftPart[]) => void;
}

const AgencyDraftContext = createContext<AgencyDraftState | null>(null);

export function useAgencyDraft(): AgencyDraftState {
  const state = useContext(AgencyDraftContext);
  if (!state) throw new Error('useAgencyDraft outside AgencyDraftProvider');
  return state;
}

/** The same, or null outside an agency store's Settings (a card a shop's Settings shares). */
export function useOptionalAgencyDraft(): AgencyDraftState | null {
  return useContext(AgencyDraftContext);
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

/** `form` with the draft's suggestions for `parts` in it, and what went in. */
function withSuggestions(direct: AgencySettingsDraft | null, form: AgencyDraft, parts: Iterable<FormPart>) {
  const next = structuredClone(form);
  const added = new Map<string, Suggestion>();
  if (direct) for (const part of parts) for (const [key, info] of mergeSuggestions(direct, part, next)) added.set(key, info);
  return { next, added };
}

/**
 * The agency store's own settings (`flow_config.agency`) as one draft, shared by cards that sit in several sections of
 * the Settings page and saved together by one bar. One object, because the API takes the agency config whole (it is
 * strict, and a new store needs every required part at once); the rest of `flow_config` is left alone by the API's
 * merge.
 *
 * Errors: the same rules as the server run on Save for quick feedback, the server's own come back by field path, and
 * anything without a field is listed in the bar. A broken stored config (written by SQL) is marked on load.
 *
 * Suggestions from the Direct don't make the draft `dirty` (leaving the page doesn't ask), but the bar offers to save
 * them; any edit does.
 */
export function AgencyDraftProvider({ children }: { children: ReactNode }) {
  const { t } = useT();
  const qc = useQueryClient();
  const { isSuperadmin } = useTenantContext();

  const { data: config } = useQuery<StoreConfigResponse>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });
  const loaded = config !== undefined;
  const stored = config?.flowConfig?.agency;
  // Keys sorted: the PATCH answers with the object as written, the GET with Postgres's jsonb order.
  const storedJson = stableJson(stored ?? null);

  const { data: history } = useHistoryImport();
  const loadedDraft = history?.import?.agency ?? null;
  const draftedAt = loadedDraft?.draftedAt ?? null;
  const settleDraft = useSettleDraft();
  /** The parts saved or dismissed on this page: settled at once, before the server's answer comes back. */
  const [settledHere, setSettledHere] = useState<{ for: string | null; parts: Set<FormPart> }>({ for: null, parts: new Set() });
  const direct = useMemo(() => {
    if (!loadedDraft || settledHere.for !== draftedAt || settledHere.parts.size === 0) return loadedDraft;
    return { ...loadedDraft, settled: [...new Set([...(loadedDraft.settled ?? []), ...settledHere.parts])] };
  }, [loadedDraft, settledHere, draftedAt]);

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

  /** The sections the page has shown. */
  const [opened, setOpened] = useState<Set<SectionId>>(() => new Set());
  /** The form sections the draft `for` has filled (with nothing, too), and what it put in. */
  const [merged, setMerged] = useState<{ for: string | null; parts: Set<FormPart> }>({ for: null, parts: new Set() });
  const [suggested, setSuggested] = useState<Map<string, Suggestion>>(() => new Map());
  const mergedParts = merged.for === draftedAt ? merged.parts : new Set<FormPart>();

  const openSection = (id: SectionId) => setOpened((current) => (current.has(id) ? current : new Set(current).add(id)));

  // The draft follows a newer stored config while nothing is being edited (a save in another tab; the first load), and
  // a form section the page shows gets the draft's suggestions once the config and the draft are there. One effect, so
  // both start from the same form. Save and Cancel set the draft themselves.
  const applied = useRef(storedJson);
  const openedKey = [...opened].sort().join(' ');
  useEffect(() => {
    if (!loaded) return;
    const follow = !dirty && applied.current !== storedJson;
    const want = FORM_PARTS.filter((part) => opened.has(part));
    const todo = follow ? want : want.filter((part) => !mergedParts.has(part));
    if (!follow && (todo.length === 0 || !direct)) return;
    if (follow) {
      applied.current = storedJson;
      setServerIssues(config?.agencyIssues ?? []);
    }
    const { next, added } = withSuggestions(direct, follow ? toDraft(stored) : draft, todo);
    if (follow || added.size > 0) setDraft(next);
    setSuggested(new Map([...(follow ? [] : suggested), ...added]));
    setMerged({ for: draftedAt, parts: new Set([...(follow ? [] : mergedParts), ...(direct ? todo : [])]) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedJson, loaded, openedKey, draftedAt]);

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

  // Suggestions per section: in the form and still there for an opened one, what it would get for the others.
  const alive = useMemo(() => [...suggested].filter(([key]) => suggestionAlive(key, draft)), [suggested, draft]);
  const inForm: Partial<Record<FormPart, number>> = {};
  for (const [, info] of alive) inForm[info.part] = (inForm[info.part] ?? 0) + 1;
  const preview = useMemo(() => {
    const counts: Partial<Record<FormPart, number>> = {};
    if (!direct) return counts;
    for (const part of FORM_PARTS) {
      if (mergedParts.has(part)) continue;
      const n = mergeSuggestions(direct, part, structuredClone(draft)).length;
      if (n > 0) counts[part] = n;
    }
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direct, draft, merged]);
  const waiting = { ...preview, ...inForm };

  const settle = (parts: DraftPart[]) => {
    if (!draftedAt || parts.length === 0) return;
    const form = parts.filter((p): p is FormPart => (FORM_PARTS as readonly string[]).includes(p));
    if (form.length > 0) {
      setSettledHere((current) => ({ for: draftedAt, parts: new Set([...(current.for === draftedAt ? current.parts : []), ...form]) }));
    }
    settleDraft.mutate({ draftedAt, parts });
  };

  const saveMutation = useMutation<StoreConfigResponse, SaveError, Record<string, unknown>>({
    mutationFn: (agency) => api.patch<StoreConfigResponse>('/engine/config', { flowConfig: { agency } }).then((r) => r.data),
    onSuccess: (saved) => {
      applied.current = stableJson(saved.flowConfig?.agency ?? null);
      setDraft(toDraft(saved.flowConfig?.agency));
      setDirty(false);
      setChecked(false);
      setServerIssues([]);
      setFailed(false);
      setJustSaved(true);
      // What the draft put in is saved (or was removed before the Save): those sections are settled for it.
      settle([...mergedParts]);
      setSuggested(new Map());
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

  // Back to the saved settings, with the draft's suggestions in the sections already shown.
  const cancel = () => {
    applied.current = storedJson;
    const { next, added } = withSuggestions(direct, toDraft(stored), mergedParts);
    setDraft(next);
    setSuggested(added);
    setDirty(false);
    setChecked(false);
    setFailed(false);
    setServerIssues(config?.agencyIssues ?? []);
  };

  const dismiss = (part: FormPart) => {
    const keys = [...suggested].filter(([, info]) => info.part === part).map(([key]) => key);
    setDraft((current) => {
      const next = structuredClone(current);
      for (const key of keys) removeSuggestion(key, next);
      return next;
    });
    setSuggested((current) => new Map([...current].filter(([, info]) => info.part !== part)));
    setChecked(false);
    settle([part]);
  };

  const value: AgencyDraftState = {
    card: {
      draft,
      update,
      err: (path) => errors[path],
      errUnder: (path) => errors[path] ?? Object.entries(errors).find(([p]) => p.startsWith(`${path}.`))?.[1],
      superadmin: isSuperadmin,
      suggested: (key) => suggested.get(key),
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
    openSection,
    direct: {
      draft: direct,
      waiting,
      inForm,
      opened: (id) => opened.has(id),
      dismiss,
      settle,
    },
  };

  return <AgencyDraftContext.Provider value={value}>{children}</AgencyDraftContext.Provider>;
}
