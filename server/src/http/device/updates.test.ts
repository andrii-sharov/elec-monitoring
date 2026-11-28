import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { pairDevice } from '../../../test/devices.ts';
import { appUser, device, firmwareRelease } from '../../db/schema/index.ts';
import { versionCode } from '../../firmware/releases.ts';
import { memoryStore } from '../../firmware/store.ts';
import { queueInstall } from '../../ota/install.ts';
import type { RateLimiter } from '../../rateLimit/limiter.ts';

const published = new Date('2026-11-01T00:00:00Z');
const image = Uint8Array.from({ length: 300 }, (_, i) => i % 251);

let t: TestDb;
let store: ReturnType<typeof memoryStore>;
let token: string;
let deviceId: string;
let userId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

async function release(version: string, publishedAt: Date | null = published) {
  await t.db.insert(firmwareRelease).values({
    version,
    versionCode: versionCode(version),
    sizeBytes: image.length,
    sha256: Buffer.alloc(32, 0xab),
    signature: Buffer.from([0x30, 0x44]),
    imagePath: version,
    publishedAt,
  });
}

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  store = memoryStore();
  const user = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  userId = user.id;
  const paired = await pairDevice(t.db, userId, { fwVersion: '2.0.0' });
  token = paired.token;
  deviceId = paired.device.id;
});

const app = (rateLimiter?: RateLimiter) =>
  testApp({ db: t.db, firmware: store, ...(rateLimiter && { rateLimiter }) });

const get = (path: string, range?: string) => {
  const req = request(app()).get(path).set('Authorization', `Bearer ${token}`);
  return range ? req.set('Range', range) : req;
};

const post = (path: string, body: object, rateLimiter?: RateLimiter) =>
  request(app(rateLimiter)).post(path).set('Authorization', `Bearer ${token}`).send(body);

const binary = (res: request.Response) => new Uint8Array(res.body as Buffer);

describe('GET /api/v1/device/updates/pending', () => {
  test('a queued install is offered with hex hashes and the api url', async () => {
    await release('2.1.0');
    const { attempt } = await queueInstall(t.db, { deviceId, userId, now: published });
    const res = await get('/api/v1/device/updates/pending');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      attempt_id: attempt.id,
      version: '2.1.0',
      url: `${testConfig.urls.api}/api/v1/device/firmware/2.1.0`,
      size: image.length,
      sha256: 'ab'.repeat(32),
      signature: '3044',
    });
  });

  test('nothing pending answers 204', async () => {
    await release('2.1.0');
    expect((await get('/api/v1/device/updates/pending')).status).toBe(204);
  });

  test('no token is 401', async () => {
    const res = await request(app()).get('/api/v1/device/updates/pending');
    expect(res.status).toBe(401);
  });

  test('uses the shared device api limit', async () => {
    const keys: string[] = [];
    const limiter: RateLimiter = {
      hit: async (key, rule) => {
        keys.push(`${key.split(':')[0]}/${rule.limit}`);
        return { allowed: true, retryAfterS: 0 };
      },
    };
    await request(app(limiter))
      .get('/api/v1/device/updates/pending')
      .set('Authorization', `Bearer ${token}`);
    expect(keys).toEqual(['device-api/30']);
  });
});

