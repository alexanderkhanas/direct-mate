import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, RefreshCw } from '../../icons';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useT, type Lang } from '../../../i18n';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { historyPhase, useHistoryImport, useRefreshHistory } from '../../onboarding/historyImport';
import { usernameOf } from './draft';
import { AgencyCard, Hint, type CardProps } from './parts';

/** Mirrors `BackgroundKind` in apps/api/src/modules/contact-backgrounds/background-kinds.ts. */
type Kind = 'client' | 'client_in_work' | 'job_seeker' | 'vendor' | 'team' | 'personal' | 'spam' | 'unclear' | 'no_words';
type Stage = 'new' | 'talking' | 'offer_made' | 'call_planned' | 'moved' | 'in_work' | 'closed';

/** Mirrors `BackgroundListRow` in apps/api/src/modules/contact-backgrounds/contact-backgrounds.service.ts. */
interface Row {
  id: string;
  username: string | null;
  kind: Kind;
  stage: Stage | null;
  waitingOn: 'agency' | 'contact' | 'nobody' | null;
  summary: string | null;
  agreed: string[];
  open: string[];
  lastMessageAt: string | null;
  readAt: string;
  source: 'batch' | 'first_contact';
  conversationId: string | null;
}

/** Mirrors `BackgroundList`. */
interface BackgroundList {
  rows: Row[];
  counts: { total: number; byKind: Partial<Record<Kind, number>>; awaiting: number; matched: number; forgotten: number };
}

export const BACKGROUNDS_KEY = ['contact-backgrounds'];
const KINDS: Kind[] = ['client', 'client_in_work', 'job_seeker', 'vendor', 'team', 'personal', 'spam', 'unclear', 'no_words'];
/** Rows offered «Не відповідати»: someone who isn't a client the AI agent should answer. */
const NOT_CLIENTS: ReadonlySet<Kind> = new Set(['team', 'personal']);
const BADGE: Record<Kind, 'active' | 'pending' | 'closed' | 'error' | 'default'> = {
  client: 'active',
  client_in_work: 'active',
  job_seeker: 'pending',
  vendor: 'pending',
  team: 'closed',
  personal: 'closed',
  spam: 'error',
  unclear: 'default',
  no_words: 'default',
};
const PAGE = 20;

type Filter = 'all' | 'awaiting' | Kind;

/** «3 листопада», with the year when it isn't this one. */
function dateText(iso: string, lang: Lang): string {
  const date = new Date(iso);
  return date.toLocaleDateString(lang === 'uk' ? 'uk-UA' : 'en-US', {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
  });
}

const timeText = (iso: string, lang: Lang) => new Date(iso).toLocaleTimeString(lang === 'uk' ? 'uk-UA' : 'en-US', { hour: '2-digit', minute: '2-digit' });

/**
 * «Розмови, що вже були в Direct» (stage 5a): what the AI agent knows of the conversations in the Direct before it
 * joined, one row per contact, as the read kept it (a summary, never the messages). The read itself is the setup's
 * history import (`/onboarding/history`, «Прочитати ще раз»); a contact the read didn't cover is read when they first
 * write. «Забути» works at once; «Не відповідати» adds the username to the never-answer list above, saved with the
 * group's Save like any change to it.
 */
