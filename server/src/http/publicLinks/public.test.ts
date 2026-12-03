import type { PublicLinkLevel } from '@elec/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser, signIn } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { pairDevice } from '../../../test/devices.ts';
import { FakeClock, RecordingLimiter } from '../../../test/fakes.ts';
import { addViewer, seedPublicLink } from '../../../test/sharing.ts';
import {
  appUser,
  device,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
  publicLink,
} from '../../db/schema/index.ts';
import { versionCode } from '../../firmware/releases.ts';
import { PUBLIC_PER_IP, rateLimitKey } from '../../rateLimit/limiter.ts';
import type { User } from '../auth/middleware.ts';

const T = new Date('2026-12-03T10:00:00Z');
const minutes = (m: number) => new Date(T.getTime() + m * 60_000);
const OWNER_EMAIL = 'john@example.com';
const OWNER_PHONE = '+380501234567';
const VIEWER_EMAIL = 'johnny@example.com';
const VIEWER_PHONE = '+380671234567';

let t: TestDb;
let clock: FakeClock;
let owner: User;
let deviceId: string;
let outageIds: { newest: string; middle: string; oldest: string };

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  clock = new FakeClock(T);
  owner = await createUser(t.db, { email: OWNER_EMAIL, phone: OWNER_PHONE, name: 'John' });
  const viewer = await createUser(t.db, {
    email: VIEWER_EMAIL,
    phone: VIEWER_PHONE,
    name: 'Johnny',
  });
  deviceId = (
    await pairDevice(t.db, owner.id, {
      name: 'Home',
      state: 'ONLINE',
      stateSince: minutes(-110),
      lastSeenAt: minutes(-1),
      offlineAt: minutes(2),
    })
  ).device.id;
  await addViewer(t.db, deviceId, viewer.id);
  const [release] = await t.db
    .insert(firmwareRelease)
    .values({
      version: '2.2.0',
      versionCode: versionCode('2.2.0'),
      sizeBytes: 100,
      sha256: Buffer.alloc(32),
      signature: Buffer.from([1]),
      imagePath: '2.2.0',
    })
    .returning();
  const [attempt] = await t.db
    .insert(firmwareUpdateAttempt)
    .values({ deviceId, releaseId: release!.id })
    .returning();
  const closed = { type: 'OUTAGE' as const, cause: 'POWER' as const, kind: 'SHORT' as const };
  const rows = await t.db
    .insert(outage)
    .values([
      { deviceId, ...closed, startedAt: minutes(-300), endedAt: minutes(-290) },
      {
        deviceId,
        ...closed,
        cause: 'NETWORK',
        startedAt: minutes(-200),
        endedAt: minutes(-195),
        otaAttemptId: attempt!.id,
      },
      { deviceId, ...closed, startedAt: minutes(-120), endedAt: minutes(-110) },
    ])
    .returning({ id: outage.id });
  outageIds = { oldest: rows[0]!.id, middle: rows[1]!.id, newest: rows[2]!.id };
});

const app = (rateLimiter?: RecordingLimiter) =>
  testApp({
    db: t.db,
    clock,
    ...(rateLimiter ? { rateLimiter } : {}),
    routes: (a) => a.get('/test/ip', (req, res) => res.send(req.ip)),
  });

const link = (o: { level?: PublicLinkLevel; label?: string | null; expiresAt?: Date } = {}) =>
  seedPublicLink(t.db, { deviceId, level: 'STATE', ...o });

const status = (token: string, limiter?: RecordingLimiter) =>
  request(app(limiter)).get(`/api/v1/public/${token}`);

const outages = (token: string, query = '', limiter?: RecordingLimiter) =>
  request(app(limiter)).get(`/api/v1/public/${token}/outages${query}`);

async function lastViewedAt(id: string): Promise<Date | null> {
  const [row] = await t.db.select().from(publicLink).where(eq(publicLink.id, id));
  return row!.lastViewedAt;
}

