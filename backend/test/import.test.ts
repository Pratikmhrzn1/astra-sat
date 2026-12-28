import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { database } from '../src/core/db';
import { questionSetsTable, questionsTable } from '../src/core/db/schema';
import { settings } from '../src/core/config/env';
import { api, authed, IMPORT_KEY, resetWorld, sampleFile, signIn } from './helpers';

const post = (body: unknown, query = '') => api().post(`/api/import/content${query}`).set('X-Import-Key', IMPORT_KEY).send(body as object);

beforeEach(resetWorld);

describe('loading questions from astra-editor', () => {
  it('stores sets, passages and questions, and says what it did', async () => {
    const res = await post(sampleFile());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ created: 6, updated: 0, unchanged: 0, problems: [], sets: { published: 6, draft: 0, archived: 0 } });

    const sets = await database.select().from(questionSetsTable);
    expect(sets).toHaveLength(6);
    const english = sets.find((s) => s.title === 'English practice')!;
    const questions = await database.select().from(questionsTable).where(eq(questionsTable.setId, english.id)).orderBy(questionsTable.orderIndex);
    expect(questions.map((q) => q.questionText)).toEqual(['Question 1?', 'Question 2?', 'Question 3?']);
    expect(questions[0]).toMatchObject({ skillCode: 'grammar', correctAnswer: 'a' });
    expect(questions[0]!.passageId).not.toBeNull();
  });

  it('loading the same file again changes nothing', async () => {
    await post(sampleFile());
    const again = await post(sampleFile());
    expect(again.body.data).toMatchObject({ created: 0, updated: 0, unchanged: 6 });
    expect(await database.select().from(questionsTable)).toHaveLength(14);
  });

  it('a corrected question is updated in place, a removed one is retired', async () => {
    await post(sampleFile());
    const file = sampleFile();
    file.sets[0]!.questions[0]!.questionText = 'Corrected question 1?';
    file.sets[0]!.questions.pop();
    const res = await post(file);
    expect(res.body.data).toMatchObject({ created: 0, updated: 1, unchanged: 5 });

    const rows = await database.select().from(questionsTable);
    expect(rows.find((q) => q.questionText === 'Corrected question 1?')).toBeTruthy();
    const retired = await database.select().from(questionsTable).where(isNotNull(questionsTable.retiredAt));
    expect(retired.map((q) => q.questionText)).toEqual(['Question 3?']);
  });

  it('a dry run checks and counts but saves nothing', async () => {
    const res = await post(sampleFile(), '?dryRun=1');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ dryRun: true, created: 6 });
    expect(await database.select().from(questionSetsTable)).toHaveLength(0);
  });

  it('draft and archived sets are stored but students never see them', async () => {
    const file = sampleFile();
    file.sets[0]!.status = 'draft';
    file.sets[1]!.status = 'archived';
    const res = await post(file);
    expect(res.body.data.sets).toEqual({ published: 4, draft: 1, archived: 1 });

    const s = await signIn();
    const catalogue = (await api().get('/api/student/question-sets').set(authed(s))).body as { title: string }[];
    expect(catalogue.map((c) => c.title)).not.toContain('English practice');
    expect(catalogue.map((c) => c.title)).not.toContain('Math practice');
    expect((await database.select().from(questionSetsTable)).find((x) => x.title === 'Math practice')!.archivedAt).not.toBeNull();

    // publishing it later makes it appear
    file.sets[0]!.status = 'published';
    await post(file);
    const after = (await api().get('/api/student/question-sets').set(authed(s))).body as { title: string }[];
    expect(after.map((c) => c.title)).toContain('English practice');
  });

  it('the live-exam flag is ignored', async () => {
    const file = sampleFile();
    (file.sets[0] as Record<string, unknown>).isLiveExam = true;
    expect((await post(file)).status).toBe(201);
    const s = await signIn();
    const catalogue = (await api().get('/api/student/question-sets').set(authed(s))).body as { title: string }[];
    expect(catalogue.map((c) => c.title)).toContain('English practice');
  });

  it('says every problem at once and saves nothing', async () => {
    const file = sampleFile();
    file.sets[0]!.questions[0]!.optionC = null;
    file.sets[0]!.questions[1]!.skillCode = 'made_up';
    file.sets[1]!.questions[0]!.passageIndex = 3;
    const res = await post(file);
    expect(res.body.data.problems).toHaveLength(3);
    expect(res.body.data.problems.join(' ')).toContain('Set “English practice” → Question 1');
    expect(await database.select().from(questionSetsTable)).toHaveLength(0);
  });

  it('refuses a file that is not an astra-sat file', async () => {
    expect((await post({ format: 'astra-pte', version: 1, sets: [] })).status).toBe(400);
    expect((await post({ nope: true })).status).toBe(400);
  });

  it('is closed to everyone without the key', async () => {
    expect((await api().post('/api/import/content').send(sampleFile())).status).toBe(401);
    expect((await api().post('/api/import/content').set('X-Import-Key', 'wrong').send(sampleFile())).status).toBe(401);
    const s = await signIn();
    expect((await api().post('/api/import/content').set(authed(s)).send(sampleFile())).status).toBe(401);
  });
});

