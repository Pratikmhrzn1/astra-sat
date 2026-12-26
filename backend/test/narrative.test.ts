import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { database } from '../src/core/db';
import { accountsTable, assessmentAnswersTable, assessmentsTable, mockSummariesTable, questionsTable } from '../src/core/db/schema';
import { clearNarrative } from '../src/modules/practice/narrative.service';
import { loadSampleContent, resetWorld, signIn } from './helpers';

let examId: string;
beforeEach(async () => {
  resetWorld();
  await signIn();
  const [user] = await database.select().from(accountsTable);
  const [exam] = await database
    .insert(assessmentsTable)
    .values({ studentId: user!.id, type: 'individual', status: 'completed', totalQuestions: 3 })
    .returning();
  examId = exam!.id;
  await loadSampleContent();
  const [question] = await database.select().from(questionsTable).limit(1);
  await database
    .insert(assessmentAnswersTable)
    .values({ examId, questionId: question!.id, orderIndex: 0, selectedAnswer: 'a', answeredAt: new Date() });
});

const set = (values: Record<string, unknown>) =>
  database.update(mockSummariesTable).set(values).where(eq(mockSummariesTable.examId, examId));

describe('retrying the AI summary', () => {
  it('a blank exam never gets one', async () => {
    await database.update(assessmentAnswersTable).set({ selectedAnswer: null, answeredAt: null });
    expect(await clearNarrative(examId)).toBeNull();
    expect(await database.select().from(mockSummariesTable)).toHaveLength(0);
  });

  it('a missing one is created once', async () => {
    expect(await clearNarrative(examId)).toEqual(expect.any(String));
    expect(await clearNarrative(examId)).toBeNull(); // now being written
  });

  it('a finished one is never redone', async () => {
    await clearNarrative(examId);
    await set({ status: 'complete', content: { narrative: 'done' } });
    expect(await clearNarrative(examId)).toBeNull();
    const [row] = await database.select().from(mockSummariesTable);
    expect(row).toMatchObject({ status: 'complete', content: { narrative: 'done' } });
  });

  it('a failed one is redone, and two clicks at once make one run', async () => {
    const id = await clearNarrative(examId);
    await set({ status: 'failed' });
    const both = await Promise.all([clearNarrative(examId), clearNarrative(examId)]);
    expect(both.sort()).toEqual([id, null].sort());
  });

  it('one stuck for over two minutes can be redone', async () => {
    const id = await clearNarrative(examId);
    await set({ createdAt: sql`now() - interval '3 minutes'` });
    expect(await clearNarrative(examId)).toBe(id);
    expect(await clearNarrative(examId)).toBeNull();
  });
});
