import { useState, useEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle, ExternalLink, Trash2, Telegram } from '../icons';
import { api } from '../../lib/api';
import { Card } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { useT } from '../../i18n';

interface ConnectLinks {
  /** A private chat with the bot. */
  deepLink: string;
  /** Telegram asks which group to add the bot to. */
  groupLink: string;
}

const LINK_CLASS =
  'inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium text-blue-600 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors';

/** Telegram's ids of groups are negative, those of private chats positive. */
const isGroup = (chatId: string) => chatId.startsWith('-');

/** Link the Telegram chats that get the AI agent's messages: private ones and groups. */
export function TelegramConnectSection() {
  const { t } = useT();
  const [links, setLinks] = useState<ConnectLinks | null>(null);
  /** The chats connected when the links were made: a chat not among them means a link worked. */
  const [before, setBefore] = useState<string[]>([]);
  const [error, setError] = useState('');

  const { data: status, refetch } = useQuery<{ connected: boolean; chatIds: string[] }>({
    queryKey: ['telegram-status'],
    queryFn: () => api.get('/connections/telegram/status').then((r) => r.data),
    refetchInterval: links ? 3000 : false,
  });
  const chatIds = status?.chatIds ?? [];

  const connect = useMutation({
    mutationFn: () => api.post<ConnectLinks>('/connections/telegram/connect').then((r) => r.data),
    onSuccess: (made) => {
      setBefore(chatIds);
      setLinks(made);
      setError('');
    },
    onError: () => setError(t('connections_ext.failed_generate_link')),
  });

  useEffect(() => {
    if (links && status?.chatIds.some((id) => !before.includes(id))) setLinks(null);
  }, [links, before, status?.chatIds]);

  const removeTg = useMutation({
    mutationFn: (chatId: string) => api.delete(`/connections/telegram/${chatId}`),
    onSuccess: () => refetch(),
  });

  const connected = !!status?.connected;
  const chatName = (id: string) => t(isGroup(id) ? 'connections_ext.telegram_group' : 'connections_ext.telegram_private');
  const botName = /t\.me\/([^?]+)/.exec(links?.groupLink ?? '')?.[1] ?? 'DirectMateBot';

  return (
    <Card>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-[#26A5E4]/10 flex items-center justify-center">
            <Telegram className="h-6 w-6 text-[#26A5E4]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-gray-900">{t('connections.telegram')}</p>
              {connected && <CheckCircle className="h-4 w-4 text-green-500" />}
            </div>
            <p className="text-xs text-gray-400">
              {connected
                ? `${chatIds.length} ${chatIds.length === 1 ? t('connections_ext.connection') : t('connections_ext.connections_count')}`
                : t('connections_ext.manager_notifications')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {connected && <Badge variant="connected">{t('connections.connected')}</Badge>}
          {!links && (
            <Button size="sm" variant={connected ? 'secondary' : undefined} onClick={() => connect.mutate()} loading={connect.isPending}>
              {connected ? `+ ${t('common.add')}` : t('connections_ext.link_telegram')}
            </Button>
          )}
        </div>
      </div>

      {links && (
        <div className="mt-3 pt-3 border-t border-gray-100">
          <div className="flex flex-wrap items-center gap-2">
            <a href={links.deepLink} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
              {t('connections_ext.telegram_private')}
              <ExternalLink className="h-3 w-3" />
            </a>
            <a href={links.groupLink} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
              {t('connections_ext.telegram_add_group', { bot: `@${botName}` })}
              <ExternalLink className="h-3 w-3" />
            </a>
            <span className="text-xs text-gray-400 animate-pulse">{t('connections_ext.waiting_for_connection')}</span>
          </div>
          <p className="mt-2 text-xs text-gray-400">{t('connections_ext.telegram_group_hint')}</p>
        </div>
      )}
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}

      {chatIds.length > 0 && (
        <div className="mt-3 pt-3 border-t border-gray-100 space-y-1">
          {chatIds.map((id) => (
            <div key={id} className="flex items-center justify-between py-1">
              <span className="text-sm text-gray-700">
                {chatName(id)} <span className="ml-1 text-xs text-gray-400">{id}</span>
              </span>
              <button
                aria-label={t('common.delete')}
                onClick={() => {
                  if (confirm(t('connections_ext.remove_connection', { name: `Telegram, ${chatName(id)} ${id}` }))) {
                    removeTg.mutate(id);
                  }
                }}
                className="text-gray-300 hover:text-red-500 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
