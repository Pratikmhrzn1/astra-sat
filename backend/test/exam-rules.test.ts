import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { database } from '../src/core/db';
import { assessmentsTable } from '../src/core/db/schema';
import { api, authed, loadSampleContent, resetWorld, signIn, type Session } from './helpers';

let s: Session;
beforeEach(async () => {
  resetWorld();
  await loadSampleContent();
  s = await signIn();
});

type Q = { id: string; questionType: string };

async function openPractice(title: string) {
  const sets = (await api().get('/api/student/question-sets').set(authed(s))).body as { id: string; title: string }[];
  const res = await api().post('/api/student/exams').set(authed(s)).send({ setId: sets.find((x) => x.title === title)!.id }).expect(201);
  return res.body as { exam: { id: string }; questions: Q[] };
}

/** Answers only the first question (wrongly) and hands the set in. */
async function submitFirstOnly(title: string) {
  const p = await openPractice(title);
  await api().post(`/api/student/exams/${p.exam.id}/submit`).set(authed(s)).send({ answers: [{ questionId: p.questions[0]!.id, selectedAnswer: 'b' }] }).expect(200);
  return p;
}

const confirm = (examId: string, questionId: string) =>
  api().post(`/api/student/exams/${examId}/questions/${questionId}/confirm`).set(authed(s)).send({ selectedAnswer: 'a', confidence: 'sure' });

describe('right or wrong is only told after the submit', () => {
  it('refuses to check an answer while the exam is open', async () => {
    const p = await openPractice('English practice');
    const res = await confirm(p.exam.id, p.questions[0]!.id);
    expect(res.status).toBe(400);
    expect(res.body.isCorrect).toBeUndefined();
  });
});

describe('answer keys for blank questions', () => {
  it('the report gives the key only where the student answered, and calls the rest skipped', async () => {
    const p = await submitFirstOnly('English practice');
    const { results } = (await api().get(`/api/student/exams/${p.exam.id}/results`).set(authed(s)).expect(200)).body;
    expect(results[0]).toMatchObject({ isCorrect: false, correctAnswer: 'a', explanation: 'Because.' });
    for (const row of results.slice(1)) {
      expect(row).toMatchObject({ isCorrect: null, correctAnswer: null, correctAnswerText: null, explanation: null });
    }
    expect((await confirm(p.exam.id, p.questions[1]!.id)).status).toBe(400);
  });

  it('neither does the mistake bank', async () => {
    const p = await submitFirstOnly('English practice');
    const rows = (await api().get('/api/student/mistakes').set(authed(s)).expect(200)).body as { questionId: string; correctAnswer: string | null; explanation: string | null }[];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const answered = row.questionId === p.questions[0]!.id;
      expect(row.correctAnswer).toBe(answered ? 'a' : null);
      expect(row.explanation).toBe(answered ? 'Because.' : null);
    }
  });
});

describe('the mock time limit', () => {
  const startMock = async () => (await api().post('/api/student/mock-tests').set(authed(s)).expect(201)).body;
  const deadlineOf = async (id: string) => (await database.select().from(assessmentsTable).where(eq(assessmentsTable.id, id)))[0]!.deadlineAt;

  it('questions are not handed out without starting the clock', async () => {
    const start = await startMock();
    expect(start.englishQuestions).toBeUndefined();
    expect(start.mathQuestions).toBeUndefined();
    expect(await deadlineOf(start.englishExam.id)).toBeNull();

    const res = await api().get(`/api/student/exams/${start.englishExam.id}`).set(authed(s)).expect(200);
    expect(res.body.deadlineAt).not.toBeNull();
    expect(await deadlineOf(start.englishExam.id)).not.toBeNull();
    expect(await deadlineOf(start.mathExam.id)).toBeNull(); // not read yet

    const questions = res.body.questions as Q[];
    await api().post(`/api/student/exams/${start.englishExam.id}/submit`).set(authed(s)).send({ answers: [{ questionId: questions[0]!.id, selectedAnswer: 'a' }] }).expect(200);
    const next = await api().post(`/api/student/mock-tests/${start.mockTest.id}/next-module`).set(authed(s)).send({ submittedExamId: start.englishExam.id }).expect(200);
    expect(next.body.m2Questions).toBeUndefined();
    expect(await deadlineOf(next.body.m2ExamId)).toBeNull();
  });

  it('saving an answer starts it too', async () => {
    const start = await startMock();
    await api().put(`/api/student/exams/${start.mathExam.id}/answers`).set(authed(s)).send({ answers: [] }).expect(200);
    expect(await deadlineOf(start.mathExam.id)).not.toBeNull();
  });
});
