import * as Sentry from '@sentry/node';

// Errors go to GlitchTip (astra-monitor) when SENTRY_DSN is set; the charge reporter pings Uptime Kuma when
// HEARTBEAT_URL is set. With neither set, nothing is sent and nothing changes.
let on = false;

export function initMonitoring(dsn: string | undefined, environment: string) {
  if (!dsn) return;
  Sentry.init({ dsn, environment });
  on = true;
}

/** For unexpected errors only (the 500s), not for things like a wrong password or a validation message */
export function reportError(err: unknown, path?: string) {
  if (on) Sentry.captureException(err, path ? { tags: { path } } : undefined);
}

let lastBeat = 0;

/**
 * "The charge reporter is alive and meta answered." Uptime Kuma raises an alert when these stop arriving.
 * At most one a minute, never waits long, never throws.
 */
export function heartbeat(url: string | undefined) {
  if (!url || Date.now() - lastBeat < 55_000) return;
  lastBeat = Date.now();
  fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => {});
}
