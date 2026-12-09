import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { apiRoutes } from '../src/api.router';
import { buildApp } from '../src/core/http/app';
import { settings } from '../src/core/config/env';
import { importRoutes } from '../src/modules/import';
import { importContent } from '../src/modules/import/import.service';
import { clearMetaCache } from '../src/modules/auth/meta';
import { forceBillingForTests } from '../src/modules/billing';

/** The real app, minus migrations and `listen` (see core/http/app.ts). */
export const app = buildApp(apiRoutes, importRoutes);
export const api = () => request(app);

export const FETCH = { 'X-Requested-With': 'fetch' };
export const IMPORT_KEY = settings.importApiKey!;

export interface LaunchOptions {
  sub?: string;
  jti?: string;
  name?: string;
  email?: string;
  ends?: string | null;
  org?: { id?: string; slug?: string; name?: string; logoUrl?: string | null };
  audience?: string;
  privateKey?: string;
  expiresIn?: number;
}

/** What astra-meta signs when a student opens SAT. Tests play the part of meta. */
export function launchToken(o: LaunchOptions = {}): string {
  const claims = {
    name: o.name ?? 'Test Student',
    email: o.email ?? 'student@example.test',
    ends: o.ends ?? null,
    org: { id: randomUUID(), slug: 'demo', name: 'Demo School', logoUrl: null, ...o.org },
  };
  return jwt.sign(claims, o.privateKey ?? process.env.TEST_META_PRIVATE_KEY!, {
    algorithm: 'RS256',
    issuer: 'astra-meta',
    audience: o.audience ?? 'sat',
    subject: o.sub ?? randomUUID(),
    jwtid: o.jti ?? randomUUID(),
    expiresIn: o.expiresIn ?? 60,
  });
}

export interface Session {
  accessToken: string;
  cookie: string;
  user: { id: string; name: string; email: string };
  metaStudentId: string;
}

export const refreshCookie = (setCookie: string | string[] | undefined): string => {
  const all = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const c = all.find((x) => x.startsWith('sat_refresh='));
  if (!c) throw new Error('response did not set a refresh cookie');
  return c.split(';')[0]!;
};

/** A student who has opened SAT from meta. */
export async function signIn(o: LaunchOptions = {}): Promise<Session> {
  const sub = o.sub ?? randomUUID();
  const res = await api().post('/api/auth/launch').set(FETCH).send({ token: launchToken({ ...o, sub }) });
  if (res.status !== 200) throw new Error(`launch failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { accessToken: res.body.accessToken, cookie: refreshCookie(res.headers['set-cookie']), user: res.body.user, metaStudentId: sub };
}

export const authed = (s: Session) => ({ Authorization: `Bearer ${s.accessToken}`, ...FETCH });

/** A small valid astra-sat file: one English set (passage + 3 questions) and one Math set (3 questions). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sampleFile(extra: Record<string, unknown> = {}): any {
  const mc = (n: number, skillCode: string | null = null, extraQ: Record<string, unknown> = {}) => ({
    passageIndex: null,
    questionType: 'multiple_choice',
    questionText: `Question ${n}?`,
    optionA: 'A answer',
    optionB: 'B answer',
    optionC: 'C answer',
    optionD: 'D answer',
    correctAnswer: 'a',
    explanation: 'Because.',
    skillCode,
    difficulty: 'easy',
    ...extraQ,
  });
  return {
    format: 'astra-sat',
    version: 1,
    sets: [
      {
        title: 'English practice',
        subject: 'english',
        difficulty: 'medium',
        status: 'published',
        passages: [{ title: '', passageText: 'A short passage.' }],
        questions: [mc(1, 'grammar', { passageIndex: 0 }), mc(2, 'transitions', { passageIndex: 0 }), mc(3, 'inference', { passageIndex: 0 })],
      },
      {
        title: 'Math practice',
        subject: 'math',
        difficulty: 'medium',
        status: 'published',
        passages: [],
        questions: [
          mc(4, 'algebra'),
          mc(5, 'algebra'),
          { ...mc(6, 'advanced_math'), questionType: 'student_produced_response', optionA: null, optionB: null, optionC: null, optionD: null, correctAnswer: null, correctAnswerText: '12' },
        ],
      },
      // The adaptive mock needs a harder and an easier set per subject for Module 2
      { title: 'English hard', subject: 'english', difficulty: 'hard', status: 'published', passages: [], questions: [mc(7, 'grammar'), mc(8, 'grammar')] },
      { title: 'English low', subject: 'english', difficulty: 'low', status: 'published', passages: [], questions: [mc(9, 'grammar'), mc(10, 'grammar')] },
      { title: 'Math hard', subject: 'math', difficulty: 'hard', status: 'published', passages: [], questions: [mc(11, 'algebra'), mc(12, 'algebra')] },
      { title: 'Math low', subject: 'math', difficulty: 'low', status: 'published', passages: [], questions: [mc(13, 'algebra'), mc(14, 'algebra')] },
    ],
    ...extra,
  };
}

export async function loadSampleContent() {
  const report = await importContent(sampleFile(), { dryRun: false });
  if (report.problems.length) throw new Error(report.problems.join('; '));
  return report;
}

/** Fresh state for each test that cares about the wallet or meta answers. */
export function resetWorld() {
  clearMetaCache();
  forceBillingForTests('ok');
}

/** Answers (all "a") for the questions of an exam, to send with a submit. */
export const allA = (questions: { id: string; questionType: string }[]) =>
  questions.map((q) => (q.questionType === 'multiple_choice' ? { questionId: q.id, selectedAnswer: 'a' as const } : { questionId: q.id, selectedAnswerText: '12' }));