describe('GET /api/v1/public/:token', () => {
  test('returns the state at level STATE with no-store and noindex', async () => {
    const { token } = await link();
    const res = await status(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      name: 'Home',
      level: 'STATE',
      state: 'ONLINE',
      state_since: minutes(-110).toISOString(),
      last_seen_at: minutes(-1).toISOString(),
      open_outage: null,
      people: null,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });

  test('shows the label instead of the device name', async () => {
    const { token } = await link({ label: 'Dacha' });
    expect((await status(token)).body.name).toBe('Dacha');
  });

  test('lists people by name and role only at level PEOPLE', async () => {
    const { token } = await link({ level: 'PEOPLE' });
    const res = await status(token);
    expect(res.status).toBe(200);
    expect(res.body.people).toEqual([
      { name: 'John', role: 'OWNER' },
      { name: 'Johnny', role: 'VIEWER' },
    ]);
    for (const person of res.body.people) {
      expect(Object.keys(person).toSorted()).toEqual(['name', 'role']);
    }
    const text = JSON.stringify(res.body);
    for (const secret of [OWNER_EMAIL, OWNER_PHONE, VIEWER_EMAIL, VIEWER_PHONE, deviceId]) {
      expect(text).not.toContain(secret);
    }
  });

  test('shows an open outage without ota_attempt_id', async () => {
    await t.db
      .update(device)
      .set({ state: 'OFFLINE', offlineAt: null })
      .where(eq(device.id, deviceId));
    const [open] = await t.db
      .insert(outage)
      .values({ deviceId, type: 'OUTAGE', startedAt: minutes(-5) })
      .returning({ id: outage.id });
    const { token } = await link({ level: 'HISTORY' });
    const res = await status(token);
    expect(res.body.open_outage).toEqual({
      id: open!.id,
      type: 'OUTAGE',
      started_at: minutes(-5).toISOString(),
      ended_at: null,
      duration_s: null,
      cause: null,
      kind: null,
    });
  });

  test('sets last_viewed_at at most every 5 minutes', async () => {
    const { id, token } = await link();
    expect(await lastViewedAt(id)).toBeNull();
    expect((await status(token)).status).toBe(200);
    expect(await lastViewedAt(id)).toEqual(T);
    clock.advance(4 * 60_000);
    await status(token);
    expect(await lastViewedAt(id)).toEqual(T);
    clock.set(minutes(5));
    await status(token);
    expect(await lastViewedAt(id)).toEqual(minutes(5));
  });
});

describe('GET /api/v1/public/:token/outages', () => {
  test('returns outages newest first without ota_attempt_id', async () => {
    const { token } = await link({ level: 'HISTORY' });
    const res = await outages(token);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.body.items.map((o: { id: string }) => o.id)).toEqual([
      outageIds.newest,
      outageIds.middle,
      outageIds.oldest,
    ]);
    for (const item of res.body.items) expect(item).not.toHaveProperty('ota_attempt_id');
    expect(res.body.next_cursor).toBeNull();
  });

  test('pages with a cursor', async () => {
    const { token } = await link({ level: 'PEOPLE' });
    const first = await outages(token, '?limit=1');
    expect(first.body.items.map((o: { id: string }) => o.id)).toEqual([outageIds.newest]);
    expect(first.body.next_cursor).toEqual(expect.any(String));
    const second = await outages(token, `?limit=1&cursor=${first.body.next_cursor}`);
    expect(second.body.items.map((o: { id: string }) => o.id)).toEqual([outageIds.middle]);
  });

  test('rejects a bad cursor', async () => {
    const { token } = await link({ level: 'HISTORY' });
    const res = await outages(token, '?cursor=bad');
    expect(res.status).toBe(400);
  });

  test('is forbidden at level STATE, also after lowering the level', async () => {
    const state = await link();
    const res = await outages(state.token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');

    const history = await link({ level: 'HISTORY' });
    expect((await outages(history.token)).status).toBe(200);
    const { accessToken } = await signIn({ db: t.db, clock, config: testConfig }, owner.id);
    const patch = await request(app())
      .patch(`/api/v1/devices/${deviceId}/public-links/${history.id}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ level: 'STATE' });
    expect(patch.status).toBe(200);
    expect((await outages(history.token)).status).toBe(403);
  });

  test('never changes last_viewed_at', async () => {
    const { id, token } = await link({ level: 'HISTORY' });
    expect((await outages(token)).status).toBe(200);
    expect(await lastViewedAt(id)).toBeNull();
  });
});

async function errors(token: string): Promise<Array<[number, string]>> {
  const responses = [await status(token), await outages(token)];
  return responses.map((res) => [res.status, res.body.error?.code]);
}

const GONE = [
  [410, 'expired'],
  [410, 'expired'],
];

describe('gone links', () => {
  test('an unknown token', async () => {
    expect(await errors('A'.repeat(43))).toEqual(GONE);
  });

  test('a gone link is never cached or indexed', async () => {
    const res = await status('A'.repeat(43));
    expect(res.status).toBe(410);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex');
  });

  test('a deleted link', async () => {
    const { id, token } = await link({ level: 'HISTORY' });
    await t.db.delete(publicLink).where(eq(publicLink.id, id));
    expect(await errors(token)).toEqual(GONE);
  });

  test('a deleted device', async () => {
    const { token } = await link({ level: 'HISTORY' });
    await t.db.delete(device).where(eq(device.id, deviceId));
    expect(await errors(token)).toEqual(GONE);
  });

  test('expires exactly at expires_at', async () => {
    const { token } = await link({ level: 'HISTORY', expiresAt: minutes(60) });
    clock.set(new Date(minutes(60).getTime() - 1));
    expect((await status(token)).status).toBe(200);
    expect((await outages(token)).status).toBe(200);
    clock.set(minutes(60));
    expect(await errors(token)).toEqual(GONE);
  });
});

describe('rate limit', () => {
  test('both endpoints share the per-IP rule', async () => {
    const { token } = await link({ level: 'HISTORY' });
    const ip = (await request(app()).get('/test/ip')).text;
    const expected = { key: rateLimitKey('public', 'ip', ip), rule: PUBLIC_PER_IP };

    const statusLimiter = new RecordingLimiter();
    expect((await status(token, statusLimiter)).status).toBe(200);
    expect(statusLimiter.hits).toEqual([expected]);

    const outagesLimiter = new RecordingLimiter();
    expect((await outages(token, '', outagesLimiter)).status).toBe(200);
    expect(outagesLimiter.hits).toEqual([expected]);

    const denying = new RecordingLimiter();
    denying.allow = false;
    for (const res of [await status(token, denying), await outages(token, '', denying)]) {
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe('30');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-robots-tag']).toBe('noindex');
    }
  });
});
