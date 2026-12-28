import axios from 'axios';

/**
 * How the client reaches the signed-in session. The auth feature supplies it at
 * startup (see features/auth/session.ts, wired in main.tsx), so this shared
 * transport never imports feature state.
 */
export interface TransportSession {
  getAccessToken(): string | null;
  setAccessToken(token: string): void;
  /** The refresh endpoint rejected the session: sign out and send the user to log in. */
  onSessionExpired(): void;
}

let session: TransportSession = {
  getAccessToken: () => null,
  setAccessToken: () => {},
  onSessionExpired: () => {},
};

export function installSession(next: TransportSession): void {
  session = next;
}

const API_BASE = import.meta.env.VITE_API_URL || '';

export const apiTransport = axios.create({
  baseURL: `${API_BASE}/api`,
  // X-Requested-With is the CSRF guard: the API refuses writes that do not carry it
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  withCredentials: true, // send the httpOnly refresh-token cookie on every request
});

apiTransport.interceptors.request.use((config) => {
  const token = session.getAccessToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (err: unknown) => void;
}> = [];

function processQueue(error: unknown, token: string | null) {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) reject(error);
    else resolve(token!);
  });
  failedQueue = [];
}

function decodeTokenExp(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return typeof payload.exp === 'number' ? payload.exp : null;
  } catch {
    return null;
  }
}

/**
 * Anything but a clear "no" is tried once more after a moment: a 409 means another tab renewed
 * the cookie just now, and an error from the server may pass.
 */
async function doRefresh(): Promise<string> {
  const attempt = () =>
    axios.post(`${API_BASE}/api/auth/refresh`, {}, { withCredentials: true, headers: { 'X-Requested-With': 'fetch' } });
  const response = await attempt().catch(async (error: unknown) => {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    if (status === 401 || status === 403) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return attempt();
  });
  return response.data.accessToken as string;
}

// Called on tab-focus before any API calls fire. Refreshes the token silently if
// it's expired or within 60 seconds of expiry, so React Query's refetchOnWindowFocus
// burst doesn't hit the backend with a wave of 401s.
export async function proactiveRenew(): Promise<void> {
  if (isRefreshing) return;
  const accessToken = session.getAccessToken();
  if (!accessToken) return;
  const exp = decodeTokenExp(accessToken);
  if (exp === null || Date.now() / 1000 < exp - 60) return;

  isRefreshing = true;
  try {
    const newToken = await doRefresh();
    session.setAccessToken(newToken);
    processQueue(null, newToken);
  } catch {
    // Proactive refresh failed silently. Drain any requests that piled up
    // so they fall through to the normal 401 → refresh flow on retry.
    processQueue(new Error('proactive-refresh-failed'), null);
  } finally {
    isRefreshing = false;
  }
}

/**
 * Endpoints that answer for themselves. A 401 here is the answer (a used or expired launch link), not an expired session, so refreshing and
 * replaying would bury the real error under "No refresh token".
 */
const SESSIONLESS_AUTH_PATHS = ['/auth/launch', '/auth/refresh'];

function isSessionlessAuthCall(url: string | undefined): boolean {
  return !!url && SESSIONLESS_AUTH_PATHS.some((path) => url.endsWith(path));
}

apiTransport.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && !originalRequest._retry && !isSessionlessAuthCall(originalRequest?.url)) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return apiTransport(originalRequest);
          }, (err) => {
            // A failed *proactive* refresh says nothing final about the session:
            // replay the request so it goes through the normal 401 → refresh path
            // instead of failing a page load outright.
            if (err instanceof Error && err.message === 'proactive-refresh-failed') {
              return apiTransport(originalRequest);
            }
            return Promise.reject(err);
          });
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const newToken = await doRefresh();
        session.setAccessToken(newToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        processQueue(null, newToken);
        return apiTransport(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        // Only force-logout when the refresh endpoint explicitly rejects the
        // session: 401 (bad or expired token) or 403 (the account was
        // deactivated, or otherwise can no longer sign in). Network errors and
        // 5xx should not log the user out.
        const status = axios.isAxiosError(refreshError) ? refreshError.response?.status : undefined;
        if (status === 401 || status === 403) {
          session.onSessionExpired();
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

/**
 * The machine-readable reason the server attached, e.g. `EMAIL_NOT_VERIFIED`,
 * for pages that react to the cause rather than just display the message.
 */
export function fetchApiErrorCode(error: unknown): string | undefined {
  if (axios.isAxiosError(error)) {
    const code = error.response?.data?.code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/** A numeric field the server attached alongside an error (`minutesRemaining`, …). */
export function fetchApiErrorMeta(error: unknown, field: string): number | undefined {
  if (axios.isAxiosError(error)) {
    const value = error.response?.data?.[field];
    return typeof value === 'number' ? value : undefined;
  }
  return undefined;
}

export function fetchApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    return error.response?.data?.error || error.message || 'An error occurred';
  }
  return 'An unexpected error occurred';
}
