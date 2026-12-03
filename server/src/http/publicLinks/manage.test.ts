import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser, signIn } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { createDevice } from '../../../test/devices.ts';
import { FakeClock, RecordingLimiter } from '../../../test/fakes.ts';
import { seedPublicLink } from '../../../test/sharing.ts';
import { appUser, publicLink } from '../../db/schema/index.ts';
import { sha256 } from '../../lib/crypto.ts';
import { PUBLIC_LINK_PER_USER, rateLimitKey } from '../../rateLimit/limiter.ts';
import type { User } from '../auth/middleware.ts';

let t: TestDb;
let clock: FakeClock;
let owner: User;
let auth: string;
let deviceId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  clock = new FakeClock(new Date('2026-12-03T10:00:00Z'));
  owner = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  auth = await bearerFor(owner);
  deviceId = (await createDevice(t.db, owner.id, { name: 'Home' })).id;
});

async function bearerFor(user: User): Promise<string> {
  const { accessToken } = await signIn({ db: t.db, clock, config: testConfig }, user.id);
  return `Bearer ${accessToken}`;
}

const app = (rateLimiter?: RecordingLimiter) =>
  testApp({ db: t.db, clock, ...(rateLimiter ? { rateLimiter } : {}) });

const base = (id = deviceId) => `/api/v1/devices/${id}/public-links`;

const create = (body: object, limiter?: RecordingLimiter) =>
  request(app(limiter)).post(base()).set('Authorization', auth).send(body);

describe('POST public-links', () => {
  test('returns the url once and stores only the hash', async () => {
    const res = await create({
      level: 'PEOPLE',
      label: 'Street',
      expires_in_days: 7,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      level: 'PEOPLE',
      label: 'Street',
      expires_at: '2026-12-10T10:00:00.000Z',
      last_viewed_at: null,
    });
    const match = /^https:\/\/app\.test\/s\/([\w-]{43})$/.exec(res.body.url);
    expect(match).not.toBeNull();
    const [row] = await t.db.select().from(publicLink);
    expect(row?.tokenHash).toEqual(sha256(match![1]!));
  });

  test('rejects a bad body', async () => {
    expect((await create({ level: 'ALL' })).status).toBe(400);
    expect((await create({ level: 'STATE', expires_in_days: 0 })).status).toBe(400);
  });

  test('needs a verified owner', async () => {
    await t.db.update(appUser).set({ emailVerifiedAt: null }).where(eq(appUser.id, owner.id));
    const res = await create({ level: 'STATE' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('not_verified');
  });

  test('is rate limited per user', async () => {
    const limiter = new RecordingLimiter();
    expect((await create({ level: 'STATE' }, limiter)).status).toBe(201);
    expect(limiter.hits).toContainEqual({
      key: rateLimitKey('public-link', 'user', owner.id),
      rule: PUBLIC_LINK_PER_USER,
    });
    limiter.allow = false;
    expect((await create({ level: 'STATE' }, limiter)).status).toBe(429);
  });
});

describe('GET public-links', () => {
  test('lists oldest first, with expired links and no url', async () => {
    const newer = await seedPublicLink(t.db, {
      deviceId,
      createdAt: new Date('2026-12-02T10:00:00Z'),
    });
    const older = await seedPublicLink(t.db, {
      deviceId,
      createdAt: new Date('2026-12-01T10:00:00Z'),
      expiresAt: new Date('2026-12-02T00:00:00Z'),
    });
    const res = await request(app()).get(base()).set('Authorization', auth);
    expect(res.status).toBe(200);
    expect(res.body.items.map((l: { id: string }) => l.id)).toEqual([older.id, newer.id]);
    expect(res.body.items[0]).not.toHaveProperty('url');
  });
});

describe('PATCH public-links/:linkId', () => {
  test('changes level and label', async () => {
    const { id } = await seedPublicLink(t.db, { deviceId, label: 'Old' });
    const res = await request(app())
      .patch(`${base()}/${id}`)
      .set('Authorization', auth)
      .send({ level: 'PEOPLE', label: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, level: 'PEOPLE', label: null });
  });

  test('cannot change the expiry', async () => {
    const { id } = await seedPublicLink(t.db, { deviceId });
    const res = await request(app())
      .patch(`${base()}/${id}`)
      .set('Authorization', auth)
      .send({ expires_in_days: 1 });
    expect(res.status).toBe(400);
  });

  test('is 404 for a link of another device', async () => {
    const other = await createDevice(t.db, owner.id, { name: 'Cottage' });
    const { id } = await seedPublicLink(t.db, { deviceId: other.id });
    const res = await request(app())
      .patch(`${base()}/${id}`)
      .set('Authorization', auth)
      .send({ level: 'STATE' });
    expect(res.status).toBe(404);
  });
});

describe('DELETE public-links/:linkId', () => {
  test('revokes, then is 404', async () => {
    const { id } = await seedPublicLink(t.db, { deviceId });
    const first = await request(app()).delete(`${base()}/${id}`).set('Authorization', auth);
    expect(first.status).toBe(204);
    const second = await request(app()).delete(`${base()}/${id}`).set('Authorization', auth);
    expect(second.status).toBe(404);
  });

  test('is 404 for a link of another device', async () => {
    const other = await createDevice(t.db, owner.id, { name: 'Cottage' });
    const { id } = await seedPublicLink(t.db, { deviceId: other.id });
    const res = await request(app()).delete(`${base()}/${id}`).set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(await t.db.select().from(publicLink)).toHaveLength(1);
  });
});
