import { adminDeviceDetailSchema, adminDevicesPageSchema } from '@elec/shared/api';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testApp, testConfig } from '../../test/app.ts';
import { createUser, signIn } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { createDevice } from '../../test/devices.ts';
import { FakeClock } from '../../test/fakes.ts';
import {
  appUser,
  device,
  deviceViewer,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import type { AppDeps } from '../http/app.ts';
import { encodeCursor } from '../http/pagination.ts';
import { escapeLike, loadDeviceDetail, loadDevicesSummary, searchDevices } from './devices.ts';

let t: TestDb;
let clock: FakeClock;
let adminAuth: string;
let johnId: string;
let phoneOwnerId: string;

const query = (overrides: Record<string, unknown> = {}) => ({
  limit: 50,
  ...overrides,
});
const names = async (overrides: Record<string, unknown> = {}) =>
  (await searchDevices(t.db, query(overrides) as never)).items.map((d) => d.name).toSorted();

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  clock = new FakeClock(new Date('2026-11-28T12:00:00Z'));
  const admin = await createUser(t.db, {
    email: 'johnny@example.com',
    isAdmin: true,
  });
  const deps = { db: t.db, clock, config: testConfig } as Pick<AppDeps, 'db' | 'clock' | 'config'>;
  adminAuth = `Bearer ${(await signIn(deps, admin.id)).accessToken}`;
  johnId = (await createUser(t.db, { email: 'john@example.com' })).id;
  phoneOwnerId = (await createUser(t.db, { phone: '+380501234567', name: 'Phone' })).id;
});

const app = () => testApp({ db: t.db, clock });
const get = (path: string) => request(app()).get(path).set('Authorization', adminAuth);

describe('escapeLike', () => {
  it('escapes wildcards and backslashes', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
  });
});

describe('loadDevicesSummary', () => {
  it('counts devices by state and firmware', async () => {
    await t.db.insert(device).values([
      ...[1, 2, 3].map((i) => ({
        ownerId: johnId,
        name: `on${i}`,
        state: 'ONLINE' as const,
        offlineAt: new Date('2026-11-28T12:00:00Z'),
        fwVersion: '1.2.0',
      })),
      {
        ownerId: johnId,
        name: 'off',
        state: 'OFFLINE' as const,
        fwVersion: '1.1.0',
      },
      { ownerId: johnId, name: 'new' },
    ]);
    expect(await loadDevicesSummary(t.db)).toEqual({
      total: 5,
      by_state: { PENDING: 1, ONLINE: 3, OFFLINE: 1, UPDATING: 0 },
      by_firmware: [
        { version: '1.2.0', count: 3 },
        { version: '1.1.0', count: 1 },
        { version: null, count: 1 },
      ],
    });
  });

  it('is empty without devices', async () => {
    expect(await loadDevicesSummary(t.db)).toEqual({
      total: 0,
      by_state: { PENDING: 0, ONLINE: 0, OFFLINE: 0, UPDATING: 0 },
      by_firmware: [],
    });
  });
});

