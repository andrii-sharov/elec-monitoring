import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createPgTestDb, pgTestUrl, type PgTestDb } from '../../test/db.ts';
import { pairDevice } from '../../test/devices.ts';
import { FakeClock, RecordingNotificationQueue, silentLogger } from '../../test/fakes.ts';
import { device, firmwareRelease, firmwareUpdateAttempt } from '../db/schema/index.ts';
import { versionCode } from '../firmware/releases.ts';
import type { MonitorDeps } from '../monitoring/offline.ts';
import { expireUpdateWindows } from './window.ts';

const T = new Date('2026-11-21T16:42:00Z');
const at = (s: number) => new Date(T.getTime() + s * 1000);

describe.skipIf(!pgTestUrl)('OTA deadline worker on real Postgres', () => {
  let t: PgTestDb;

  beforeAll(async () => {
    t = await createPgTestDb();
  });

  afterAll(async () => {
    await t.close();
  });

  async function expiredUpdate() {
    const owner = await createUser(t.db, { email: 'john@example.com' });
    const { device: row } = await pairDevice(t.db, owner.id, {
      state: 'UPDATING',
      stateSince: T,
      lastSeenAt: at(-30),
    });
    const [release] = await t.db
      .insert(firmwareRelease)
      .values({
        version: '2.2.0',
        versionCode: versionCode('2.2.0'),
        sizeBytes: 100,
        sha256: Buffer.alloc(32),
        signature: Buffer.from([1]),
        imagePath: '2.2.0',
        publishedAt: T,
      })
      .returning();
    await t.db.insert(firmwareUpdateAttempt).values({
      deviceId: row.id,
      releaseId: release!.id,
      status: 'INSTALLING',
      startedAt: T,
      windowEndsAt: at(600),
    });
    return row;
  }

  test('skips a device locked by another transaction and expires it on the next run', async () => {
    const row = await expiredUpdate();
    const deps: MonitorDeps = {
      db: t.db,
      clock: new FakeClock(at(601)),
      logger: silentLogger(),
      notifications: new RecordingNotificationQueue(),
    };

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = t.sql.begin(async (tx) => {
      await tx`select id from device where id = ${row.id} for update`;
      locked();
      await held;
    });
    await lockTaken;

    expect(await expireUpdateWindows(deps)).toBe(0);
    const [during] = await t.db.select().from(device).where(eq(device.id, row.id));
    expect(during!.state).toBe('UPDATING');

    release();
    await holder;
    expect(await expireUpdateWindows(deps)).toBe(1);
    const [after] = await t.db.select().from(device).where(eq(device.id, row.id));
    expect(after).toMatchObject({ state: 'OFFLINE', stateSince: at(600) });
  });
});
