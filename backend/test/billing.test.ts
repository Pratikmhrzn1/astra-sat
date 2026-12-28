import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { database } from '../src/core/db';
import { accountsTable, aiUsageEventsTable, assessmentsTable, mockRunsTable, testEventsTable } from '../src/core/db/schema';
import { settings } from '../src/core/config/env';
import { chatDailyBudget } from '../src/modules/ai';
import { forceBillingForTests, reportCharges } from '../src/modules/billing';
import { allA, api, authed, loadSampleContent, resetWorld, signIn, type Session } from './helpers';

// ── pretend OpenRouter and astra-meta ───────────────────────────────────────
type Reply = { status?: number; content?: string; cost?: number };
let aiReplies: Reply[] = [];
let aiRequests: { max_tokens?: number }[] = [];
let chargesSeen: { events: { id: string; kind: string; feature?: string; costUsd?: number }[] }[] = [];
let ackAll = true;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function fakeFetch(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(typeof input === 'object' && input && 'url' in input ? (input as Request).url : input);
  if (url.includes('openrouter.ai')) {
    aiRequests.push(JSON.parse(String(init?.body)));
    const r = aiReplies.shift() ?? { content: '{"ok":true}', cost: 0.0001 };
    if (r.status && r.status >= 400) return json({ error: { message: 'boom' } }, r.status);
    return json({
      id: 'x',
      object: 'chat.completion',
      created: 1,
      model: 'openai/gpt-4o-mini',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: r.content ?? '{"ok":true}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: r.cost ?? 0.0001 },
    });
  }
  if (url.includes('/api/internal/charges')) {
    const body = JSON.parse(String(init?.body));
    chargesSeen.push(body);
    return json({ acked: ackAll ? body.events.map((e: { id: string }) => e.id) : [] });
  }
  return json({ error: 'unexpected call ' + url }, 500);
}

const original = { ...settings.ai.models, enabled: settings.ai.enabled, apiKey: settings.ai.apiKey };
beforeAll(() => {
  vi.stubGlobal('fetch', fakeFetch);
  Object.assign(settings.ai, { enabled: true, apiKey: 'test-key' });
  Object.assign(settings.ai.models, { feedback: 'openai/gpt-4o-mini', narrative: 'openai/gpt-4o-mini', chat: 'openai/gpt-4o-mini' });
});
afterAll(() => {
  vi.unstubAllGlobals();
  Object.assign(settings.ai, { enabled: original.enabled, apiKey: original.apiKey });
  Object.assign(settings.ai.models, { feedback: original.feedback, narrative: original.narrative, chat: original.chat });
});

let s: Session;
beforeEach(async () => {
  resetWorld();
  aiReplies = [];
  aiRequests = [];
  chargesSeen = [];
  ackAll = true;
  // The narrative (written after a finished set, in the background) is off unless a test asks for it
  Object.assign(settings.ai.models, { narrative: undefined });
  await loadSampleContent();
  s = await signIn();
});

const events = () => database.select().from(testEventsTable);
const aiEvents = () => database.select().from(aiUsageEventsTable);

async function setId(title: string) {
  const sets = (await api().get('/api/student/question-sets').set(authed(s))).body as { id: string; title: string }[];
  return sets.find((x) => x.title === title)!.id;
}

async function openPractice(title: string) {
  const res = await api().post('/api/student/exams').set(authed(s)).send({ setId: await setId(title) });
  expect(res.status).toBe(201);
  return res.body as { exam: { id: string }; questions: { id: string; questionType: string }[] };
}

const submit = (examId: string, answers?: unknown) => api().post(`/api/student/exams/${examId}/submit`).set(authed(s)).send({ answers });

async function questionsOf(examId: string) {
  const res = await api().get(`/api/student/exams/${examId}`).set(authed(s)).expect(200);
  return res.body.questions as { id: string; questionType: string }[];
}

/** Hands a set in with every answer "b" (wrong), so guidance can be asked for. */
const submitWrong = (p: { exam: { id: string }; questions: { id: string }[] }) =>
  submit(p.exam.id, p.questions.map((q) => ({ questionId: q.id, selectedAnswer: 'b' })));

