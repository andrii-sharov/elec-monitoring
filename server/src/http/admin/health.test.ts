import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser, signIn } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { FakeClock } from '../../../test/fakes.ts';
import { apiErrorMinute, appUser, workerHeartbeat } from '../../db/schema/index.ts';

let t: TestDb;
let clock: FakeClock;
let auth: string;

const startedAt = new Date('2026-11-27T12:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(workerHeartbeat);
  await t.db.delete(apiErrorMinute);
  clock = new FakeClock(new Date('2026-11-28T12:00:00Z'));
  const admin = await createUser(t.db, { isAdmin: true });
  auth = `Bearer ${(await signIn({ db: t.db, clock, config: testConfig }, admin.id)).accessToken}`;
});

async function health() {
  const app = testApp({ db: t.db, clock, instance: { id: 'api:7', startedAt } });
  const res = await request(app).get('/api/admin/health').set('Authorization', auth);
  expect(res.status).toBe(200);
  return res.body;
}

describe('GET /api/admin/health', () => {
  it('reports workers by heartbeat age', async () => {
    await t.db.insert(workerHeartbeat).values([
      { worker: 'main', instanceId: 'w:1', beatAt: new Date('2026-11-28T11:59:55Z') },
      { worker: 'delivery', instanceId: 'w:1', beatAt: new Date('2026-11-28T11:59:29Z') },
    ]);
    const body = await health();
    expect(body.status).toBe('DEGRADED');
    expect(body.workers).toEqual([
      {
        worker: 'main',
        instance_id: 'w:1',
        beat_at: '2026-11-28T11:59:55.000Z',
        age_s: 5,
        status: 'OK',
      },
      {
        worker: 'delivery',
        instance_id: 'w:1',
        beat_at: '2026-11-28T11:59:29.000Z',
        age_s: 31,
        status: 'STALE',
      },
    ]);
  });

  it('is OK when every worker beat recently', async () => {
    await t.db.insert(workerHeartbeat).values([
      { worker: 'main', instanceId: 'w:1', beatAt: new Date('2026-11-28T11:59:30Z') },
      { worker: 'delivery', instanceId: 'w:1', beatAt: new Date('2026-11-28T11:59:58Z') },
    ]);
    expect((await health()).status).toBe('OK');
  });

  it('marks a worker without a row as MISSING', async () => {
    await t.db
      .insert(workerHeartbeat)
      .values({ worker: 'main', instanceId: 'w:1', beatAt: new Date('2026-11-28T11:59:58Z') });
    const body = await health();
    expect(body.status).toBe('DEGRADED');
    expect(body.workers[1]).toEqual({
      worker: 'delivery',
      instance_id: null,
      beat_at: null,
      age_s: null,
      status: 'MISSING',
    });
  });

  it('counts API errors in the last hour and day', async () => {
    await t.db.insert(apiErrorMinute).values([
      { minute: new Date('2026-11-28T11:30:00Z'), instanceId: 'api:7', count: 2 },
      { minute: new Date('2026-11-28T00:30:00Z'), instanceId: 'api:8', count: 1 },
      { minute: new Date('2026-11-27T11:00:00Z'), instanceId: 'api:7', count: 9 },
    ]);
    expect((await health()).errors).toEqual({
      last_hour: 2,
      last_24h: 3,
      last_error_at: '2026-11-28T11:30:00.000Z',
    });
  });

  it('has no last error without error rows', async () => {
    expect((await health()).errors).toEqual({ last_hour: 0, last_24h: 0, last_error_at: null });
  });

  it('reports the instance and database latency', async () => {
    const body = await health();
    expect(body.instance).toEqual({
      id: 'api:7',
      started_at: '2026-11-27T12:00:00.000Z',
      uptime_s: 86_400,
    });
    expect(body.database.latency_ms).toBeGreaterThanOrEqual(0);
  });
});
