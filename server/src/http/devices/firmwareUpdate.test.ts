import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser, signIn } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { pairDevice } from '../../../test/devices.ts';
import { FakeClock } from '../../../test/fakes.ts';
import { appUser, firmwareRelease } from '../../db/schema/index.ts';
import { versionCode } from '../../firmware/releases.ts';

let t: TestDb;
let clock: FakeClock;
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
  await t.db.delete(firmwareRelease);
  clock = new FakeClock(new Date('2026-11-21T16:42:00Z'));
  const user = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  const { accessToken } = await signIn({ db: t.db, clock, config: testConfig }, user.id);
  auth = `Bearer ${accessToken}`;
  deviceId = (await pairDevice(t.db, user.id, { fwVersion: '2.1.0' })).device.id;
  for (const version of ['2.1.0', '2.2.0']) {
    await t.db.insert(firmwareRelease).values({
      version,
      versionCode: versionCode(version),
      sizeBytes: 100,
      sha256: Buffer.alloc(32),
      signature: Buffer.from([1]),
      imagePath: version,
      publishedAt: clock.now(),
    });
  }
});

const app = () => testApp({ db: t.db, clock });

describe('firmware update', () => {
  test('POST queues an install and the device detail shows it', async () => {
    const queued = await request(app())
      .post(`/api/v1/devices/${deviceId}/firmware-update`)
      .set('Authorization', auth)
      .send({});
    expect(queued.status).toBe(202);
    expect(queued.body).toMatchObject({
      version: '2.2.0',
      status: 'QUEUED',
      window_ends_at: null,
      outcome: null,
      finished_at: null,
    });

    const detail = await request(app())
      .get(`/api/v1/devices/${deviceId}`)
      .set('Authorization', auth);
    expect(detail.body.firmware).toEqual({
      version: '2.1.0',
      available: '2.2.0',
      update: queued.body,
    });
  });

  test('device list items carry no firmware', async () => {
    const list = await request(app()).get('/api/v1/devices').set('Authorization', auth);
    expect(list.body.items[0]).not.toHaveProperty('firmware');
  });

  test('POST rejects an unknown body key', async () => {
    const res = await request(app())
      .post(`/api/v1/devices/${deviceId}/firmware-update`)
      .set('Authorization', auth)
      .send({ force: true });
    expect(res.status).toBe(400);
  });

  test('DELETE cancels the queued install', async () => {
    await request(app())
      .post(`/api/v1/devices/${deviceId}/firmware-update`)
      .set('Authorization', auth)
      .send({});
    const del = await request(app())
      .delete(`/api/v1/devices/${deviceId}/firmware-update`)
      .set('Authorization', auth);
    expect(del.status).toBe(204);
    const detail = await request(app())
      .get(`/api/v1/devices/${deviceId}`)
      .set('Authorization', auth);
    expect(detail.body.firmware.update.status).toBe('CANCELLED');
    const again = await request(app())
      .delete(`/api/v1/devices/${deviceId}/firmware-update`)
      .set('Authorization', auth);
    expect(again.status).toBe(404);
  });
});
