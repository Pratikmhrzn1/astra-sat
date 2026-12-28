import type { CookieOptions, Request, Response } from 'express';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { settings } from '../../core/config/env';
import { wrapAsync } from '../../core/http/async-handler';
import { requireSession, sessionUserId } from '../../core/http/middleware/auth';
import { ServiceError, notAuthenticated, notPermitted, stateConflict } from '../../core/errors';
import * as auth from './auth.service';

const REFRESH_COOKIE = 'sat_refresh';

const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: settings.http.cookieSecure,
  sameSite: 'lax',
  // Only sent to the auth endpoints, never to the rest of the API.
  path: '/api/auth',
};

const clientInfo = (req: Request): auth.ClientInfo => ({
  userAgent: req.get('user-agent')?.slice(0, 500) ?? null,
  ip: req.ip ?? null,
});

const readCookie = (req: Request): string | undefined => {
  const value: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof value === 'string' ? value : undefined;
};

function sendSession(res: Response, result: auth.SessionResult) {
  res.cookie(REFRESH_COOKIE, result.refreshToken, { ...cookieOptions, expires: result.refreshExpiresAt });
  res.json({ accessToken: result.accessToken, user: result.user });
}

// Every write must carry this header: a page on another site cannot send it without a CORS preflight we refuse
const requireFetchHeader = (req: Request, _res: Response, next: (err?: unknown) => void) => {
  if (req.method !== 'GET' && req.get('x-requested-with') !== 'fetch') return next(notPermitted('Missing X-Requested-With header'));
  next();
};

const limit = (max: number) =>
  rateLimit({ windowMs: 60_000, limit: settings.isTest ? 10_000 : max, standardHeaders: true, legacyHeaders: false });

const launchRules = z.object({ token: z.string().min(20).max(4000) });

/** There is no sign-up or password here: students arrive from Astra with a signed link (see auth.service launch). */
export const accountRoutes = Router();
accountRoutes.use(requireFetchHeader);

// Where the "go back to Astra" button points (the page students sign in on)
accountRoutes.get('/config', (_req, res) => void res.json({ metaUrl: settings.meta.url }));

accountRoutes.post(
  '/launch',
  // by address, so high enough for a whole class opening SAT at once
  limit(200),
  wrapAsync(async (req, res) => {
    // Shared computers: whoever was signed in on this browser is signed out first, even if the new link fails
    await auth.logout(readCookie(req));
    const { token } = launchRules.parse(req.body);
    const session = await auth.launch(token, clientInfo(req)).catch((err: unknown) => {
      res.clearCookie(REFRESH_COOKIE, cookieOptions);
      throw err;
    });
    sendSession(res, session);
  }),
);

accountRoutes.post(
  '/refresh',
  limit(300),
  wrapAsync(async (req, res) => {
    try {
      sendSession(res, await auth.refresh(readCookie(req), clientInfo(req)));
    } catch (err) {
      // Another tab renewed a moment ago: the browser already has the new cookie, so try again
      if (err instanceof auth.StaleRefreshTokenError) throw stateConflict(err.message);
      // Only a login that is really over loses its cookie, not one that hit a database or Astra fault
      if (err instanceof ServiceError && (err.kind === 'unauthorized' || err.kind === 'forbidden')) {
        res.clearCookie(REFRESH_COOKIE, cookieOptions);
      }
      throw err;
    }
  }),
);

accountRoutes.post(
  '/logout',
  wrapAsync(async (req, res) => {
    await auth.logout(readCookie(req));
    res.clearCookie(REFRESH_COOKIE, cookieOptions);
    res.status(204).end();
  }),
);

accountRoutes.get(
  '/me',
  requireSession,
  wrapAsync(async (req, res) => {
    const user = await auth.loadUser(sessionUserId(req));
    if (!user) throw notAuthenticated();
    res.json(auth.toSessionUser(user));
  }),
);

accountRoutes.get(
  '/status',
  requireSession,
  wrapAsync(async (req, res) => {
    res.json(await auth.status(sessionUserId(req)));
  }),
);
