import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { pairDevice } from '../../test/devices.ts';
import { appUser, firmwareRelease, firmwareUpdateAttempt } from '../db/schema/index.ts';
import { versionCode } from '../firmware/releases.ts';
import { HttpError } from '../http/errors.ts';
import { cancelInstall, queueInstall } from './install.ts';

let t: TestDb;
let deviceId: string;
let userId: string;
const now = new Date('2026-11-21T16:42:00Z');

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

async function release(
  version: string,
  opts: { channel?: 'STABLE' | 'BETA'; published?: boolean } = {},
) {
  await t.db.insert(firmwareRelease).values({
    version,
    versionCode: versionCode(version),
    channel: opts.channel ?? 'STABLE',
    sizeBytes: 100,
    sha256: Buffer.alloc(32),
    signature: Buffer.from([1]),
    imagePath: version,
    publishedAt: opts.published === false ? null : now,
  });
}

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  const user = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  userId = user.id;
  deviceId = (await pairDevice(t.db, userId, { fwVersion: '2.0.0' })).device.id;
});

const status = async () =>
  (
    await t.db
      .select()
      .from(firmwareUpdateAttempt)
      .where(eq(firmwareUpdateAttempt.deviceId, deviceId))
  )
    .map((a) => a.status)
    .toSorted();

const conflict = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  return err as HttpError;
};

describe('queueInstall', () => {
  test('without a version it picks the newest published stable', async () => {
    await release('2.1.0');
    await release('2.2.0');
    await release('2.3.0', { published: false });
    await release('3.0.0', { channel: 'BETA' });
    const { attempt, version } = await queueInstall(t.db, { deviceId, userId, now });
    expect(version).toBe('2.2.0');
    expect(attempt.status).toBe('QUEUED');
    expect(attempt.requestedBy).toBe(userId);
  });

  test('an unpublished or BETA version is refused', async () => {
    await release('2.1.0');
    await release('2.2.0', { published: false });
    await release('2.3.0', { channel: 'BETA' });
    for (const version of ['2.2.0', '2.3.0']) {
      expect((await conflict(queueInstall(t.db, { deviceId, userId, version, now }))).status).toBe(
        409,
      );
    }
  });

  test('a version at or below the device is refused', async () => {
    await release('1.9.0');
    await release('2.0.0');
    expect((await conflict(queueInstall(t.db, { deviceId, userId, now }))).status).toBe(409);
    expect(
      (await conflict(queueInstall(t.db, { deviceId, userId, version: '1.9.0', now }))).status,
    ).toBe(409);
  });

  test('a second queue while QUEUED is refused', async () => {
    await release('2.1.0');
    await queueInstall(t.db, { deviceId, userId, now });
    expect((await conflict(queueInstall(t.db, { deviceId, userId, now }))).status).toBe(409);
  });

  test('an explicit retry after TIMED_OUT succeeds', async () => {
    await release('2.1.0');
    const first = await queueInstall(t.db, { deviceId, userId, now });
    await t.db
      .update(firmwareUpdateAttempt)
      .set({ status: 'TIMED_OUT', startedAt: now, windowEndsAt: now })
      .where(eq(firmwareUpdateAttempt.id, first.attempt.id));
    const retry = await queueInstall(t.db, { deviceId, userId, version: '2.1.0', now });
    expect(retry.attempt.id).not.toBe(first.attempt.id);
    expect(await status()).toEqual(['QUEUED', 'TIMED_OUT']);
  });
});

describe('cancelInstall', () => {
  test('cancels a QUEUED attempt', async () => {
    await release('2.1.0');
    await queueInstall(t.db, { deviceId, userId, now });
    await cancelInstall(t.db, { deviceId, now });
    expect(await status()).toEqual(['CANCELLED']);
  });

  test('refuses an INSTALLING attempt', async () => {
    await release('2.1.0');
    const { attempt } = await queueInstall(t.db, { deviceId, userId, now });
    await t.db
      .update(firmwareUpdateAttempt)
      .set({
        status: 'INSTALLING',
        startedAt: now,
        windowEndsAt: new Date(now.getTime() + 600_000),
      })
      .where(eq(firmwareUpdateAttempt.id, attempt.id));
    expect((await conflict(cancelInstall(t.db, { deviceId, now }))).status).toBe(409);
    expect(await status()).toEqual(['INSTALLING']);
  });

  test('is 404 with nothing queued', async () => {
    expect((await conflict(cancelInstall(t.db, { deviceId, now }))).status).toBe(404);
  });
});