describe('searchDevices', () => {
  beforeEach(async () => {
    await t.db.insert(device).values([
      { ownerId: johnId, name: 'Home' },
      { ownerId: johnId, name: 'My home' },
      { ownerId: johnId, name: 'Dacha' },
      { ownerId: phoneOwnerId, name: '100% box' },
      {
        ownerId: phoneOwnerId,
        name: 'Offline one',
        state: 'OFFLINE',
        fwVersion: '1.1.0',
      },
      {
        ownerId: johnId,
        name: 'Offline home',
        state: 'OFFLINE',
        fwVersion: '1.1.0',
      },
    ]);
  });

  it('matches names case-insensitively', async () => {
    expect(await names({ q: 'home' })).toEqual(['Home', 'My home', 'Offline home']);
  });

  it('matches owner email prefix', async () => {
    expect(await names({ q: 'jo' })).toEqual(['Dacha', 'Home', 'My home', 'Offline home']);
  });

  it('matches owner phone prefix', async () => {
    expect(await names({ q: '+38050' })).toEqual(['100% box', 'Offline one']);
  });

  it('matches a device id exactly', async () => {
    const [row] = await t.db.select().from(device).limit(1);
    const page = await searchDevices(t.db, query({ q: row!.id }) as never);
    expect(page.items.map((d) => d.id)).toEqual([row!.id]);
  });

  it('treats wildcards literally', async () => {
    expect(await names({ q: '%' })).toEqual(['100% box']);
  });

  it('filters by state and firmware together with q', async () => {
    expect(await names({ state: 'OFFLINE' })).toEqual(['Offline home', 'Offline one']);
    expect(await names({ firmware: '1.1.0' })).toEqual(['Offline home', 'Offline one']);
    expect(await names({ state: 'OFFLINE', firmware: '1.1.0', q: 'home' })).toEqual([
      'Offline home',
    ]);
    expect(await names({ state: 'ONLINE', q: 'home' })).toEqual([]);
  });

  it('returns owner fields', async () => {
    const page = await searchDevices(t.db, query({ q: '100%' }) as never);
    expect(page.items[0]!.owner).toEqual({
      id: phoneOwnerId,
      name: 'Phone',
      email: null,
      phone: '+380501234567',
    });
    expect(adminDevicesPageSchema.parse(page)).toEqual(page);
  });
});

