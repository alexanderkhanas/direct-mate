import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AxiosError } from 'axios';
import { MessageSquare } from '../../icons';
import { api } from '../../../lib/api';
import { useT, type Lang } from '../../../i18n';
import { Button } from '../../ui/Button';
import { usernameOf } from './draft';
import { Block } from './parts';

/** Mirrors `EngagementContact` in apps/api/src/modules/conversations/engagement/engagement.service.ts. */
interface Contact {
  id: string;
  /** Null when unknown, or cleared by the personal-data scrub (the name too). */
  username: string | null;
  fullName: string | null;
  standing: 'mute' | 'engage';
  reason: 'never_answer_list' | 'team_not_lead' | 'team_yes' | 'team_no' | 'manager_owned' | 'manager_released' | null;
  /** When the standing was set. */
  at: string | null;
  /** Their latest conversation. */
  conversationId: string | null;
}

type UndoError = AxiosError<{ error?: { details?: { reason?: string } } }>;

const CONTACTS_KEY = ['engagement-contacts'];

/**
 * The never-answer list as saved, compared the server's way (`usernameOf`, lower case). Null until the config loads.
 * The rules read the saved list, not the draft being edited.
 */
function savedNames(config: { flowConfig?: Record<string, unknown> | null } | undefined): Set<string> | null {
  if (!config) return null;
  const agency = config.flowConfig?.agency;
  const engagement = agency && typeof agency === 'object' ? (agency as Record<string, unknown>).engagement : undefined;
  const list = engagement && typeof engagement === 'object' ? (engagement as Record<string, unknown>).neverAnswer : undefined;
  const names = Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  return new Set(names.map((name) => usernameOf(name).toLowerCase()));
}

/** «3 грудня», with the year when it isn't this one. */
function dateText(iso: string, lang: Lang): string {
  const date = new Date(iso);
  return date.toLocaleDateString(lang === 'uk' ? 'uk-UA' : 'en-US', {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
  });
}

/**
 * «Не відповідає» and «Відповідає за рішенням команди» in «Кому AI-агент не відповідає»: the contacts with a standing
 * (`customers.agent_standing`), set by a team tap in Telegram or by the never-answer list. They act at once, outside
 * the group's Save: «Повернути» / «Скинути» clear the standing, so the rules decide again. A list mute has no button:
 * it lifts once the name is off the saved list and the contact writes again, which the row says. Empty lists aren't
 * shown.
 */
export function ContactLists() {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const k = (key: string) => t(`agency.quiet_contacts.${key}`);

  const { data: contacts, isError } = useQuery<Contact[]>({
    queryKey: CONTACTS_KEY,
    queryFn: () => api.get('/engagement/contacts').then((r) => r.data),
  });
  // The same config the group edits, already loaded: which names are on the saved list.
  const { data: config } = useQuery<{ flowConfig?: Record<string, unknown> | null }>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });
  const undo = useMutation<unknown, UndoError, string>({
    mutationFn: (id) => api.patch(`/engagement/contacts/${id}`, { standing: null }),
    // Returned, so the button keeps spinning until the lists are fresh.
    onSettled: () => qc.invalidateQueries({ queryKey: CONTACTS_KEY }),
  });

  if (!contacts) return isError ? <p className="text-xs text-red-500">{k('load_failed')}</p> : null;
  const muted = contacts.filter((c) => c.standing === 'mute');
  const engaged = contacts.filter((c) => c.standing === 'engage');
  if (muted.length === 0 && engaged.length === 0) return null;

  const names = savedNames(config);
  /** On the saved list: true or false, null when it can't be told (no username, or the config isn't loaded). */
  const onList = (c: Contact): boolean | null => (names && c.username ? names.has(usernameOf(c.username).toLowerCase()) : null);

  const undoError = !undo.error
    ? null
    : undo.error.response?.data?.error?.details?.reason === 'never_answer_list'
      ? k('undo_on_list')
      : undo.error.response?.status === 404
        ? k('undo_gone')
        : k('undo_failed');
  // Under its row; at the end when the row has gone (a contact no longer in this store).
  const errorRowShown = undo.variables !== undefined && contacts.some((c) => c.id === undo.variables);

  const reasonText = (c: Contact): string | null => {
    if (c.standing === 'engage') return c.reason === 'manager_released' ? k('manager_released') : null;
    if (c.reason === 'team_not_lead' || c.reason === 'team_no' || c.reason === 'manager_owned') return k(c.reason);
    if (c.reason === 'never_answer_list') return onList(c) === false ? k('off_list') : k('on_list');
    return null;
  };

  const row = (c: Contact) => {
    const who = [c.fullName, c.username && `@${c.username}`].filter(Boolean).join(' ');
    const reason = reasonText(c);
    // A list mute is lifted by the list, not here: the API refuses it.
    const canUndo = !(c.standing === 'mute' && c.reason === 'never_answer_list');
    const label = c.standing === 'mute' ? k('unmute') : k('reset');
    return (
      <li key={c.id} className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-gray-900 break-words">
            {who ? (
              <>
                <span className="font-medium">{c.fullName || `@${c.username}`}</span>
                {c.fullName && c.username && <span className="ml-1.5 text-gray-500">@{c.username}</span>}
              </>
            ) : (
              <span className="text-gray-500">{k('scrubbed')}</span>
            )}
          </p>
          {reason && <p className="mt-0.5 text-xs text-gray-500">{reason}</p>}
          {c.standing === 'engage' && onList(c) === true && <p className="mt-0.5 text-xs text-amber-700">{k('engaged_on_list')}</p>}
          {(c.at || c.conversationId) && (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-gray-400">
              {c.at && <span>{dateText(c.at, lang)}</span>}
              {c.conversationId && (
                <Link to={`/conversations/${c.conversationId}`} className="inline-flex items-center gap-1 font-medium text-gray-500 hover:text-gray-900">
                  <MessageSquare className="h-3.5 w-3.5" />
                  {k('conversation')}
                </Link>
              )}
            </p>
          )}
          {undoError && undo.variables === c.id && (
            <p role="alert" className="mt-1 text-xs text-red-500">
              {undoError}
            </p>
          )}
        </div>
        {canUndo && (
          <Button
            variant="secondary"
            size="sm"
            className="flex-none"
            aria-label={`${label}: ${who || k('scrubbed')}`}
            loading={undo.isPending && undo.variables === c.id}
            disabled={undo.isPending}
            onClick={() => undo.mutate(c.id)}
          >
            {label}
          </Button>
        )}
      </li>
    );
  };

  return (
    <>
      {muted.length > 0 && (
        <Block title={k('muted_title')} hint={k('muted_hint')}>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">{muted.map(row)}</ul>
        </Block>
      )}
      {engaged.length > 0 && (
        <Block title={k('engaged_title')} hint={k('engaged_hint')}>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">{engaged.map(row)}</ul>
        </Block>
      )}
      {undoError && !errorRowShown && (
        <p role="alert" className="text-xs text-red-500">
          {undoError}
        </p>
      )}
    </>
  );
}
