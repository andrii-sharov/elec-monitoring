import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { testApp } from '../../../test/app.ts';
import { createUser } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { pairDevice } from '../../../test/devices.ts';
import { FakeClock } from '../../../test/fakes.ts';
import { appUser, device } from '../../db/schema/index.ts';
import { createPgRateLimiter } from '../../rateLimit/limiter.ts';

let t: TestDb;
let clock: FakeClock;
let token: string;
let deviceId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  clock = new FakeClock(new Date('2026-11-21T16:42:00Z'));
  const user = await createUser(t.db);
  const paired = await pairDevice(t.db, user.id, {
    pingIntervalS: 20,
    previousPingIntervalS: 40,
    settingsVersion: 2,
    appliedSettingsVersion: 1,
  });
  token = paired.token;
  deviceId = paired.device.id;
});

const app = (overrides: Parameters<typeof testApp>[0] = {}) =>
  testApp({ db: t.db, clock, ...overrides });

const get = (bearer = token) =>
  request(app()).get('/api/v1/device/settings').set('Authorization', `Bearer ${bearer}`);

const applied = (body: object) =>
  request(app())
    .post('/api/v1/device/settings/applied')
    .set('Authorization', `Bearer ${token}`)
    .send(body);

test('GET returns the version and ping interval', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ version: 2, ping_interval_s: 20 });
});

test('an unknown token is unauthorized', async () => {
  expect((await get(`dev_${'a'.repeat(43)}`)).status).toBe(401);
  expect((await request(app()).get('/api/v1/device/settings')).status).toBe(401);
});

test('applying the current version clears the allowance', async () => {
  const res = await applied({ version: 2 });
  expect(res.status).toBe(204);
  const [row] = await t.db.select().from(device).where(eq(device.id, deviceId));
  expect(row).toMatchObject({
    appliedSettingsVersion: 2,
    previousPingIntervalS: null,
  });
});

test('an unknown newer version is acknowledged and ignored', async () => {
  expect((await applied({ version: 9 })).status).toBe(204);
  const [row] = await t.db.select().from(device).where(eq(device.id, deviceId));
  expect(row).toMatchObject({
    appliedSettingsVersion: 1,
    previousPingIntervalS: 40,
  });
});

test.each([[{ version: 0 }], [{ version: 1.5 }], [{}]])('%j is rejected', async (body) => {
  expect((await applied(body)).status).toBe(400);
});

test('the 31st request in a minute is rate limited', async () => {
  const limited = app({ rateLimiter: createPgRateLimiter(t.db, clock) });
  const call = () =>
    request(limited).get('/api/v1/device/settings').set('Authorization', `Bearer ${token}`);
  for (let i = 0; i < 30; i++) expect((await call()).status).toBe(200);
  const res = await call();
  expect(res.status).toBe(429);
  expect(res.headers['retry-after']).toBeDefined();
});