describe('sets taken back in the editor', () => {
  const titles = async (s: Awaited<ReturnType<typeof signIn>>) =>
    ((await api().get('/api/student/question-sets').set(authed(s))).body as { title: string }[]).map((c) => c.title);

  /** The file the editor sends when "English practice" is no longer published. */
  async function withoutEnglish() {
    const id = (await database.select().from(questionSetsTable)).find((x) => x.title === 'English practice')!.id;
    const file = sampleFile();
    file.sets.shift();
    return { id, body: { ...file, unpublished: [id, randomUUID()] } };
  }

  /** The same sets with their ids, so they can be sent again. */
  async function publishedFile() {
    await post(sampleFile());
    const s = await signIn();
    return { s, ...(await withoutEnglish()) };
  }

  it('are hidden from students, and come back when published again', async () => {
    const { s, id, body } = await publishedFile();
    expect((await post(body, '?dryRun=1')).status).toBe(200);
    expect(await titles(s)).toContain('English practice');

    const res = await post(body);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ updated: 1, problems: [] });
    expect(await titles(s)).not.toContain('English practice');
    await api().post('/api/student/exams').set(authed(s)).send({ setId: id }).expect(404);
    await api().post('/api/student/exams/topic').set(authed(s)).send({ subject: 'english', skillCode: 'inference', count: 5 }).expect(400);

    await post(sampleFile());
    expect(await titles(s)).toContain('English practice');
  });

  it('can be sent with no published set at all', async () => {
    const { s, id } = await publishedFile();
    const res = await post({ format: 'astra-sat', version: 1, sets: [], unpublished: [id] });
    expect(res.status).toBe(201);
    expect(await titles(s)).not.toContain('English practice');
  });

  it('leave an exam already started working, and drop out of the mistake bank', async () => {
    const { s, id, body } = await publishedFile();
    const open = (await api().post('/api/student/exams').set(authed(s)).send({ setId: id }).expect(201)).body;
    const done = (await api().post('/api/student/exams').set(authed(s)).send({ setId: id }).expect(201)).body;
    const wrong = [{ questionId: done.questions[0].id, selectedAnswer: 'b' }];
    await api().post(`/api/student/exams/${done.exam.id}/submit`).set(authed(s)).send({ answers: wrong }).expect(200);

    await post(body);
    await api().get(`/api/student/exams/${open.exam.id}`).set(authed(s)).expect(200);
    await api().post(`/api/student/exams/${open.exam.id}/submit`).set(authed(s)).send({ answers: wrong }).expect(200);
    await api().get(`/api/student/exams/${done.exam.id}/results`).set(authed(s)).expect(200);
    expect((await api().get('/api/student/mistakes').set(authed(s))).body).toEqual([]);
    expect((await api().get('/api/student/mistakes/summary').set(authed(s))).body).toEqual([]);
    await api().post('/api/student/mistakes/practice').set(authed(s)).send({}).expect(400);
  });
});

describe('question pictures', () => {
  const upload = (key: string, body = Buffer.from('png-bytes')) =>
    api().put(`/api/import/media?key=${encodeURIComponent(key)}`).set('X-Import-Key', IMPORT_KEY).set('Content-Type', 'application/octet-stream').send(body);

  it('a picture goes into the uploads folder and the question points at it', async () => {
    const res = await upload('math/graph-1.png');
    expect(res.status).toBe(201);
    expect(res.body.data.url).toBe('/uploads/questions/math/graph-1.png');
    expect(fs.readFileSync(path.join(settings.uploads.dir, 'questions', 'math', 'graph-1.png'), 'utf8')).toBe('png-bytes');

    const file = sampleFile();
    file.sets[1]!.questions[0]!.imageUrl = 'math/graph-1.png' as never;
    (file.sets[1]!.questions[1]! as Record<string, unknown>).imageUrl = 'https://example.test/pic.png';
    await post(file);
    const rows = await database.select().from(questionsTable).where(and(isNotNull(questionsTable.imageUrl)));
    expect(rows.map((r) => r.imageUrl).sort()).toEqual(['/uploads/questions/math/graph-1.png', 'https://example.test/pic.png']);

    // students are served the picture
    expect((await api().get('/uploads/questions/math/graph-1.png')).status).toBe(200);
  });

  it('refuses names that could reach outside the pictures folder', async () => {
    for (const key of ['../secret.png', 'a/../../b.png', 'a//b.png', 'bad name$.png', '']) {
      expect((await upload(key)).status, key).toBe(400);
    }
  });

  it('needs the key and a body', async () => {
    expect((await api().put('/api/import/media?key=a.png').send(Buffer.from('x'))).status).toBe(401);
    expect((await upload('empty.png', Buffer.alloc(0))).status).toBe(400);
  });
});
