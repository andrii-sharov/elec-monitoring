import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { pairDevice } from '../../test/devices.ts';
import { FakeClock } from '../../test/fakes.ts';
import { appUser, device, firmwareRelease, firmwareUpdateAttempt } from '../db/schema/index.ts';
import { versionCode } from '../firmware/releases.ts';
import { pendingUpdate } from './pending.ts';

let t: TestDb;
let clock: FakeClock;
let deviceId: string;
const releaseIds = new Map<string, string>();

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

async function release(version: string) {
  const [row] = await t.db
    .insert(firmwareRelease)
    .values({
      version,
      versionCode: versionCode(version),
      sizeBytes: 100,
      sha256: Buffer.alloc(32),
      signature: Buffer.from([1]),
      imagePath: version,
      publishedAt: clock.now(),
    })
    .returning();
  releaseIds.set(version, row!.id);
}

async function attempt(
  version: string,
  values: Partial<typeof firmwareUpdateAttempt.$inferInsert>,
) {
  const [row] = await t.db
    .insert(firmwareUpdateAttempt)
    .values({ deviceId, releaseId: releaseIds.get(version)!, ...values })
    .returning();
  return row!;
}

const attempts = () =>
  t.db.select().from(firmwareUpdateAttempt).where(eq(firmwareUpdateAttempt.deviceId, deviceId));

const pending = () => pendingUpdate({ db: t.db, clock }, deviceId);

const setAuto = (autoUpdate: boolean) =>
  t.db.update(device).set({ autoUpdate }).where(eq(device.id, deviceId));

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  clock = new FakeClock(new Date('2026-11-21T16:42:00Z'));
  const user = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  deviceId = (await pairDevice(t.db, user.id, { fwVersion: '2.0.0' })).device.id;
  await release('2.1.0');
});

test('a queued attempt is returned with its release', async () => {
  const queued = await attempt('2.1.0', {});
  const result = await pending();
  expect(result?.attempt.id).toBe(queued.id);
  expect(result?.release.version).toBe('2.1.0');
});

test('with auto update off and nothing queued it returns null', async () => {
  expect(await pending()).toBeNull();
  expect(await attempts()).toHaveLength(0);
});

test('with auto update on it queues the newest compatible release for nobody', async () => {
  await release('2.2.0');
  await setAuto(true);
  const result = await pending();
  expect(result?.release.version).toBe('2.2.0');
  expect(result?.attempt.status).toBe('QUEUED');
  expect(result?.attempt.requestedBy).toBeNull();
});

test('a second call returns the same attempt without a duplicate', async () => {
  await setAuto(true);
  const first = await pending();
  const second = await pending();
  expect(second?.attempt.id).toBe(first?.attempt.id);
  expect(await attempts()).toHaveLength(1);
});

test.each([
  ['TIMED_OUT', {}],
  ['CANCELLED', {}],
  ['FINISHED', { outcome: 'FAILED' as const }],
  ['FINISHED', { outcome: 'SUCCEEDED' as const }],
])('auto skips a release with a %s attempt and offers a newer one', async (status, extra) => {
  await release('2.2.0');
  await setAuto(true);
  const startedAt = clock.now();
  await attempt('2.2.0', {
    status,
    startedAt: status === 'CANCELLED' ? null : startedAt,
    windowEndsAt: status === 'CANCELLED' ? null : startedAt,
    ...(status === 'FINISHED' ? { finishedAt: startedAt } : {}),
    ...extra,
  });
  await release('2.3.0');
  expect((await pending())?.release.version).toBe('2.3.0');
});

test('auto offers nothing when the only newer release was already tried', async () => {
  await setAuto(true);
  await attempt('2.1.0', { status: 'CANCELLED' });
  expect(await pending()).toBeNull();
  expect(await attempts()).toHaveLength(1);
});

test('an installing attempt with an open window is returned', async () => {
  const installing = await attempt('2.1.0', {
    status: 'INSTALLING',
    startedAt: clock.now(),
    windowEndsAt: new Date(clock.now().getTime() + 600_000),
  });
  expect((await pending())?.attempt.id).toBe(installing.id);
});

test('an installing attempt with an expired window is not returned', async () => {
  await attempt('2.1.0', {
    status: 'INSTALLING',
    startedAt: new Date(clock.now().getTime() - 700_000),
    windowEndsAt: new Date(clock.now().getTime() - 100_000),
  });
  expect(await pending()).toBeNull();
});

test('an active attempt that blocks the auto insert wins and no duplicate is created', async () => {
  await setAuto(true);
  await attempt('2.1.0', {
    status: 'INSTALLING',
    startedAt: new Date(clock.now().getTime() - 700_000),
    windowEndsAt: new Date(clock.now().getTime() - 100_000),
  });
  expect(await pending()).toBeNull();
  expect(await attempts()).toHaveLength(1);
});

test('losing the insert race returns the attempt that won', async () => {
  await setAuto(true);
  let winnerId = '';
  const racing = Object.create(t.db, {
    transaction: {
      value: async () => {
        winnerId = (await attempt('2.1.0', {})).id;
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      },
    },
  }) as typeof t.db;
  const result = await pendingUpdate({ db: racing, clock }, deviceId);
  expect(result?.attempt.id).toBe(winnerId);
  expect(await attempts()).toHaveLength(1);
});

test('a queued attempt at or below the running version is cancelled', async () => {
  await t.db.update(device).set({ fwVersion: '2.1.0' }).where(eq(device.id, deviceId));
  const stale = await attempt('2.1.0', {});
  expect(await pending()).toBeNull();
  expect(await attempts()).toMatchObject([{ id: stale.id, status: 'CANCELLED' }]);
});

test('after cancelling a stale queued attempt, auto update offers a newer release', async () => {
  await release('2.2.0');
  await setAuto(true);
  await t.db.update(device).set({ fwVersion: '2.1.0' }).where(eq(device.id, deviceId));
  const stale = await attempt('2.1.0', {});
  const result = await pending();
  expect(result?.release.version).toBe('2.2.0');
  expect(result?.attempt.requestedBy).toBeNull();
  expect((await attempts()).find((a) => a.id === stale.id)?.status).toBe('CANCELLED');
});

test('an installing attempt at the running version is still returned', async () => {
  await t.db.update(device).set({ fwVersion: '2.1.0' }).where(eq(device.id, deviceId));
  const running = await attempt('2.1.0', {
    status: 'INSTALLING',
    startedAt: clock.now(),
    windowEndsAt: new Date(clock.now().getTime() + 600_000),
  });
  expect((await pending())?.attempt.id).toBe(running.id);
  expect((await attempts())[0]!.status).toBe('INSTALLING');
});