describe('GET /api/v1/device/firmware/:version', () => {
  beforeEach(async () => {
    await release('2.1.0');
    await store.put('2.1.0/app.bin', image);
  });

  test('without Range it streams the whole image', async () => {
    const res = await get('/api/v1/device/firmware/2.1.0');
    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBe(String(image.length));
    expect(binary(res)).toEqual(image);
  });

  test('an open range answers 206 with the tail', async () => {
    const res = await get('/api/v1/device/firmware/2.1.0', 'bytes=100-');
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 100-${image.length - 1}/${image.length}`);
    expect(res.headers['content-length']).toBe(String(image.length - 100));
    expect(binary(res)).toEqual(image.slice(100));
  });

  test('a range past the end is 416 with the size', async () => {
    const res = await get('/api/v1/device/firmware/2.1.0', `bytes=${image.length}-`);
    expect(res.status).toBe(416);
    expect(res.headers['content-range']).toBe(`bytes */${image.length}`);
    expect(res.body.error.code).toBe('range_not_satisfiable');
  });

  test('a draft version is 404', async () => {
    await release('2.2.0', null);
    await store.put('2.2.0/app.bin', image);
    expect((await get('/api/v1/device/firmware/2.2.0')).status).toBe(404);
  });

  test('missing image is 404', async () => {
    await release('2.3.0');
    expect((await get('/api/v1/device/firmware/2.3.0')).status).toBe(404);
  });

  test('a store that ignores the range is a 500', async () => {
    const full = memoryStore();
    await full.put('2.1.0/app.bin', image);
    store.get = (path) => full.get(path);
    const res = await get('/api/v1/device/firmware/2.1.0', 'bytes=100-');
    expect(res.status).toBe(500);
    expect(res.headers['content-range']).toBeUndefined();
  });

  test('a stored image whose size differs from the release row is a 500', async () => {
    await store.put('2.1.0/app.bin', image.slice(0, 200));
    expect((await get('/api/v1/device/firmware/2.1.0')).status).toBe(500);
  });

  test('a malformed version is 404', async () => {
    expect((await get('/api/v1/device/firmware/latest')).status).toBe(404);
  });

  test('no token is 401', async () => {
    expect((await request(app()).get('/api/v1/device/firmware/2.1.0')).status).toBe(401);
  });

  test('uses the per-device download limit', async () => {
    const seen: string[] = [];
    const limiter: RateLimiter = {
      hit: async (_key, rule) => {
        seen.push(`${rule.limit}/${rule.windowS}`);
        return { allowed: true, retryAfterS: 0 };
      },
    };
    await request(app(limiter))
      .get('/api/v1/device/firmware/2.1.0')
      .set('Authorization', `Bearer ${token}`);
    expect(seen).toEqual(['10/600']);
  });
});

describe('POST /api/v1/device/updates/:id/start and result', () => {
  const bootId = 'b738bb72-4172-4edd-8b30-8d5219d8f5f3';
  let attemptId: string;

  beforeEach(async () => {
    await release('2.1.0');
    await t.db
      .update(device)
      .set({ state: 'ONLINE', lastSeenAt: published, offlineAt: published, bootId, seq: 3 })
      .where(eq(device.id, deviceId));
    attemptId = (await queueInstall(t.db, { deviceId, userId, now: published })).attempt.id;
  });

  const start = (id = attemptId, body: object = { version: '2.1.0', boot_id: bootId }) =>
    post(`/api/v1/device/updates/${id}/start`, body);
  const finish = (id = attemptId, body: object = {}) =>
    post(`/api/v1/device/updates/${id}/result`, {
      outcome: 'SUCCEEDED',
      running_version: '2.1.0',
      boot_id: bootId,
      ...body,
    });

  test('start answers the attempt and the window deadline', async () => {
    const res = await start();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ attempt_id: attemptId, window_ends_at: '2026-11-21T16:52:00.000Z' });
  });

  test('result answers 204', async () => {
    await start();
    const res = await finish();
    expect(res.status).toBe(204);
    const [row] = await t.db.select().from(device).where(eq(device.id, deviceId));
    expect(row?.state).toBe('ONLINE');
  });

  test('an unknown outcome is 400', async () => {
    await start();
    expect((await finish(attemptId, { outcome: 'DONE' })).status).toBe(400);
  });

  test('a start without boot_id is 400', async () => {
    expect((await start(attemptId, { version: '2.1.0' })).status).toBe(400);
  });

  test('a malformed attempt id is 400', async () => {
    expect((await start('nope')).status).toBe(400);
    expect((await finish('nope')).status).toBe(400);
  });

  test('an offline device answers 409 conflict', async () => {
    await t.db
      .update(device)
      .set({ state: 'OFFLINE', offlineAt: null })
      .where(eq(device.id, deviceId));
    const res = await start();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
  });

  test('no token is 401', async () => {
    const res = await request(app()).post(`/api/v1/device/updates/${attemptId}/start`).send({});
    expect(res.status).toBe(401);
  });

  test('start and result use the shared device api limit', async () => {
    const keys: string[] = [];
    const limiter: RateLimiter = {
      hit: async (key, rule) => {
        keys.push(`${key.split(':')[0]}/${rule.limit}`);
        return { allowed: true, retryAfterS: 0 };
      },
    };
    await post(`/api/v1/device/updates/${attemptId}/start`, {}, limiter);
    await post(`/api/v1/device/updates/${attemptId}/result`, {}, limiter);
    expect(keys).toEqual(['device-api/30', 'device-api/30']);
  });
});
