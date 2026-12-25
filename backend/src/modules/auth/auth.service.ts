import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, lt, min } from 'drizzle-orm';
import { database } from '../../core/db';
import { accountsTable, refreshTokensTable, usedLaunchTokensTable, type AccountRow } from '../../core/db/schema';
import { settings } from '../../core/config/env';
import { mintAccessToken } from '../../core/lib/jwt';
import { notAuthenticated, notPermitted, dependencyDown } from '../../core/errors';
import { billingState } from '../billing/billing.service';
import { checkStudent, type MetaCheck } from './meta';
import { verifyLaunchToken } from './launch';

/** A rotated refresh token presented again within this window is a benign race (two tabs), not theft. */
const ROTATION_GRACE_MS = 30_000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
}

export interface SessionResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: SessionUser;
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** What the app needs to know about the signed-in student. */
export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: 'student';
  institution: { name: string; slug: string; logoUrl: string | null };
  accessEndsAt: string | null;
}

export function toSessionUser(user: AccountRow): SessionUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: 'student',
    institution: { name: user.organizationName, slug: user.organizationSlug, logoUrl: user.organizationLogoUrl },
    accessEndsAt: user.accessEndsAt ? user.accessEndsAt.toISOString() : null,
  };
}

/** Thrown for a token another tab already used: the caller keeps the cookie and tries again. */
export class StaleRefreshTokenError extends Error {
  constructor() {
    super('Open SAT from Astra to continue');
  }
}

const MESSAGES: Record<Exclude<MetaCheck['reason'], 'ok'>, string> = {
  disabled: 'Your account has been switched off. Please contact your institution.',
  ended: 'Your access has ended. Please contact your institution.',
  suspended: "Your institution's account is paused. Please contact your institution.",
  no_service: 'SAT is not included for you. Please contact your institution.',
  not_found: 'Your account was not found. Open SAT again from Astra.',
};

async function issueSession(user: AccountRow, client: ClientInfo, familyId: string = randomUUID()) {
  const token = randomBytes(32).toString('base64url');
  // A session lasts 30 days, but never past the day the student's access ends.
  const thirtyDays = Date.now() + REFRESH_TTL_MS;
  const expiresAt = new Date(user.accessEndsAt ? Math.min(thirtyDays, user.accessEndsAt.getTime()) : thirtyDays);
  const [row] = await database
    .insert(refreshTokensTable)
    .values({ userId: user.id, familyId, tokenHash: hashToken(token), expiresAt })
    .returning();
  void client; // kept for symmetry with the other platforms; SAT does not store user agent or IP
  return {
    row: row!,
    result: {
      accessToken: mintAccessToken(user),
      refreshToken: token,
      refreshExpiresAt: expiresAt,
      user: toSessionUser(user),
    } satisfies SessionResult,
  };
}

/** When this login began: the first token of its family. */
async function startedAt(familyId: string) {
  const [row] = await database
    .select({ at: min(refreshTokensTable.createdAt) })
    .from(refreshTokensTable)
    .where(eq(refreshTokensTable.familyId, familyId));
  return row?.at ?? new Date(0);
}

async function endSession(familyId: string) {
  await database
    .update(refreshTokensTable)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokensTable.familyId, familyId), isNull(refreshTokensTable.revokedAt)));
}

/**
 * A student opens SAT from Astra with a token Astra signed a minute ago. It works once. We keep a local copy of the
 * student (made or refreshed here) and start a session.
 */
export async function launch(token: string, client: ClientInfo): Promise<SessionResult> {
  const claims = verifyLaunchToken(token);

  const fresh = await database
    .insert(usedLaunchTokensTable)
    .values({ jti: claims.jti, expiresAt: new Date(claims.exp * 1000) })
    .onConflictDoNothing()
    .returning();
  if (fresh.length === 0) throw notAuthenticated('This link was already used. Open SAT again from Astra.');
  await database.delete(usedLaunchTokensTable).where(lt(usedLaunchTokensTable.expiresAt, new Date()));

  const values = {
    organizationId: claims.org.id,
    organizationSlug: claims.org.slug,
    organizationName: claims.org.name,
    organizationLogoUrl: claims.org.logoUrl,
    name: claims.name,
    email: claims.email,
    accessEndsAt: claims.ends ? new Date(claims.ends) : null,
    metaCheckedAt: new Date(),
    updatedAt: new Date(),
  };
  const [user] = await database
    .insert(accountsTable)
    .values({ metaStudentId: claims.sub, ...values })
    .onConflictDoUpdate({ target: accountsTable.metaStudentId, set: values })
    .returning();
  return (await issueSession(user!, client)).result;
}

