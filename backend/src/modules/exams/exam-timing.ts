import { and, eq, isNull, sql } from 'drizzle-orm';
import { database } from '../../core/db';
import { assessmentsTable } from '../../core/db/schema';

/**
 * Server-authoritative exam time.
 *
 * Until now every clock was the browser's: a mock module ran a `20 * 60`
 * countdown seeded on each page load, so a reload restarted it, and the server
 * wrote whatever `timeSpentSeconds` the client reported. Nothing stopped a
 * student extending a module, and nothing closed one they walked away from.
 *
 * Two kinds of exam:
 *
 *  - **Mock modules** get the real test's limits — 32 minutes for Reading and
 *    Writing, 35 for Math. The deadline is stamped when the module is first
 *    *opened*, not when it is created: Math Module 1 is created when the mock
 *    starts but taken an hour later.
 *  - **Practice** is untimed on the server. Its optional countdown is a
 *    convenience, and those scores count as self-study.
 *
 * There is no scheduler. An exam past its deadline is closed the next time it
 * is read, listed, saved to or needed for the next module (`closeWhenExpired` in
 * exams.service).
 */

export const MOCK_MODULE_CAP_SECONDS = { english: 32 * 60, math: 35 * 60 } as const;

/** Writes arriving this long after the deadline still count — a slow network is not cheating. */
export const DEADLINE_LENIENCY_SECONDS = 30;

type ExamRow = typeof assessmentsTable.$inferSelect;

export function moduleCapFor(type: ExamRow['type']): number | null {
  if (type === 'mock_english') return MOCK_MODULE_CAP_SECONDS.english;
  if (type === 'mock_math') return MOCK_MODULE_CAP_SECONDS.math;
  return null;
}

async function isMockModule(examId: string): Promise<boolean> {
  const result = await database.execute(sql`
    SELECT 1 FROM mock_tests
     WHERE ${examId} IN (english_exam_id, english_m2_exam_id, math_exam_id, math_m2_exam_id)
     LIMIT 1
  `);
  return result.rows.length > 0;
}

/**
 * The exam's deadline, or null if it is untimed or not yet started.
 *
 * Persists what it works out, once: a mock module's deadline is stamped on first open. The stamp is a
 * conditional UPDATE, so two tabs opening the same module at once agree on one
 * deadline. Pass `open: false` for any read that is not the student actually
 * sitting down to the exam — the player pre-fetches the next section, and that
 * must not start its clock.
 */
export async function settleDeadline(exam: ExamRow, { open }: { open: boolean }): Promise<Date | null> {
  if (exam.deadlineAt) return exam.deadlineAt;
  if (exam.status !== 'in_progress') return null;

  let limit = exam.timeLimitSeconds;
  // Mock modules created before limits were stored.
  if (limit === null && moduleCapFor(exam.type) !== null && (await isMockModule(exam.id))) {
    limit = moduleCapFor(exam.type);
    await database.update(assessmentsTable).set({ timeLimitSeconds: limit }).where(eq(assessmentsTable.id, exam.id));
  }
  if (limit === null || !open) return null;

  await database
    .update(assessmentsTable)
    .set({ deadlineAt: new Date(Date.now() + limit * 1000) })
    .where(and(eq(assessmentsTable.id, exam.id), isNull(assessmentsTable.deadlineAt)));
  const [row] = await database.select({ deadlineAt: assessmentsTable.deadlineAt }).from(assessmentsTable).where(eq(assessmentsTable.id, exam.id)).limit(1);
  return row?.deadlineAt ?? null;
}

export function isBeyondLeniency(deadline: Date | null, now = Date.now()): boolean {
  return !!deadline && now > deadline.getTime() + DEADLINE_LENIENCY_SECONDS * 1000;
}

/**
 * Seconds spent on a module timed by its own limit, computed from the deadline
 * rather than taken from the client. Null where the server has no basis for one
 * (untimed practice).
 */
export function serverElapsedSeconds(exam: ExamRow, deadline: Date | null, now = Date.now()): number | null {
  if (!deadline || exam.timeLimitSeconds === null) return null;
  const openedAt = deadline.getTime() - exam.timeLimitSeconds * 1000;
  const endedAt = Math.min(now, deadline.getTime());
  return Math.max(0, Math.min(exam.timeLimitSeconds, Math.round((endedAt - openedAt) / 1000)));
}