describe('what a practice set costs', () => {
  it('a finished set is charged once', async () => {
    const { exam, questions } = await openPractice('English practice');
    expect(await events()).toHaveLength(0);

    expect((await submit(exam.id, allA(questions))).status).toBe(200);
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'practice_section', refId: exam.id });

    // finishing again changes nothing
    expect((await submit(exam.id)).status).toBe(400);
    expect(await events()).toHaveLength(1);
  });

  it('a set with no answer at all is free', async () => {
    const { exam } = await openPractice('Math practice');
    expect((await submit(exam.id)).status).toBe(200);
    expect(await events()).toHaveLength(0);
  });

  it('a set that is never finished is free', async () => {
    await openPractice('English practice');
    expect(await events()).toHaveLength(0);
  });
});

describe('a submit that fails half way', () => {
  it('changes nothing, and can be sent again', async () => {
    const { exam, questions } = await openPractice('English practice');
    // the charge is the last thing saved: make it fail
    await database.execute(sql`CREATE OR REPLACE FUNCTION zz_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`);
    await database.execute(sql`CREATE TRIGGER zz_fail BEFORE INSERT ON ${testEventsTable} FOR EACH ROW EXECUTE FUNCTION zz_fail()`);
    try {
      expect((await submit(exam.id, allA(questions))).status).toBe(500);
    } finally {
      await database.execute(sql`DROP TRIGGER zz_fail ON ${testEventsTable}`);
      await database.execute(sql`DROP FUNCTION zz_fail()`);
    }
    const [row] = await database.select().from(assessmentsTable).where(eq(assessmentsTable.id, exam.id));
    expect(row).toMatchObject({ status: 'in_progress', score: null });

    expect((await submit(exam.id, allA(questions))).status).toBe(200);
    expect(await events()).toHaveLength(1);
  });

  it('two modules handed in together still finish the mock', async () => {
    const start = await api().post('/api/student/mock-tests').set(authed(s));
    const { mockTest, englishExam, mathExam } = start.body;
    const englishQuestions = await questionsOf(englishExam.id);
    const mathQuestions = await questionsOf(mathExam.id);
    const second = async (examId: string, questions: { id: string; questionType: string }[]) => {
      expect((await submit(examId, allA(questions))).status).toBe(200);
      const next = await api().post(`/api/student/mock-tests/${mockTest.id}/next-module`).set(authed(s)).send({ submittedExamId: examId });
      const id = next.body.m2ExamId as string;
      return { id, questions: await questionsOf(id) };
    };
    const english = await second(englishExam.id, englishQuestions);
    const math = await second(mathExam.id, mathQuestions);
    const both = await Promise.all([submit(english.id, allA(english.questions)), submit(math.id, allA(math.questions))]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const [run] = await database.select().from(mockRunsTable).where(eq(mockRunsTable.id, mockTest.id));
    expect(run!.status).toBe('completed');
  });
});

describe('what a mock costs', () => {
  async function playMock({ finishAll }: { finishAll: boolean }) {
    const start = await api().post('/api/student/mock-tests').set(authed(s));
    expect(start.status).toBe(201);
    const { mockTest, englishExam, mathExam } = start.body;
    const sitModule = async (examId: string) => {
      expect((await submit(examId, allA(await questionsOf(examId)))).status).toBe(200);
    };
    await sitModule(englishExam.id);
    await sitModule(mathExam.id);
    expect(await events()).toHaveLength(1); // the mock is paid for from its first answered module
    if (!finishAll) return mockTest.id as string;
    for (const exam of [englishExam, mathExam]) {
      const next = await api().post(`/api/student/mock-tests/${mockTest.id}/next-module`).set(authed(s)).send({ submittedExamId: exam.id });
      expect(next.status).toBe(200);
      await sitModule(next.body.m2ExamId);
    }
    return mockTest.id as string;
  }

  it('a finished mock is charged once', async () => {
    const id = await playMock({ finishAll: true });
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'mock_exam', refId: id });
    // and none of its four modules was charged as a practice set
    expect(rows.some((r) => r.kind === 'practice_section')).toBe(false);
  });

  it('a mock that is left half way is charged too', async () => {
    const id = await playMock({ finishAll: false });
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'mock_exam', refId: id });
  });

  it('a module handed in empty costs nothing', async () => {
    const start = await api().post('/api/student/mock-tests').set(authed(s)).expect(201);
    await questionsOf(start.body.englishExam.id);
    expect((await submit(start.body.englishExam.id)).status).toBe(200);
    expect(await events()).toHaveLength(0);
  });
});

