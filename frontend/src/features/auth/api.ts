import { apiTransport } from '@/shared/api/http';
import type { SessionAccount } from './store';

export interface SignInReply {
  accessToken: string;
  user: SessionAccount;
}

export type Billing = 'ok' | 'low' | 'halted';

/** Exchanges the one-time link Astra made for a session. */
export async function launch(token: string): Promise<SignInReply> {
  const { data } = await apiTransport.post<SignInReply>('/auth/launch', { token });
  return data;
}

export async function signOut(): Promise<void> {
  await apiTransport.post('/auth/logout');
}

/** Where the "Go to Astra" button points: the page students sign in on. */
export async function fetchConfig(): Promise<{ metaUrl: string }> {
  const { data } = await apiTransport.get<{ metaUrl: string }>('/auth/config');
  return data;
}

/** How the institution's wallet stands. */
export async function fetchStatus(): Promise<{ billing: Billing }> {
  const { data } = await apiTransport.get<{ billing: Billing }>('/auth/status');
  return data;
}