describe('pagination', () => {
  it('pages 120 devices as 50, 50, 20', async () => {
    const base = new Date('2026-11-01T00:00:00Z').getTime();
    await t.db.insert(device).values(
      Array.from({ length: 120 }, (_, i) => ({
        ownerId: johnId,
        name: `d${i}`,
        createdAt: new Date(base + Math.floor(i / 3) * 1000),
      })),
    );
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | undefined;
    let next: string | null = null;
    do {
      const res = await get(`/api/admin/devices?limit=50${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.status).toBe(200);
      sizes.push(res.body.items.length);
      seen.push(...res.body.items.map((d: { id: string }) => d.id));
      next = res.body.next_cursor;
      cursor = next ?? undefined;
    } while (next);
    expect(sizes).toEqual([50, 50, 20]);
    expect(new Set(seen).size).toBe(120);
  });

  it('rejects a bad cursor', async () => {
    const res = await get('/api/admin/devices?cursor=nope!');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    const wrong = await get(`/api/admin/devices?cursor=${encodeCursor(['x', 'y'])}`);
    expect(wrong.status).toBe(400);
  });
});

describe('last_update', () => {
  it('uses the newest attempt by created_at and is null without attempts', async () => {
    const [withAttempts, without] = await t.db
      .insert(device)
      .values([
        { ownerId: johnId, name: 'with' },
        { ownerId: johnId, name: 'without' },
      ])
      .returning();
    const [r1, r2] = await t.db
      .insert(firmwareRelease)
      .values(
        ['1.0.0', '1.1.0'].map((version, i) => ({
          version,
          versionCode: i + 1,
          sizeBytes: 10,
          sha256: Buffer.alloc(32),
          signature: Buffer.alloc(64),
          imagePath: `fw/${version}.bin`,
        })),
      )
      .returning();
    await t.db.insert(firmwareUpdateAttempt).values([
      {
        deviceId: withAttempts!.id,
        releaseId: r1!.id,
        status: 'CANCELLED',
        createdAt: new Date('2026-11-20T00:00:00Z'),
      },
      {
        deviceId: withAttempts!.id,
        releaseId: r2!.id,
        status: 'FINISHED',
        outcome: 'SUCCEEDED',
        startedAt: new Date('2026-11-21T00:00:00Z'),
        windowEndsAt: new Date('2026-11-21T00:10:00Z'),
        finishedAt: new Date('2026-11-21T00:05:00Z'),
        createdAt: new Date('2026-11-21T00:00:00Z'),
      },
    ]);
    const page = await searchDevices(t.db, query() as never);
    const by = Object.fromEntries(page.items.map((d) => [d.name, d]));
    expect(by.with!.last_update).toEqual({
      status: 'FINISHED',
      outcome: 'SUCCEEDED',
      to_version: '1.1.0',
      finished_at: '2026-11-21T00:05:00.000Z',
    });
    expect(by.without!.last_update).toBeNull();
    expect(without).toBeTruthy();
  });
});

describe('device detail', () => {
  it('returns viewers, 10 newest outages and 5 newest updates', async () => {
    const dev = await createDevice(t.db, johnId, {
      state: 'ONLINE',
      offlineAt: new Date('2026-11-28T12:00:00Z'),
      lastSeenAt: new Date('2026-11-28T11:59:00Z'),
      fwVersion: '1.0.0',
      rssi: -61,
      uptimeS: 5400,
      bootId: 'b738bb72-4172-4edd-8b30-8d5219d8f5f3',
    });
    const viewers = await Promise.all(
      [1, 2].map((i) => createUser(t.db, { email: `v${i}@example.com` })),
    );
    await t.db
      .insert(deviceViewer)
      .values(viewers.map((v) => ({ deviceId: dev.id, userId: v.id })));
    const day = 86_400_000;
    const start = new Date('2026-11-01T00:00:00Z').getTime();
    await t.db.insert(outage).values(
      Array.from({ length: 12 }, (_, i) => ({
        deviceId: dev.id,
        type: 'OUTAGE' as const,
        startedAt: new Date(start + i * day),
        endedAt: new Date(start + i * day + 60_000),
        cause: 'POWER' as const,
        kind: 'SHORT' as const,
      })),
    );
    const [release] = await t.db
      .insert(firmwareRelease)
      .values({
        version: '2.0.0',
        versionCode: 9,
        sizeBytes: 10,
        sha256: Buffer.alloc(32),
        signature: Buffer.alloc(64),
        imagePath: 'fw/2.0.0.bin',
      })
      .returning();
    await t.db.insert(firmwareUpdateAttempt).values(
      Array.from({ length: 6 }, (_, i) => ({
        deviceId: dev.id,
        releaseId: release!.id,
        status: 'CANCELLED',
        createdAt: new Date(start + i * day),
      })),
    );

    const detail = (await loadDeviceDetail(t.db, dev.id))!;
    expect(detail.viewers).toBe(2);
    expect(detail.recent_outages).toHaveLength(10);
    expect(detail.recent_outages[0]!.started_at).toBe(new Date(start + 11 * day).toISOString());
    expect(detail.recent_updates).toHaveLength(5);
    expect(detail.recent_updates[0]).toMatchObject({
      to_version: '2.0.0',
      status: 'CANCELLED',
    });
    expect(detail.recent_updates[0]!.created_at).toBe(new Date(start + 5 * day).toISOString());
    expect(detail.telemetry).toEqual({
      rssi: -61,
      uptime_s: 5400,
      boot_id: 'b738bb72-4172-4edd-8b30-8d5219d8f5f3',
    });
    expect(detail.settings).toMatchObject({
      ping_interval_s: 20,
      auto_update: false,
    });
  });

  it('returns nulls and empty arrays for a PENDING device', async () => {
    const dev = await createDevice(t.db, johnId);
    const detail = (await loadDeviceDetail(t.db, dev.id))!;
    expect(detail).toMatchObject({
      state: 'PENDING',
      last_seen_at: null,
      fw_version: null,
      viewers: 0,
      last_update: null,
      telemetry: { rssi: null, uptime_s: null, boot_id: null },
      recent_outages: [],
      recent_updates: [],
    });
  });

  it('answers 404 for an unknown or malformed id', async () => {
    const unknown = await get('/api/admin/devices/b738bb72-4172-4edd-8b30-8d5219d8f5f3');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('not_found');
    expect((await get('/api/admin/devices/not-a-uuid')).status).toBe(404);
  });

  it('exposes no secret keys', async () => {
    const dev = await createDevice(t.db, johnId, {
      tokenHash: Buffer.alloc(32, 1),
      pairingCodeHash: Buffer.alloc(32, 2),
      pairingCodeExpiresAt: new Date('2026-11-29T00:00:00Z'),
    });
    const res = await get(`/api/admin/devices/${dev.id}`);
    expect(res.status).toBe(200);
    expect(() => adminDeviceDetailSchema.strict().parse(res.body)).not.toThrow();
    for (const word of ['token_hash', 'pairing_code', 'password']) {
      expect(res.text).not.toContain(word);
    }
  });
});