describe('when the institution is out of balance', () => {
  it('nothing new starts, but everything already done can still be read', async () => {
    const { exam, questions } = await openPractice('English practice');
    await submit(exam.id, allA(questions));
    forceBillingForTests('halted');

    const blocked = await Promise.all([
      api().post('/api/student/exams').set(authed(s)).send({ setId: await setId('English practice') }),
      api().post('/api/student/mock-tests').set(authed(s)),
      api().post('/api/student/exams/topic').set(authed(s)).send({ subject: 'english', skillCode: 'grammar', count: 5 }),
      api().post(`/api/student/exams/${exam.id}/questions/${questions[0]!.id}/confirm`).set(authed(s)).send({ confidence: 'sure' }),
      api().post('/api/student/chat').set(authed(s)).send({ userMessage: 'help', examId: exam.id }),
      api().post('/api/student/mistakes/practice').set(authed(s)).send({}),
      api().post(`/api/student/exams/${exam.id}/narrative/retry`).set(authed(s)),
    ]);
    for (const res of blocked) {
      expect(res.status).toBe(402);
      expect(res.body).toMatchObject({ code: 'BALANCE_INSUFFICIENT' });
    }
    for (const path of [`/exams/${exam.id}/results`, '/exams', '/mistakes', '/mistakes/summary', '/analytics/overview', '/question-sets']) {
      expect((await api().get(`/api/student${path}`).set(authed(s))).status).toBe(200);
    }
    expect((await api().get('/api/auth/status').set(authed(s))).body).toEqual({ billing: 'halted' });
  });

  it('a set already started can still be finished (and is charged)', async () => {
    const { exam, questions } = await openPractice('English practice');
    forceBillingForTests('halted');
    expect((await submit(exam.id, allA(questions))).status).toBe(200);
    expect(await events()).toHaveLength(1);
  });
});

