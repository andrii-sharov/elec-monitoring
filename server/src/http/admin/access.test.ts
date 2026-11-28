import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testApp, testConfig } from '../../../test/app.ts';
import { createUser, signIn } from '../../../test/auth.ts';
import { createTestDb, type TestDb } from '../../../test/db.ts';
import { createDevice } from '../../../test/devices.ts';
import { FakeClock } from '../../../test/fakes.ts';
import { appUser } from '../../db/schema/index.ts';

let t: TestDb;
let clock: FakeClock;
let deviceId: string;
let adminId: string;
let adminAuth: string;
let ownerAuth: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  clock = new FakeClock(new Date('2026-11-28T12:00:00Z'));
  const admin = await createUser(t.db, { email: 'johnny@example.com', isAdmin: true });
  const owner = await createUser(t.db, { email: 'john@example.com' });
  deviceId = (await createDevice(t.db, owner.id)).id;
  const deps = { db: t.db, clock, config: testConfig };
  adminId = admin.id;
  adminAuth = `Bearer ${(await signIn(deps, admin.id)).accessToken}`;
  ownerAuth = `Bearer ${(await signIn(deps, owner.id)).accessToken}`;
});

const app = () => testApp({ db: t.db, clock });

const paths: Array<[string, (id: string) => string]> = [
  ['health', () => '/api/admin/health'],
  ['devices summary', () => '/api/admin/devices/summary'],
  ['devices', () => '/api/admin/devices'],
  ['device detail', (id) => `/api/admin/devices/${id}`],
  ['notifications', () => '/api/admin/notifications'],
];

const implemented = new Set(['health', 'devices summary', 'devices', 'device detail']);

describe.each(paths)('GET %s', (_name, path) => {
  it('answers 401 without a token', async () => {
    const res = await request(app()).get(path(deviceId));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
  });

  it('answers 403 to a non-admin who owns the device', async () => {
    const res = await request(app()).get(path(deviceId)).set('Authorization', ownerAuth);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'forbidden', message: 'Admin only' });
  });

  it('answers 403 once the admin flag is revoked', async () => {
    await t.db.update(appUser).set({ isAdmin: false }).where(eq(appUser.id, adminId));
    const res = await request(app()).get(path(deviceId)).set('Authorization', adminAuth);
    expect(res.status).toBe(403);
  });
});

describe.each(paths.filter(([name]) => implemented.has(name)))('GET %s', (_name, path) => {
  it('answers 200 to an admin', async () => {
    const res = await request(app()).get(path(deviceId)).set('Authorization', adminAuth);
    expect(res.status).toBe(200);
  });
});