/**
 * Renews a session. This is where Astra is asked whether the student may still use SAT, so a student who is
 * switched off, whose access ended, or whose institution is paused is stopped here. If Astra cannot be reached,
 * students carry on for up to META_GRACE_MINUTES since the last good answer. Presenting a token that was already
 * rotated (outside the grace window) means it was copied: the whole login is revoked.
 */
export async function refresh(refreshToken: string | undefined, client: ClientInfo): Promise<SessionResult> {
  const gone = () => notAuthenticated('Open SAT from Astra to continue');
  if (!refreshToken) throw gone();

  const [current] = await database.select().from(refreshTokensTable).where(eq(refreshTokensTable.tokenHash, hashToken(refreshToken)));
  if (!current) throw gone();

  if (current.revokedAt) {
    // Revoked without rotation (logout, access ended): just a stale token.
    if (current.replacedById === null) throw gone();
    if (Date.now() - current.revokedAt.getTime() >= ROTATION_GRACE_MS) {
      await endSession(current.familyId);
      console.warn(`[auth] refresh token reuse detected for user ${current.userId}; login revoked`);
      throw gone();
    }
    throw new StaleRefreshTokenError();
  }
  if (current.expiresAt.getTime() <= Date.now()) throw notAuthenticated('Your session has expired. Open SAT from Astra again.');

  const [user] = await database.select().from(accountsTable).where(eq(accountsTable.id, current.userId));
  if (!user) {
    await endSession(current.familyId);
    throw gone();
  }

  const check = await checkStudent(user.metaStudentId);
  if (!check) {
    if (Date.now() - user.metaCheckedAt.getTime() > settings.meta.graceMs) {
      throw dependencyDown('Astra cannot be reached right now. Open SAT again from Astra in a few minutes.');
    }
  } else if (!check.allowed || !check.student || !check.organization) {
    await endSession(current.familyId);
    const reason = check.reason === 'ok' ? 'not_found' : check.reason;
    throw notPermitted(MESSAGES[reason]);
  } else if (check.passwordChangedAt && (await startedAt(current.familyId)) < new Date(check.passwordChangedAt)) {
    await endSession(current.familyId);
    throw notPermitted('Your password was changed. Open SAT again from Astra.');
  }

  let fresh = user;
  if (check?.student && check.organization) {
    const [updated] = await database
      .update(accountsTable)
      .set({
        name: check.student.name,
        email: check.student.email,
        organizationSlug: check.organization.slug,
        organizationName: check.organization.name,
        organizationLogoUrl: check.organization.logoUrl,
        accessEndsAt: check.accessEndsAt ? new Date(check.accessEndsAt) : null,
        metaCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(accountsTable.id, user.id))
      .returning();
    fresh = updated!;
  }

  const next = await issueSession(fresh, client, current.familyId);
  // Conditional update: if a concurrent request rotated this token first, ours is withdrawn
  const claimed = await database
    .update(refreshTokensTable)
    .set({ revokedAt: new Date(), replacedById: next.row.id })
    .where(and(eq(refreshTokensTable.id, current.id), isNull(refreshTokensTable.revokedAt)))
    .returning({ id: refreshTokensTable.id });
  if (claimed.length === 0) {
    await database.delete(refreshTokensTable).where(eq(refreshTokensTable.id, next.row.id));
    throw new StaleRefreshTokenError();
  }
  return next.result;
}

export async function logout(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  const [current] = await database.select().from(refreshTokensTable).where(eq(refreshTokensTable.tokenHash, hashToken(refreshToken)));
  if (!current || current.revokedAt) return;
  await endSession(current.familyId);
}

export async function loadUser(userId: string): Promise<AccountRow | null> {
  const [user] = await database.select().from(accountsTable).where(eq(accountsTable.id, userId));
  return user ?? null;
}

/** What the app needs besides the student: how the institution's wallet stands. */
export async function status(userId: string): Promise<{ billing: 'ok' | 'low' | 'halted' }> {
  const user = await loadUser(userId);
  return { billing: user ? await billingState(user.metaStudentId) : 'halted' };
}
