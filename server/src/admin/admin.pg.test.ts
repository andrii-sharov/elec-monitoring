import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createPgTestDb, pgTestUrl, type PgTestDb } from '../../test/db.ts';
import { seedDelivery } from '../../test/deliveries.ts';
import { createDevice } from '../../test/devices.ts';
import {
  apiErrorMinute,
  device,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
  workerHeartbeat,
} from '../db/schema/index.ts';
import { loadDeviceDetail, loadDevicesSummary, searchDevices } from './devices.ts';
import { loadHealth } from './health.ts';
import { loadNotifications } from './notifications.ts';

const NOW = new Date('2026-11-28T12:00:00Z');

describe.skipIf(!pgTestUrl)('admin queries on real Postgres', () => {
  let t: PgTestDb;
  let owner: Awaited<ReturnType<typeof createUser>>;
  let ownerId: string;

  beforeAll(async () => {
    t = await createPgTestDb();
    owner = await createUser(t.db, { email: 'john@example.com' });
    ownerId = owner.id;
  });

  afterAll(async () => {
    await t.close();
  });

  test('loadHealth counts workers and recent API errors', async () => {
    await t.db.insert(workerHeartbeat).values([
      {
        worker: 'main',
        instanceId: 'w:1',
        beatAt: new Date('2026-11-28T11:59:55Z'),
      },
    ]);
    await t.db.insert(apiErrorMinute).values([
      {
        minute: new Date('2026-11-28T11:30:00Z'),
        instanceId: 'api:7',
        count: 2,
      },
      {
        minute: new Date('2026-11-28T00:30:00Z'),
        instanceId: 'api:8',
        count: 9,
      },
      {
        minute: new Date('2026-11-27T11:00:00Z'),
        instanceId: 'api:7',
        count: 100,
      },
    ]);
    const health = await loadHealth(t.db, NOW, { id: 'api:7', startedAt: NOW }, 3);
    expect(health.workers[0]).toMatchObject({
      worker: 'main',
      age_s: 5,
      status: 'OK',
    });
    expect(health.errors.last_hour).toBe(2);
    expect(health.errors.last_24h).toBe(11);
  });

  test('loadNotifications counts due deliveries', async () => {
    await seedDelivery(t.db, { user: owner, nextAttemptAt: new Date('2026-11-28T11:00:00Z') });
    await seedDelivery(t.db, { user: owner, nextAttemptAt: new Date('2026-11-28T13:00:00Z') });
    const { queue } = await loadNotifications(t.db, NOW);
    expect(queue.find((q) => q.type === 'TELEGRAM_PLATFORM')).toMatchObject({
      queued: 2,
      retrying: 0,
      due: 1,
    });
    expect(queue.find((q) => q.type === 'WEBHOOK')).toMatchObject({ queued: 0, due: 0 });
  });

  test('device search, cursor paging and detail', async () => {
    await t.db.insert(device).values(
      [0, 1, 2].map((i) => ({
        ownerId,
        name: `home ${i}`,
        createdAt: new Date(Date.UTC(2026, 10, 20 + i)),
      })),
    );
    const summary = await loadDevicesSummary(t.db);
    expect(summary.total).toBeGreaterThanOrEqual(3);

    const first = await searchDevices(t.db, { q: 'home', limit: 2 } as never);
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    const second = await searchDevices(t.db, {
      q: 'home',
      limit: 2,
      cursor: first.next_cursor!,
    } as never);
    expect(second.items.length).toBeGreaterThanOrEqual(1);
    const seen = new Set([...first.items, ...second.items].map((d) => d.id));
    expect(seen.size).toBe(first.items.length + second.items.length);

    const dev = await createDevice(t.db, ownerId, { name: 'detail' });
    await t.db.insert(outage).values({
      deviceId: dev.id,
      type: 'POWER_BLIP',
      startedAt: new Date('2026-11-27T10:00:00Z'),
      endedAt: new Date('2026-11-27T10:00:25Z'),
      cause: 'POWER',
      kind: 'SHORT',
    });
    const [release] = await t.db
      .insert(firmwareRelease)
      .values({
        version: '1.0.0',
        versionCode: 1,
        sizeBytes: 10,
        sha256: Buffer.alloc(32),
        signature: Buffer.alloc(64),
        imagePath: 'fw/1.0.0.bin',
      })
      .returning();
    await t.db.insert(firmwareUpdateAttempt).values({
      deviceId: dev.id,
      releaseId: release!.id,
      status: 'CANCELLED',
    });
    const detail = await loadDeviceDetail(t.db, dev.id);
    expect(detail?.recent_outages).toHaveLength(1);
    expect(detail?.recent_updates).toHaveLength(1);
  });
});