describe('AI calls are written down', () => {
  async function confirm(examQuestions: { exam: { id: string }; questions: { id: string }[] }, index = 0) {
    const answer = { confidence: 'guessed', reasoning: 'I guessed' };
    return api().post(`/api/student/exams/${examQuestions.exam.id}/questions/${examQuestions.questions[index]!.id}/confirm`).set(authed(s)).send(answer);
  }

  it('every feedback call is recorded with its cost, against the student', async () => {
    const practice = await openPractice('English practice');
    await submitWrong(practice);
    aiReplies = [{ cost: 0.0003 }, { cost: 0.0002 }, { cost: 0.0001 }];
    const res = await confirm(practice, 0); // wrong answer on a grammar question: reasoning + grammar + trap
    expect(res.status).toBe(200);
    expect(res.body.isCorrect).toBe(false);

    const rows = await aiEvents();
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((r) => r.status === 'ok' && r.feature === 'feedback' && r.provider === 'openrouter')).toBe(true);
    const [user] = await database.select().from(accountsTable);
    expect(rows.every((r) => r.userId === user!.id)).toBe(true);
    expect(rows.reduce((sum, r) => sum + Number(r.providerCostUsd), 0)).toBeGreaterThan(0);

    // asking again uses the stored answer: no new call, no new charge
    const before = (await aiEvents()).length;
    expect((await confirm(practice, 0)).status).toBe(200);
    expect(await aiEvents()).toHaveLength(before);
  });

  it('a call that fails is kept, and never charged', async () => {
    const practice = await openPractice('English practice');
    await submitWrong(practice);
    aiReplies = Array.from({ length: 40 }, () => ({ status: 500 })); // the SDK retries a few times before giving up
    const res = await confirm(practice, 0);
    expect(res.status).toBe(200); // the verdict is still given
    const rows = await aiEvents();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.status === 'failed' && r.error)).toBe(true);

    await reportCharges();
    expect(chargesSeen.flatMap((c) => c.events).filter((e) => e.kind === 'ai')).toHaveLength(0);
  });

  it('an unreadable answer is retried; both calls are recorded, only the readable one is charged', async () => {
    const practice = await openPractice('Math practice');
    await submitWrong(practice);
    // a Math question with no skill-specific extras: reasoning checkpoint only
    aiReplies = [{ content: 'sorry, no JSON here', cost: 0.0004 }, { content: '{"fine":true}', cost: 0.0004 }];
    const res = await confirm(practice, 1);
    expect(res.status).toBe(200);
    const rows = (await aiEvents()).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(rows.map((r) => r.status)).toEqual(['failed', 'ok']);
    expect(rows.every((r) => Number(r.providerCostUsd) > 0)).toBe(true);
  });

  it('a submitted mock module gets guidance too, for answered questions only, and it is recorded', async () => {
    const start = await api().post('/api/student/mock-tests').set(authed(s)).expect(201);
    const exam = { id: start.body.mathExam.id as string };
    const questions = await questionsOf(exam.id);
    const ask = (i: number) => api().post(`/api/student/exams/${exam.id}/questions/${questions[i]!.id}/confirm`).set(authed(s)).send({ confidence: 'sure' });
    expect((await ask(0)).status).toBe(400); // not handed in yet
    await submit(exam.id, [{ questionId: questions[0]!.id, selectedAnswer: 'b' }]).expect(200);

    expect((await ask(1)).status).toBe(400); // left blank
    expect(await aiEvents()).toHaveLength(0);
    const res = await ask(0);
    expect(res.status).toBe(200);
    expect(res.body.isCorrect).toBe(false);
    expect((await aiEvents()).map((r) => r.feature)).toEqual(['feedback']);

    forceBillingForTests('halted');
    expect((await ask(0)).status).toBe(402);
  });

  it('the tutor answers on a submitted mock module too, about answered questions only', async () => {
    const start = await api().post('/api/student/mock-tests').set(authed(s)).expect(201);
    const exam = { id: start.body.mathExam.id as string };
    const questions = await questionsOf(exam.id);
    const ask = (body: object) => api().post('/api/student/chat').set(authed(s)).send({ userMessage: 'Why?', ...body });
    expect((await ask({ examId: exam.id, questionId: questions[0]!.id })).status).toBe(400); // not handed in yet
    await submit(exam.id, [{ questionId: questions[0]!.id, selectedAnswer: 'b' }]).expect(200);

    expect((await ask({ examId: exam.id, questionId: questions[1]!.id })).status).toBe(400); // left blank
    expect((await ask({ examId: exam.id })).status).toBe(400); // about no question
    expect(await aiEvents()).toHaveLength(0);
    const res = await ask({ examId: exam.id, questionId: questions[0]!.id });
    expect(res.status).toBe(200);
    expect((await aiEvents()).map((r) => r.feature)).toEqual(['chat']);
    // nor by moving an open conversation to a blank question
    expect((await ask({ sessionId: res.body.sessionId, questionId: questions[1]!.id })).status).toBe(400);

    const [user] = await database.select().from(accountsTable);
    chatDailyBudget.consume(user!.id, 50 - 5); // five messages sent above
    expect((await ask({ sessionId: res.body.sessionId })).status).toBe(429);
    forceBillingForTests('halted');
    expect((await ask({ sessionId: res.body.sessionId })).status).toBe(402);
  });

  it('tutor chat is recorded as chat', async () => {
    const practice = await openPractice('Math practice');
    aiReplies = [{ content: 'Think about slopes.', cost: 0.0005 }];
    const res = await api().post('/api/student/chat').set(authed(s)).send({ userMessage: 'How do I start?', examId: practice.exam.id, questionId: practice.questions[0]!.id });
    expect(res.status).toBe(200);
    expect(res.body.assistantMessage).toBe('Think about slopes.');
    expect((await aiEvents()).map((r) => r.feature)).toEqual(['chat']);
  });

  it('a tutor reply has a length limit', async () => {
    const practice = await openPractice('Math practice');
    await api().post('/api/student/chat').set(authed(s)).send({ userMessage: 'How do I start?', examId: practice.exam.id }).expect(200);
    expect(aiRequests.at(-1)!.max_tokens).toBe(500);
  });

  it('a student gets 50 tutor messages a day', async () => {
    const practice = await openPractice('Math practice');
    const send = () => api().post('/api/student/chat').set(authed(s)).send({ userMessage: 'How do I start?', examId: practice.exam.id });
    const [user] = await database.select().from(accountsTable);
    chatDailyBudget.consume(user!.id, 49);
    expect((await send()).status).toBe(200);
    const before = aiRequests.length;
    const res = await send();
    expect(res.status).toBe(429);
    expect(res.body.error).toContain('today');
    expect(aiRequests).toHaveLength(before);
  });

  it('a narrative is written after a finished set, and recorded as narrative', async () => {
    Object.assign(settings.ai.models, { narrative: 'openai/gpt-4o-mini' });
    const practice = await openPractice('English practice');
    aiReplies = [{ content: '{"narrative":"ok"}', cost: 0.0006 }];
    await submit(practice.exam.id, allA(practice.questions));
    await vi.waitFor(async () => expect((await aiEvents()).map((r) => r.feature)).toEqual(['narrative']));
  });

  it('a blank set starts no narrative', async () => {
    Object.assign(settings.ai.models, { narrative: 'openai/gpt-4o-mini' });
    const practice = await openPractice('English practice');
    expect((await submit(practice.exam.id)).status).toBe(200);
    const res = await api().get(`/api/student/exams/${practice.exam.id}/narrative`).set(authed(s));
    expect(res.status).toBe(404);
  });

  it('with no balance the narrative waits instead of spending', async () => {
    Object.assign(settings.ai.models, { narrative: 'openai/gpt-4o-mini' });
    const practice = await openPractice('English practice');
    forceBillingForTests('halted');
    await submit(practice.exam.id, allA(practice.questions));
    await vi.waitFor(async () => {
      const res = await api().get(`/api/student/exams/${practice.exam.id}/narrative`).set(authed(s));
      expect(res.body.status).toBe('failed');
    });
    expect(await aiEvents()).toHaveLength(0);
  });
});

