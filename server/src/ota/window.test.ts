import type { ResetReason, UpdateOutcome } from '@elec/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { pairDevice } from '../../test/devices.ts';
import { FakeClock, RecordingNotificationQueue } from '../../test/fakes.ts';
import {
  appUser,
  device,
  deviceBoot,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import { versionCode } from '../firmware/releases.ts';
import { expireAttempt, OTA_WINDOW_S, recordUpdateResult, startUpdate } from './window.ts';

const T = new Date('2026-11-21T16:42:00Z');
const at = (s: number) => new Date(T.getTime() + s * 1000);
const LAST_SEEN = at(-10);
const STATE_SINCE = new Date('2026-11-21T10:00:00Z');
const OLD_BOOT = 'b738bb72-4172-4edd-8b30-8d5219d8f5f3';
const NEW_BOOT = '0c9a4f1e-6f53-4a8e-9d6b-1f0b8e2a7c11';
const OTHER_ATTEMPT = '7d4c8a2e-3b1f-4e6a-9c5d-2a8f0e1b3c4d';

let t: TestDb;
let clock: FakeClock;
let queue: RecordingNotificationQueue;
let userId: string;
let deviceId: string;
let releaseId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  await t.db.delete(firmwareRelease);
  clock = new FakeClock(T);
  queue = new RecordingNotificationQueue();
  userId = (await createUser(t.db, { email: 'john@example.com', name: 'John' })).id;
  deviceId = (
    await pairDevice(t.db, userId, {
      state: 'ONLINE',
      stateSince: STATE_SINCE,
      lastSeenAt: LAST_SEEN,
      offlineAt: at(30),
      bootId: OLD_BOOT,
      seq: 7,
      fwVersion: '2.1.0',
    })
  ).device.id;
  const [release] = await t.db
    .insert(firmwareRelease)
    .values({
      version: '2.2.0',
      versionCode: versionCode('2.2.0'),
      sizeBytes: 100,
      sha256: Buffer.alloc(32),
      signature: Buffer.from([1]),
      imagePath: '2.2.0',
      publishedAt: STATE_SINCE,
    })
    .returning();
  releaseId = release!.id;
});

const deps = () => ({ db: t.db, clock, notifications: queue });

async function attempt(values: Partial<typeof firmwareUpdateAttempt.$inferInsert> = {}) {
  const [row] = await t.db
    .insert(firmwareUpdateAttempt)
    .values({ deviceId, releaseId, createdAt: STATE_SINCE, ...values })
    .returning();
  return row!.id;
}

const installing = (windowEndsAt = at(OTA_WINDOW_S)) =>
  attempt({
    status: 'INSTALLING',
    startBootId: OLD_BOOT,
    startedAt: new Date(windowEndsAt.getTime() - OTA_WINDOW_S * 1000),
    windowEndsAt,
  });

const start = (attemptId: string, version = '2.2.0') =>
  startUpdate(deps(), { deviceId, attemptId, version, bootId: OLD_BOOT });

const result = (
  attemptId: string,
  outcome: UpdateOutcome = 'SUCCEEDED',
  bootId = NEW_BOOT,
  runningVersion = outcome === 'SUCCEEDED' ? '2.2.0' : '2.1.0',
  resetReason: ResetReason = 'SOFTWARE',
) =>
  recordUpdateResult(deps(), { deviceId, attemptId, outcome, runningVersion, bootId, resetReason });

const bootsOf = (bootId: string) =>
  t.db
    .select()
    .from(deviceBoot)
    .where(and(eq(deviceBoot.deviceId, deviceId), eq(deviceBoot.bootId, bootId)));

const readDevice = async () =>
  (await t.db.select().from(device).where(eq(device.id, deviceId)))[0]!;
const readAttempt = async (id: string) =>
  (await t.db.select().from(firmwareUpdateAttempt).where(eq(firmwareUpdateAttempt.id, id)))[0]!;
const outages = () => t.db.select().from(outage).where(eq(outage.deviceId, deviceId));
const setDevice = (values: Partial<typeof device.$inferInsert>) =>
  t.db.update(device).set(values).where(eq(device.id, deviceId));

async function expire(id: string) {
  const current = await readDevice();
  const row = await readAttempt(id);
  return t.db.transaction((tx) =>
    expireAttempt(tx, { device: current, attempt: row, now: clock.now() }),
  );
}

