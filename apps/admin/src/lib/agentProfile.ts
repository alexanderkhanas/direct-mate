import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export type AgentProfile = 'shop' | 'agency';

/**
 * Which agent answers for the store in view (`store_configs.agent_profile`): a shop's or an agency's. Read from the
 * store config the settings forms already load (`GET /engine/config`, `['store-config']`), so the superadmin's store
 * switch refreshes it with everything else.
 *
 * `undefined` while it loads; a failed load counts as a shop. Callers that can't wait (the menu) treat `undefined`
 * as a shop too, so a shop's admin never changes.
 */
export function useAgentProfile(): AgentProfile | undefined {
  const { data, isError } = useQuery<{ agentProfile?: string }>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
    staleTime: 60_000,
  });
  if (data) return data.agentProfile === 'agency' ? 'agency' : 'shop';
  return isError ? 'shop' : undefined;
}
