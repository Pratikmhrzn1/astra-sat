import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { eq, isNotNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { database } from '../src/core/db';
import { accountsTable, refreshTokensTable } from '../src/core/db/schema';
import { api, authed, FETCH, launchToken, refreshCookie, resetWorld, signIn } from './helpers';

const metaAnswer = (body: unknown, ok = true) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body } as Response);

beforeEach(resetWorld);
afterEach(() => vi.restoreAllMocks());

describe('launch from astra-meta', () => {
  it('makes the student, starts a session and lets them in', async () => {
    const s = await signIn({ name: 'Asha Rai', email: 'asha@example.test', org: { slug: 'everest', name: 'Everest Academy' }, ends: '2099-01-01T00:00:00.000Z' });
    expect(s.user).toMatchObject({ name: 'Asha Rai', role: 'student', institution: { name: 'Everest Academy', slug: 'everest' } });

    const me = await api().get('/api/auth/me').set(authed(s));
    expect(me.status).toBe(200);
    expect(me.body.email).toBe('asha@example.test');
    expect(await database.select().from(accountsTable)).toHaveLength(1);
  });

  it('opening again from meta updates the same student', async () => {
    const sub = randomUUID();
    await signIn({ sub, name: 'Old Name' });
    await signIn({ sub, name: 'New Name' });
    const rows = await database.select().from(accountsTable);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('New Name');
  });

  it('works once: the same link used again is refused', async () => {
    const token = launchToken();
    expect((await api().post('/api/auth/launch').set(FETCH).send({ token })).status).toBe(200);
    const again = await api().post('/api/auth/launch').set(FETCH).send({ token });
    expect(again.status).toBe(401);
    expect(again.body.error).toMatch(/already used/);
  });

  it('refuses a forged link, another platform’s link and an expired one', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    for (const token of [launchToken({ privateKey: other }), launchToken({ audience: 'toefl' }), launchToken({ expiresIn: -10 }), 'x'.repeat(40)]) {
      expect((await api().post('/api/auth/launch').set(FETCH).send({ token })).status).toBe(401);
    }
    expect(await database.select().from(accountsTable)).toHaveLength(0);
  });

  it('signs out whoever used this browser before, even when the new link fails', async () => {
    const first = await signIn();
    metaAnswer({ allowed: true, reason: 'ok' });
    const res = await api().post('/api/auth/launch').set(FETCH).set('Cookie', first.cookie).send({ token: 'x'.repeat(40) });
    expect(res.status).toBe(401);
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', first.cookie)).status).toBe(401);
  });

  it('needs the fetch header, and the API needs a session', async () => {
    expect((await api().post('/api/auth/launch').send({ token: launchToken() })).status).toBe(403);
    expect((await api().get('/api/student/exams')).status).toBe(401);
    expect((await api().get('/api/auth/me').set('Authorization', 'Bearer nonsense')).status).toBe(401);
  });
});

describe('renewing a session', () => {
  it('rotates the refresh token and asks meta first', async () => {
    const s = await signIn();
    const spy = metaAnswer({
      allowed: true,
      reason: 'ok',
      student: { id: s.metaStudentId, name: 'Renamed', email: 'student@example.test' },
      organization: { id: randomUUID(), slug: 'demo', name: 'Demo School', logoUrl: null },
      accessEndsAt: null,
      billing: 'ok',
    });
    const res = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie);
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Renamed');
    expect(refreshCookie(res.headers['set-cookie'])).not.toBe(s.cookie);
    expect(String(spy.mock.calls[0]![0])).toContain(`/api/internal/students/${s.metaStudentId}`);
  });

  it('stops a student meta no longer allows, and the login is over', async () => {
    const s = await signIn();
    metaAnswer({ allowed: false, reason: 'disabled' });
    const res = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/switched off/);
    vi.restoreAllMocks();
    resetWorld();
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie)).status).toBe(401);
  });

  it('ends a session started before the password was changed, and only that', async () => {
    const answer = (changed: number) =>
      metaAnswer({
        allowed: true,
        reason: 'ok',
        student: { id: randomUUID(), name: 'Asha', email: 'asha@example.test' },
        organization: { id: randomUUID(), slug: 'demo', name: 'Demo', logoUrl: null },
        passwordChangedAt: new Date(changed).toISOString(),
      });
    const before = await signIn();
    answer(Date.now() - 60_000);
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', before.cookie)).status).toBe(200);
    const after = await signIn();
    answer(Date.now() + 5_000);
    const res = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', after.cookie);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/password was changed/);
  });

  it('carries on for a while when meta cannot be reached', async () => {
    const s = await signIn();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie)).status).toBe(200);
  });

  it('503 when meta is out of reach for longer than the grace period', async () => {
    const s = await signIn();
    await database.update(accountsTable).set({ metaCheckedAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(accountsTable.metaStudentId, s.metaStudentId));
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const res = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie);
    expect(res.status).toBe(503);
    // a passing fault must not throw the login cookie away
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('a rotated token used again after the grace window ends the whole login', async () => {
    const s = await signIn();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const first = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie);
    expect(first.status).toBe(200);
    const newest = refreshCookie(first.headers['set-cookie']);

    // within seconds: a benign race (two tabs), refused but the login survives
    const second = await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie);
    expect(second.status).toBe(409);
    expect(second.headers['set-cookie']).toBeUndefined();
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', newest)).status).toBe(200);

    // long after: someone copied it, so every token of this login is revoked
    await database.update(refreshTokensTable).set({ revokedAt: new Date(Date.now() - 120_000) }).where(isNotNull(refreshTokensTable.replacedById));
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie)).status).toBe(401);
    const rows = await database.select().from(refreshTokensTable);
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
  });

  it('sign-out ends the login', async () => {
    const s = await signIn();
    expect((await api().post('/api/auth/logout').set(FETCH).set('Cookie', s.cookie)).status).toBe(204);
    expect((await api().post('/api/auth/refresh').set(FETCH).set('Cookie', s.cookie)).status).toBe(401);
  });

  it('a session never lasts past the day access ends', async () => {
    const ends = new Date(Date.now() + 2 * 86_400_000);
    await signIn({ ends: ends.toISOString() });
    const [row] = await database.select().from(refreshTokensTable);
    expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(ends.getTime());
  });
});
