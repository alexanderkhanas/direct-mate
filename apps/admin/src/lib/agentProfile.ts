import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export type AgentProfile = 'shop' | 'agency';

/** The store config the settings forms load (`GET /engine/config`, `['store-config']`). */
export function useStoreConfig() {
  return useQuery<{ agentProfile?: string }>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
    staleTime: 60_000,
  });
}

/**
 * Which agent answers for the store in view (`store_configs.agent_profile`): a shop's or an agency's. Read from the
 * store config, so the superadmin's store switch refreshes it with everything else.
 *
 * `undefined` while it isn't known: loading, or a failed load. A failure is never taken for a shop: an agency's owner
 * would get the shop's settings forms, empty, and a Save there erases what the store has. Callers that can't wait
 * (the menu) show the shop's until it is known.
 */
export function useAgentProfile(): AgentProfile | undefined {
  const { data } = useStoreConfig();
  if (!data) return undefined;
  return data.agentProfile === 'agency' ? 'agency' : 'shop';
}