export function BackgroundsCard({ draft, update }: CardProps) {
  const { t, lang } = useT();
  const k = (key: string, params?: Record<string, string | number>) => t(`agency.backgrounds.${key}`, params);
  const qc = useQueryClient();

  const { data: history } = useHistoryImport({ poll: true });
  const imp = history?.import ?? null;
  const phase = historyPhase(imp);
  const reading = phase === 'reading';
  const { data: list, isError } = useQuery<BackgroundList>({
    queryKey: BACKGROUNDS_KEY,
    queryFn: () => api.get('/contact-backgrounds').then((r) => r.data),
    // Rows are saved as they're read: the list grows while the read runs.
    refetchInterval: reading ? 5000 : false,
  });
  // The read just ended: one last look, so the list holds all of it.
  const wasReading = useRef(reading);
  useEffect(() => {
    if (wasReading.current && !reading) void qc.invalidateQueries({ queryKey: BACKGROUNDS_KEY });
    wasReading.current = reading;
  }, [reading, qc]);

  const refresh = useRefreshHistory();
  const forget = useMutation<unknown, unknown, string>({
    mutationFn: (id) => api.delete(`/contact-backgrounds/${id}`),
    // Returned, so the button keeps spinning until the list is fresh.
    onSettled: () => qc.invalidateQueries({ queryKey: BACKGROUNDS_KEY }),
  });

  const [filter, setFilter] = useState<Filter>('all');
  const [shown, setShown] = useState(PAGE);
  const [confirming, setConfirming] = useState<string | null>(null);

  const listed = new Set((draft.engagement?.neverAnswer ?? []).map((name) => usernameOf(name).toLowerCase()).filter(Boolean));
  const addToList = (username: string) =>
    update((d) => {
      const names = d.engagement?.neverAnswer ?? [];
      d.engagement = { ...(d.engagement ?? {}), neverAnswer: [...names.filter((n) => n.trim()), `@${username}`] };
    });

  // ─── Where the read is ───
  const stats = imp?.backgrounds;
  let status: string;
  if (!history) status = '';
  else if (!history.instagramConnected) status = k('no_instagram');
  else if (!imp?.consent) status = k('no_permission');
  else if (reading) status = k('reading');
  else if (phase === 'limited') status = imp.retryAfter ? k('limited_until', { time: timeText(imp.retryAfter, lang) }) : k('limited');
  else if (phase === 'failed') status = k('failed');
  else if (stats) status = k('read', { date: dateText(stats.readAt, lang), n: stats.conversations });
  else status = k('not_read');
  const canRead = !!history?.instagramConnected && !!imp?.consent && !reading && phase !== 'limited';

  const rows = (list?.rows ?? []).filter((r) => r.kind !== 'no_words');
  const visible = rows.filter((r) => (filter === 'all' ? true : filter === 'awaiting' ? r.waitingOn === 'agency' : r.kind === filter));
  const counts = list?.counts;

  // A chip with nobody shows only while it's the filter in use (its last row was just forgotten).
  const chip = (value: Filter, label: string, n: number) =>
    n > 0 || value === 'all' || value === filter ? (
      <button
        key={value}
        type="button"
        aria-pressed={filter === value}
        onClick={() => {
          setFilter(value);
          setShown(PAGE);
        }}
        className={cn(
          'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
          filter === value ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300',
        )}
      >
        {label} <span className={filter === value ? 'text-gray-300' : 'text-gray-400'}>{n}</span>
      </button>
    ) : null;

  const row = (r: Row) => {
    const name = r.username ? `@${r.username}` : k('no_name');
    const onList = !!r.username && listed.has(r.username.toLowerCase());
    return (
      <li key={r.id} className="px-3 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('text-sm font-medium', r.username ? 'text-gray-900' : 'text-gray-500')}>{name}</span>
          <Badge variant={BADGE[r.kind]}>{k(`kind.${r.kind}`)}</Badge>
          {r.stage && <span className="text-xs text-gray-500">{k(`stage.${r.stage}`)}</span>}
          {r.waitingOn === 'agency' && <span className="text-xs font-medium text-amber-700">{k('waiting_agency')}</span>}
          {r.waitingOn === 'contact' && <span className="text-xs text-gray-400">{k('waiting_contact')}</span>}
        </div>
        {r.summary && <p className="mt-1 text-sm text-gray-700">{r.summary}</p>}
        {r.agreed.length > 0 && (
          <div className="mt-1.5 text-xs text-gray-600">
            <span className="font-medium text-gray-700">{k('agreed')}</span>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
              {r.agreed.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}
        {r.open.length > 0 && (
          <div className="mt-1.5 text-xs text-gray-600">
            <span className="font-medium text-gray-700">{k('open')}</span>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
              {r.open.map((o, i) => (
                <li key={i}>{o}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
          {r.lastMessageAt && <span>{k('last_message', { date: dateText(r.lastMessageAt, lang) })}</span>}
          {r.source === 'first_contact' && <span>{k('first_contact', { date: dateText(r.readAt, lang) })}</span>}
          {r.conversationId && (
            <Link to={`/conversations/${r.conversationId}`} className="inline-flex items-center gap-1 font-medium text-gray-500 hover:text-gray-900">
              <MessageSquare className="h-3.5 w-3.5" />
              {k('conversation')}
            </Link>
          )}
          {NOT_CLIENTS.has(r.kind) && r.username &&
            (onList ? (
              <span className="text-gray-500">{k('on_list')}</span>
            ) : (
              <button type="button" className="font-medium text-gray-500 hover:text-gray-900" onClick={() => addToList(r.username!)}>
                {k('add_to_list')}
              </button>
            ))}
          {confirming !== r.id && (
            <button type="button" className="font-medium text-gray-500 hover:text-red-600" onClick={() => setConfirming(r.id)}>
              {k('forget')}
            </button>
          )}
        </div>
        {confirming === r.id && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-gray-50 px-3 py-2">
            <p className="flex-1 text-xs text-gray-600">{k('forget_confirm')}</p>
            <Button
              variant="danger"
              size="sm"
              loading={forget.isPending && forget.variables === r.id}
              disabled={forget.isPending}
              onClick={() => forget.mutate(r.id, { onSuccess: () => setConfirming(null) })}
            >
              {k('forget_yes')}
            </Button>
            <Button variant="secondary" size="sm" disabled={forget.isPending} onClick={() => setConfirming(null)}>
              {k('forget_no')}
            </Button>
          </div>
        )}
        {forget.isError && forget.variables === r.id && (
          <p role="alert" className="mt-1 text-xs text-red-500">
            {k('forget_failed')}
          </p>
        )}
      </li>
    );
  };

  return (
    <AgencyCard
      title={k('title')}
      description={k('desc')}
      aside={
        canRead || reading ? (
          <Button variant="secondary" size="sm" loading={refresh.isPending || reading} disabled={!canRead || refresh.isPending} onClick={() => refresh.mutate()}>
            {!refresh.isPending && !reading && <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            {stats ? k('read_again') : k('read_now')}
          </Button>
        ) : undefined
      }
    >
      <div>
        {status && (
          <p className="text-sm text-gray-700">
            {status}
            {history && !imp?.consent && history.instagramConnected && (
              <>
                {' '}
                <Link to="/settings/launch" className="font-medium text-gray-900 underline underline-offset-2">
                  {k('to_permissions')}
                </Link>
              </>
            )}
          </p>
        )}
        {stats && stats.failed > 0 && !reading && <p className="mt-1 text-xs text-amber-700">{k('some_failed', { n: stats.failed })}</p>}
        {refresh.isError && <p role="alert" className="mt-1 text-xs text-red-500">{k('refresh_failed')}</p>}
        <Hint>{k('hint')}</Hint>
      </div>

      {isError && <p className="text-xs text-red-500">{k('load_failed')}</p>}

      {counts && counts.total > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {chip('all', k('all'), rows.length)}
            {chip('awaiting', k('awaiting'), counts.awaiting)}
            {KINDS.filter((kind) => kind !== 'no_words').map((kind) => chip(kind, k(`kinds.${kind}`), counts.byKind[kind] ?? 0))}
          </div>
          <p className="text-xs text-gray-400">
            {k('matched', { n: counts.matched, total: counts.total })}
            {(counts.byKind.no_words ?? 0) > 0 && ` ${k('no_words_count', { n: counts.byKind.no_words ?? 0 })}`}
            {counts.forgotten > 0 && ` ${k('forgotten_count', { n: counts.forgotten })}`}
          </p>
          {visible.length > 0 ? (
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">{visible.slice(0, shown).map(row)}</ul>
          ) : (
            <p className="text-xs text-gray-500">{k('none_here')}</p>
          )}
          {visible.length > shown && (
            <Button variant="ghost" size="sm" onClick={() => setShown((n) => n + PAGE)}>
              {k('show_more', { n: Math.min(PAGE, visible.length - shown) })}
            </Button>
          )}
        </div>
      )}
      {counts && counts.total === 0 && stats && !reading && <p className="text-xs text-gray-500">{k('empty')}</p>}
    </AgencyCard>
  );
}