describe('reporting to astra-meta', () => {
  it('sends what was used, once acknowledged never again', async () => {
    const practice = await openPractice('English practice');
    aiReplies = [{ cost: 0.0002 }, { cost: 0.0002 }, { cost: 0.0002 }];
    await submitWrong(practice);
    await api().post(`/api/student/exams/${practice.exam.id}/questions/${practice.questions[0]!.id}/confirm`).set(authed(s)).send({ confidence: 'sure' });
    await vi.waitFor(async () => expect((await aiEvents()).length).toBeGreaterThan(0));

    await reportCharges();
    const sent = chargesSeen.flatMap((c) => c.events);
    expect(sent.filter((e) => e.kind === 'practice_section')).toHaveLength(1);
    expect(sent.filter((e) => e.kind === 'ai').length).toBeGreaterThan(0);
    expect(sent.filter((e) => e.kind === 'ai').every((e) => e.feature && e.costUsd! > 0)).toBe(true);
    expect((await events()).every((e) => e.reportedToMetaAt)).toBe(true);

    chargesSeen = [];
    await reportCharges();
    expect(chargesSeen).toHaveLength(0);
  });

  it('sends at most 100 at a time, which is all meta accepts', async () => {
    const [account] = await database.select().from(accountsTable).where(eq(accountsTable.metaStudentId, s.metaStudentId));
    const row = { userId: account!.id, feature: 'chat', status: 'ok' as const, provider: 'openrouter', model: 'test', providerCostUsd: '0.001' };
    await database.insert(aiUsageEventsTable).values(Array.from({ length: 100 }, () => row));
    await database.insert(testEventsTable).values({ userId: account!.id, kind: 'practice_section', refId: crypto.randomUUID() });
    await reportCharges();
    await reportCharges();
    expect(chargesSeen.map((c) => c.events.length)).toEqual([100, 1]);
    expect(chargesSeen[0]!.events[0]!.kind).toBe('practice_section');
  });

  it('keeps everything and tries again when meta does not acknowledge', async () => {
    const practice = await openPractice('English practice');
    await submit(practice.exam.id, allA(practice.questions));
    ackAll = false;
    await reportCharges();
    expect((await events())[0]!.reportedToMetaAt).toBeNull();
    ackAll = true;
    await reportCharges();
    expect((await events())[0]!.reportedToMetaAt).not.toBeNull();
  });

  it('is not charged twice if the same test is recorded twice', async () => {
    const practice = await openPractice('English practice');
    await submit(practice.exam.id, allA(practice.questions));
    const [exam] = await database.select().from(assessmentsTable).where(eq(assessmentsTable.id, practice.exam.id));
    await database.insert(testEventsTable).values({ userId: exam!.studentId, kind: 'practice_section', refId: exam!.id }).onConflictDoNothing();
    expect(await events()).toHaveLength(1);
    expect(await database.select().from(mockRunsTable)).toHaveLength(0);
  });
});
