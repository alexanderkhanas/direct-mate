import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

// The Instagram history import. Mirrors apps/api/src/modules/onboarding/history/history-import.types.ts.

export type HistoryImportStatus = 'idle' | 'queued' | 'running' | 'done' | 'limited' | 'failed' | 'empty';
export type HistoryFactSection = 'delivery' | 'payment' | 'returns' | 'contacts' | 'hours';

export interface HistoryFact {
  section: HistoryFactSection;
  text: string;
  /** How many conversations said it. */
  count: number;
}

export interface HistoryExample {
  customer: string;
  manager: string;
}

/** An agency store's read (stage 5a): what it kept per conversation, counted. Mirrors `HistoryBackgroundStats`. */
export interface HistoryBackgroundStats {
  readAt: string;
  conversations: number;
  read: number;
  summarised: number;
  labelOnly: number;
  noWords: number;
  alreadyRead: number;
  forgotten: number;
  failed: number;
  messages: number;
}

/** A draft of an agency's settings from its Direct (stage 5a, step 2). Mirrors `AgencySettingsDraft` (settings-draft.ts). */
export interface AgencySettingsDraft {
  draftedAt: string;
  conversations: number;
  /**
   * `prices`: every quote as written. `priceText`: the current prices as one text for the service's «Ціни». It and
   * `summary` are missing on drafts made before they were collected.
   */
  services: Array<{ name: string; aliases: string[]; prices: string[]; priceText?: string; summary?: string; count: number }>;
  includes: Array<{ service: string; text: string; count: number }>;
  /** `label`, the question's short name, is missing on drafts made before it was collected. */
  questions: Array<{ text: string; label?: string; count: number }>;
  declined: Array<{ what: string; reply: string; count: number }>;
  call: { text: string; count: number } | null;
  jobSeekerReply: { text: string; count: number } | null;
  vendorReply: { text: string; count: number } | null;
  /** Lines for «Нотатки агенції»; missing on drafts made before they were collected. */
  notes?: Array<{ text: string; count: number }>;
  tone: string | null;
  examples: Array<{ contact: string; agency: string }>;
  /** The reply examples the owner rejected in Settings («Відхилити»), by id (`examples:3`). */
  rejected?: string[];
  /** The parts of Settings saved with this draft's suggestions in them: nothing from it is suggested there again. */
  settled?: DraftPart[];
}

/** The parts of Settings the draft prefills, each settled by its own Save (`DRAFT_PARTS` in settings-draft.ts). */
export type DraftPart = 'services' | 'conversation' | 'contacts' | 'notes' | 'tone';

export interface HistoryImport {
  consent: boolean;
  status: HistoryImportStatus;
  retryAfter?: string | null;
  toppedUp?: boolean;
  stats?: { conversations: number; messages: number; humanReplies: number };
  tone?: string | null;
  traits?: string[];
  examples?: HistoryExample[];
  facts?: HistoryFact[];
  applied?: boolean;
  error?: string | null;
  /** An agency store's read (stage 5a). */
  backgrounds?: HistoryBackgroundStats;
  /** A draft of the agency's settings from that read (stage 5a, step 2). */
  agency?: AgencySettingsDraft | null;
}

/** GET /onboarding/history */
export interface HistoryImportView {
  instagramConnected: boolean;
  import: HistoryImport | null;
}

/** Shared by the Instagram, notes and tone steps and the Dashboard. */
export const HISTORY_KEY = ['history-import'];

const POLL_MS = 3000;
/** While a passing error is being retried (minutes apart), check back less often. */
const RETRY_POLL_MS = 30_000;

/** The agent reads this many example replies; the owner's own come first (history-import.service.ts). */
export const AGENT_EXAMPLES = 8;
/** Tag of the examples the import applied (HISTORY_EXAMPLE_TAG). */
export const HISTORY_EXAMPLE_TAG = 'instagram-history';

const later = (iso: string | null | undefined) => !!iso && Date.parse(iso) > Date.now();