describe('an attempt of another device', () => {
  test('start and result are 404', async () => {
    const otherId = (await pairDevice(t.db, userId)).device.id;
    const [other] = await t.db
      .insert(firmwareUpdateAttempt)
      .values({ deviceId: otherId, releaseId })
      .returning();
    await expect(start(other!.id)).rejects.toMatchObject({ status: 404 });
    await expect(result(other!.id)).rejects.toMatchObject({ status: 404 });
    await expect(start(OTHER_ATTEMPT)).rejects.toMatchObject({ status: 404 });
  });
});

describe('QUEUED', () => {
  test('start on an online device with the matching version opens the window', async () => {
    const id = await attempt();
    expect(await start(id)).toEqual({ windowEndsAt: at(600) });
    expect(await readAttempt(id)).toMatchObject({
      status: 'INSTALLING',
      startBootId: OLD_BOOT,
      startedAt: T,
      windowEndsAt: at(600),
    });
    expect(await readDevice()).toMatchObject({
      state: 'UPDATING',
      stateSince: T,
      offlineAt: null,
      lastSeenAt: LAST_SEEN,
    });
  });

  test('start on an offline device is 409', async () => {
    await setDevice({ state: 'OFFLINE', offlineAt: null });
    const id = await attempt();
    await expect(start(id)).rejects.toMatchObject({ status: 409 });
    expect((await readAttempt(id)).status).toBe('QUEUED');
  });

  test('start with another version is 409', async () => {
    const id = await attempt();
    await expect(start(id, '2.3.0')).rejects.toMatchObject({ status: 409 });
    expect((await readDevice()).state).toBe('ONLINE');
  });

  test('result is 409', async () => {
    const id = await attempt();
    await expect(result(id)).rejects.toMatchObject({ status: 409 });
  });
});

describe('INSTALLING with the window open', () => {
  test('a start retry 3 min later returns the stored deadline', async () => {
    const id = await attempt();
    await start(id);
    clock.advance(180_000);
    expect(await start(id)).toEqual({ windowEndsAt: new Date('2026-11-21T16:52:00Z') });
    expect((await readDevice()).stateSince).toEqual(T);
  });

  test('result finishes the attempt and restores the device', async () => {
    const id = await attempt();
    await start(id);
    clock.advance(120_000);
    await result(id);
    expect(await readAttempt(id)).toMatchObject({
      status: 'FINISHED',
      outcome: 'SUCCEEDED',
      runningVersion: '2.2.0',
      resultBootId: NEW_BOOT,
      finishedAt: at(120),
    });
    expect(await readDevice()).toMatchObject({
      state: 'ONLINE',
      stateSince: at(120),
      offlineAt: at(160),
      lastSeenAt: LAST_SEEN,
    });
    expect(await outages()).toHaveLength(0);
    expect(queue.calls).toEqual([]);
  });

  test('a SUCCEEDED result with a new boot sets the boot baseline', async () => {
    const id = await installing();
    await result(id);
    expect(await readDevice()).toMatchObject({ bootId: NEW_BOOT, seq: null, fwVersion: '2.2.0' });
    expect(await bootsOf(NEW_BOOT)).toMatchObject([{ resetReason: 'SOFTWARE', firstSeenAt: T }]);
  });

  test('a FAILED result from a power-on boot keeps the old boot baseline', async () => {
    const id = await installing();
    await result(id, 'FAILED', NEW_BOOT, '2.1.0', 'POWER_ON');
    expect(await readDevice()).toMatchObject({
      state: 'ONLINE',
      stateSince: T,
      bootId: OLD_BOOT,
      seq: 7,
      fwVersion: '2.1.0',
    });
    expect(await bootsOf(NEW_BOOT)).toEqual([]);
    expect((await readAttempt(id)).outcome).toBe('FAILED');
  });

  test('a ROLLED_BACK result from a brownout boot sets the running version only', async () => {
    await setDevice({ fwVersion: '2.0.9' });
    const id = await installing();
    await result(id, 'ROLLED_BACK', NEW_BOOT, '2.1.0', 'BROWNOUT');
    expect(await readDevice()).toMatchObject({ bootId: OLD_BOOT, seq: 7, fwVersion: '2.1.0' });
    expect(await bootsOf(NEW_BOOT)).toEqual([]);
  });

  test('a result from a watchdog boot baselines with its reason', async () => {
    const id = await installing();
    await result(id, 'FAILED', NEW_BOOT, '2.1.0', 'WATCHDOG');
    expect(await readDevice()).toMatchObject({ bootId: NEW_BOOT, seq: null });
    expect(await bootsOf(NEW_BOOT)).toMatchObject([{ resetReason: 'WATCHDOG' }]);
  });

  test('a FAILED result with the same boot keeps seq', async () => {
    const id = await installing();
    await result(id, 'FAILED', OLD_BOOT);
    expect(await readDevice()).toMatchObject({
      state: 'ONLINE',
      bootId: OLD_BOOT,
      seq: 7,
      fwVersion: '2.1.0',
    });
    expect((await readAttempt(id)).outcome).toBe('FAILED');
  });
});

