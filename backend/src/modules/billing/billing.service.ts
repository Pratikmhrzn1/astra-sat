import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { RequestHandler } from 'express';
import { settings } from '../../core/config/env';
import { heartbeat } from '../../core/lib/monitoring';
import { database, type DbHandle, type DbTransaction } from '../../core/db';
import { accountsTable, aiUsageEventsTable, testEventsTable } from '../../core/db/schema';
import { balanceInsufficient } from '../../core/errors';
import { sessionUserId } from '../../core/http/middleware/auth';
import { checkStudent } from '../auth/meta';

// The institution pays for what its students use, from a prepaid wallet kept in astra-meta. This file is SAT's
// side of that: ask before spending, and report what was spent.
export type BillingState = 'ok' | 'low' | 'halted';

/** Tests have no astra-meta to ask: they say what the wallet looks like. */
let forced: BillingState | null = settings.isTest ? 'ok' : null;
export const forceBillingForTests = (state: BillingState | null) => {
  forced = state;
};

const lastKnown = new Map<string, { state: BillingState; at: number }>();

/**
 * The wallet state for this student's institution. Meta answers are reused for a minute. If meta cannot be reached
 * the last answer is trusted for META_GRACE_MINUTES, then it is "halted": we cannot see the balance, so nothing is
 * spent. Reading results, mistakes and history keeps working either way.
 */
export async function billingState(metaStudentId: string): Promise<BillingState> {
  if (forced) return forced;
  const check = await checkStudent(metaStudentId);
  if (check?.billing) {
    lastKnown.set(metaStudentId, { state: check.billing, at: Date.now() });
    return check.billing;
  }
  const known = lastKnown.get(metaStudentId);
  if (known && Date.now() - known.at < settings.meta.graceMs) return known.state;
  return 'halted';
}

export async function isHalted(userId: string): Promise<boolean> {
  const [user] = await database.select({ id: accountsTable.metaStudentId }).from(accountsTable).where(eq(accountsTable.id, userId));
  return !user || (await billingState(user.id)) === 'halted';
}

/** Route guard: no new practice set, mock, AI feedback or tutor chat while the institution is out of balance. */
export const requireBalance: RequestHandler = async (req, _res, next) => {
  try {
    if (await isHalted(sessionUserId(req))) throw balanceInsufficient();
    next();
  } catch (err) {
    next(err);
  }
};

/** Remember that this student used something paid for by the price list. Once per (kind, refId). */
export async function recordTestEvent(
  userId: string,
  kind: 'practice_section' | 'mock_exam',
  refId: string,
  executor: DbHandle | DbTransaction = database,
) {
  await executor.insert(testEventsTable).values({ userId, kind, refId }).onConflictDoNothing();
}

/**
 * Every AI call is written down, worked or not. Calls that worked are charged to the institution; a failed one
 * (an error, or an answer that could not be read) is kept so cost problems can be seen, but never charged.
 */
export async function recordAiUsage(event: typeof aiUsageEventsTable.$inferInsert) {
  try {
    await database.insert(aiUsageEventsTable).values(event);
  } catch (err) {
    // The student's answer matters more than one usage row; this is loud so it cannot go unnoticed
    console.error('[billing] could not record an AI call:', err);
  }
}

let reporting = false;

/**
 * Sends what has not been reported yet to meta, which charges the institution. Every event goes again until meta
 * lists it as acknowledged, and meta charges each id only once, so a lost answer or a crash cannot lose or double a
 * charge. Failed AI calls are not sent: the institution does not pay for them.
 */
export async function reportCharges(): Promise<void> {
  if (reporting) return;
  reporting = true;
  try {
    const ai = await database
      .select({ e: aiUsageEventsTable, studentId: accountsTable.metaStudentId })
      .from(aiUsageEventsTable)
      .innerJoin(accountsTable, eq(accountsTable.id, aiUsageEventsTable.userId))
      .where(
        and(
          eq(aiUsageEventsTable.status, 'ok'),
          isNull(aiUsageEventsTable.reportedToMetaAt),
          isNotNull(aiUsageEventsTable.providerCostUsd),
        ),
      )
      .limit(100);
    const tests = await database
      .select({ e: testEventsTable, studentId: accountsTable.metaStudentId })
      .from(testEventsTable)
      .innerJoin(accountsTable, eq(accountsTable.id, testEventsTable.userId))
      .where(isNull(testEventsTable.reportedToMetaAt))
      .limit(100);
    if (!ai.length && !tests.length) return heartbeat(settings.monitoring.heartbeatUrl);

    // meta refuses more than 100 at once, so the rest go next time. Tests first: meta stops at an AI call it cannot price yet.
    const events = [
      ...tests.map(({ e, studentId }) => ({ id: e.id, studentId, kind: e.kind })),
      ...ai.map(({ e, studentId }) => ({ id: e.id, studentId, kind: 'ai' as const, feature: e.feature, costUsd: Number(e.providerCostUsd) })),
    ].slice(0, 100);
    const res = await fetch(`${settings.meta.url}/api/internal/charges`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.meta.serviceKey}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`meta answered ${res.status}`);
    const { acked } = (await res.json()) as { acked: string[] };
    heartbeat(settings.monitoring.heartbeatUrl);
    if (!acked.length) return;
    const now = new Date();
    await database.update(aiUsageEventsTable).set({ reportedToMetaAt: now }).where(inArray(aiUsageEventsTable.id, acked));
    await database.update(testEventsTable).set({ reportedToMetaAt: now }).where(inArray(testEventsTable.id, acked));
  } catch (err) {
    // nothing is lost: the same events are sent again next time
    console.warn('[billing] could not report charges to astra-meta, will retry:', err instanceof Error ? err.message : err);
  } finally {
    reporting = false;
  }
}

/** Every 15 seconds. Started from index.ts, not in tests. */
export function startChargeReporter(): () => void {
  const timer = setInterval(() => void reportCharges(), 15_000);
  return () => clearInterval(timer);
}