/**
 * Where the import is, as the owner sees it. `waiting` is the one top-up an
 * hour after a first pass that found too few replies; an import retrying
 * after a passing error still reads as `reading`.
 */
export type HistoryPhase = 'none' | 'reading' | 'waiting' | 'limited' | 'done' | 'empty' | 'failed';

export function historyPhase(imp: HistoryImport | null | undefined): HistoryPhase {
  switch (imp?.status) {
    case 'queued':
      return later(imp.retryAfter) && !imp.error ? 'waiting' : 'reading';
    case 'running':
      return 'reading';
    case 'limited':
    case 'done':
    case 'empty':
    case 'failed':
      return imp.status;
    default:
      return 'none';
  }
}

/** The key sections the facts cover, in the notes' order. */
export function factSections(imp: HistoryImport | null | undefined): HistoryFactSection[] {
  const found = new Set((imp?.facts ?? []).map((f) => f.section));
  return (['delivery', 'payment', 'returns', 'contacts', 'hours'] as const).filter((s) => found.has(s));
}

/** GET /onboarding/history; polls while the chats are being read, when `poll` is set (every 3 s, or 30 s between retries). */
export function useHistoryImport({ poll = false, enabled = true }: { poll?: boolean; enabled?: boolean } = {}) {
  return useQuery<HistoryImportView>({
    queryKey: HISTORY_KEY,
    queryFn: () => api.get('/onboarding/history').then((r) => r.data),
    enabled,
    refetchInterval: (query) => {
      const imp = query.state.data?.import;
      if (!poll || historyPhase(imp) !== 'reading') return false;
      return later(imp?.retryAfter) ? RETRY_POLL_MS : POLL_MS;
    },
  });
}

/** Record the owner's consent, then queue the import («Прочитати переписки»). */
export function useStartHistoryImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.post('/onboarding/history/consent', { read: true });
      return api.post<HistoryImportView>('/onboarding/history/import').then((r) => r.data);
    },
    onSuccess: (view) => {
      qc.setQueryData(HISTORY_KEY, view);
      // The consent is the read permission («read the Direct»): Settings and the launch step show it.
      void qc.invalidateQueries({ queryKey: ['direct-permissions'] });
    },
  });
}

/** «Прочитати ще раз» for an agency store (stage 5a): reads its Direct again, every conversation but the forgotten ones. */
export function useRefreshHistory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<HistoryImportView>('/onboarding/history/refresh').then((r) => r.data),
    onSuccess: (view) => qc.setQueryData(HISTORY_KEY, view),
  });
}

/** «Почати з нуля» (a superadmin only): what the read of the Direct kept is deleted; `onDone` refreshes the list. */
export function useResetHistory(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<HistoryImportView>('/onboarding/history/reset').then((r) => r.data),
    onSuccess: (view) => {
      qc.setQueryData(HISTORY_KEY, view);
      onDone?.();
    },
  });
}

/**
 * «Відхилити» / «Повернути» on an item of the agency's settings draft (Settings, «З вашого Direct»). A draft a read
 * replaced meanwhile is refused (`draft_changed`): the page then shows the new one.
 */
export function useRejectDraftItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { draftedAt: string; item: string; rejected: boolean }) =>
      api.post<HistoryImportView>('/onboarding/history/draft/reject', input).then((r) => r.data),
    onSuccess: (view) => qc.setQueryData(HISTORY_KEY, view),
    onError: () => void qc.invalidateQueries({ queryKey: HISTORY_KEY }),
  });
}

/**
 * After a Save that kept a part of Settings with the draft's suggestions in it: that part is settled for the draft
 * and suggests nothing from it again. A draft a read replaced meanwhile is refused; the page then reloads the newer one.
 */
export function useSettleDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { draftedAt: string; parts: DraftPart[] }) =>
      api.post<HistoryImportView>('/onboarding/history/draft/settle', input).then((r) => r.data),
    onSuccess: (view) => qc.setQueryData(HISTORY_KEY, view),
    onError: () => void qc.invalidateQueries({ queryKey: HISTORY_KEY }),
  });
}