describe('INSTALLING with the window passed', () => {
  beforeEach(async () => {
    await setDevice({ state: 'UPDATING', stateSince: at(-600), offlineAt: null });
  });

  test('start is 410 expired', async () => {
    const id = await installing(at(-60));
    await expect(start(id)).rejects.toMatchObject({ status: 410, code: 'expired' });
  });

  test('result expires the attempt, then closes the outage with one summary', async () => {
    const id = await installing(at(-300));
    await result(id);
    const [closed] = await outages();
    expect(closed).toMatchObject({
      type: 'OUTAGE',
      startedAt: at(-300),
      endedAt: T,
      durationS: 300,
      cause: 'UNKNOWN',
      kind: 'LONG',
      otaAttemptId: id,
    });
    expect(queue.calls).toEqual([{ kind: 'summary', deviceId, outageId: closed!.id }]);
    expect(await readAttempt(id)).toMatchObject({
      status: 'TIMED_OUT',
      outcome: 'SUCCEEDED',
      finishedAt: T,
    });
    expect(await readDevice()).toMatchObject({
      state: 'ONLINE',
      stateSince: T,
      offlineAt: at(40),
      lastSeenAt: LAST_SEEN,
      bootId: NEW_BOOT,
    });
  });

  test('a late result from a power-on boot still baselines with its reason', async () => {
    const id = await installing(at(-300));
    await result(id, 'FAILED', NEW_BOOT, '2.1.0', 'POWER_ON');
    expect(await readDevice()).toMatchObject({ state: 'ONLINE', bootId: NEW_BOOT, seq: null });
    expect(await bootsOf(NEW_BOOT)).toMatchObject([{ resetReason: 'POWER_ON' }]);
  });
});

describe('expireAttempt', () => {
  test('opens a due OTA outage at the deadline and queues nothing', async () => {
    await setDevice({ state: 'UPDATING', stateSince: at(-600), offlineAt: null });
    const id = await installing(at(-30));
    const opened = await expire(id);
    expect(opened).toMatchObject({
      startedAt: at(-30),
      endedAt: null,
      otaAttemptId: id,
      offAlertDueAt: T,
      offAlertQueuedAt: null,
    });
    expect((await readAttempt(id)).status).toBe('TIMED_OUT');
    expect(await readDevice()).toMatchObject({
      state: 'OFFLINE',
      stateSince: at(-30),
      offlineAt: null,
      lastSeenAt: LAST_SEEN,
    });
    expect(queue.calls).toEqual([]);
  });
});

