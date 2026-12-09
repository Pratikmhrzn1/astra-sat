import { useQuery } from '@tanstack/react-query';
import { fetchStatus, type Billing } from './api';
import { useSessionVault } from './store';

/** How the institution's wallet stands: ok, low (a warning) or halted (no new practice, mocks or AI). */
export function useBilling(): Billing {
  const signedIn = useSessionVault((s) => Boolean(s.accessToken));
  const { data } = useQuery({
    queryKey: ['billing'],
    queryFn: fetchStatus,
    enabled: signedIn,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    meta: { handlesError: true },
  });
  return data?.billing ?? 'ok';
}