describe('TIMED_OUT without an outcome', () => {
  let id: string;
  let outageId: string;

  beforeEach(async () => {
    await setDevice({ state: 'UPDATING', stateSince: at(-900), offlineAt: null });
    id = await installing(at(-300));
    outageId = (await expire(id)).id;
  });

  test('start is 410', async () => {
    await expect(start(id)).rejects.toMatchObject({ status: 410 });
  });

  test('a late result after the OFF alert sends a recovery', async () => {
    await t.db.update(outage).set({ offAlertQueuedAt: T }).where(eq(outage.id, outageId));
    clock.advance(60_000);
    await result(id, 'ROLLED_BACK', NEW_BOOT, '2.1.0');
    expect(queue.calls).toEqual([{ kind: 'recovery', deviceId, outageId }]);
    expect((await outages())[0]).toMatchObject({ endedAt: at(60), cause: 'UNKNOWN' });
    expect(await readAttempt(id)).toMatchObject({
      status: 'TIMED_OUT',
      outcome: 'ROLLED_BACK',
      runningVersion: '2.1.0',
      resultBootId: NEW_BOOT,
      finishedAt: at(60),
    });
    expect(await readDevice()).toMatchObject({ state: 'ONLINE', stateSince: at(60) });
  });

  test('a repeated late result queues one notification in total', async () => {
    await result(id);
    clock.advance(10_000);
    await result(id);
    expect(queue.calls).toHaveLength(1);
    expect((await readAttempt(id)).finishedAt).toEqual(T);
  });

  test('a late result after a BOOT closed the outage only fills the outcome', async () => {
    const closedAt = at(-100);
    await t.db
      .update(outage)
      .set({ endedAt: closedAt, cause: 'UNKNOWN', kind: 'LONG' })
      .where(eq(outage.id, outageId));
    await setDevice({
      state: 'ONLINE',
      stateSince: closedAt,
      offlineAt: at(60),
      bootId: NEW_BOOT,
      seq: 3,
    });
    const before = await readDevice();
    await result(id);
    expect(queue.calls).toEqual([]);
    expect((await outages())[0]!.endedAt).toEqual(closedAt);
    expect((await readAttempt(id)).outcome).toBe('SUCCEEDED');
    expect(await readDevice()).toEqual(before);
  });
});

describe('a late result while a different outage is open', () => {
  test.each([
    ['an ordinary outage', () => Promise.resolve(null)],
    [
      'another attempt’s outage',
      () =>
        attempt({
          status: 'TIMED_OUT',
          startedAt: at(-3600),
          windowEndsAt: at(-3000),
          outcome: 'FAILED',
          runningVersion: '2.1.0',
          finishedAt: at(-2900),
        }),
    ],
  ])('with %s only fills the outcome', async (_, owner) => {
    const otaAttemptId = await owner();
    const id = await attempt({ status: 'TIMED_OUT', startedAt: at(-900), windowEndsAt: at(-300) });
    await setDevice({ state: 'OFFLINE', stateSince: at(-200), offlineAt: null });
    await t.db.insert(outage).values({
      deviceId,
      type: 'OUTAGE',
      startedAt: at(-240),
      otaAttemptId,
      offAlertDueAt: at(-200),
    });
    const [deviceBefore, outagesBefore] = [await readDevice(), await outages()];
    await result(id);
    expect(await readAttempt(id)).toMatchObject({ status: 'TIMED_OUT', outcome: 'SUCCEEDED' });
    expect(await outages()).toEqual(outagesBefore);
    expect(await readDevice()).toEqual(deviceBefore);
    expect(queue.calls).toEqual([]);
  });
});

describe('a settled attempt', () => {
  test('FINISHED: start is 409 and a result changes nothing', async () => {
    const id = await attempt({
      status: 'FINISHED',
      startedAt: at(-300),
      windowEndsAt: at(300),
      outcome: 'FAILED',
      runningVersion: '2.1.0',
      finishedAt: at(-60),
    });
    const before = await readDevice();
    await expect(start(id)).rejects.toMatchObject({ status: 409 });
    await result(id);
    expect(await readAttempt(id)).toMatchObject({ outcome: 'FAILED', finishedAt: at(-60) });
    expect(await readDevice()).toEqual(before);
  });

  test('TIMED_OUT with an outcome: start is 410 and a result changes nothing', async () => {
    const id = await attempt({
      status: 'TIMED_OUT',
      startedAt: at(-900),
      windowEndsAt: at(-300),
      outcome: 'FAILED',
      runningVersion: '2.1.0',
      finishedAt: at(-60),
    });
    const before = await readDevice();
    await expect(start(id)).rejects.toMatchObject({ status: 410 });
    await result(id);
    expect(await readAttempt(id)).toMatchObject({ outcome: 'FAILED', finishedAt: at(-60) });
    expect(await readDevice()).toEqual(before);
    expect(queue.calls).toEqual([]);
  });
});

describe('CANCELLED', () => {
  test('start on cancelled attempt is 409', async () => {
    const id = await attempt({ status: 'CANCELLED' });
    await expect(start(id)).rejects.toMatchObject({ status: 409 });
    expect((await readDevice()).state).toBe('ONLINE');
  });

  test('result is 409', async () => {
    const id = await attempt({ status: 'CANCELLED' });
    await expect(result(id)).rejects.toMatchObject({ status: 409 });
  });
});
