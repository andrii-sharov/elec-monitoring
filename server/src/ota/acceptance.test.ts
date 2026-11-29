import type { UpdateOutcome } from '@elec/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { testApp, testConfig } from '../../test/app.ts';
import { createUser, signIn } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { pairDevice } from '../../test/devices.ts';
import { FakeClock, RecordingNotificationQueue, silentLogger } from '../../test/fakes.ts';
import {
  appUser,
  device,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import { versionCode } from '../firmware/releases.ts';
import { checkOffline, queueDueOffAlerts } from '../monitoring/offline.ts';
import { expireUpdateWindows } from './window.ts';

const START = new Date('2026-11-21T16:42:00Z');
const PING_AT = new Date('2026-11-21T16:41:30Z');
const DEADLINE = new Date('2026-11-21T16:52:00Z');
const OLD_BOOT = '0193a1c4-0000-7000-8000-00000000000a';
const NEW_BOOT = '0193a1c4-0000-7000-8000-00000000000b';
const at = (s: number) => new Date(START.getTime() + s * 1000);

let t: TestDb;
let clock: FakeClock;
let queue: RecordingNotificationQueue;
let userAuth: string;
let deviceToken: string;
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
  clock = new FakeClock(PING_AT);
  queue = new RecordingNotificationQueue();
  const user = await createUser(t.db, { email: 'john@example.com', name: 'John' });
  userAuth = `Bearer ${(await signIn({ db: t.db, clock, config: testConfig }, user.id)).accessToken}`;
  const paired = await pairDevice(t.db, user.id, { fwVersion: '2.1.0' });
  deviceToken = paired.token;
  deviceId = paired.device.id;
  await t.db.insert(firmwareRelease).values({
    version: '2.2.0',
    versionCode: versionCode('2.2.0'),
    sizeBytes: 100,
    sha256: Buffer.alloc(32),
    signature: Buffer.from([1]),
    imagePath: '2.2.0',
    publishedAt: new Date('2026-11-01T00:00:00Z'),
  });
});

const app = () => testApp({ db: t.db, clock, notifications: queue });
const monitorDeps = () => ({ db: t.db, clock, logger: silentLogger(), notifications: queue });
const asDevice = (req: request.Test) => req.set('Authorization', `Bearer ${deviceToken}`);

async function checkIn(body: Record<string, unknown>) {
  const res = await asDevice(request(app()).post('/api/v1/device/ping')).send({
    rssi: -61,
    reset_reason: 'POWER_ON',
    ...body,
  });
  expect(res.status).toBe(204);
}

const firstPing = () =>
  checkIn({ type: 'PING', boot_id: OLD_BOOT, seq: 1, uptime_s: 30, fw: '2.1.0' });

const bootAfterUpdate = (fw = '2.2.0', resetReason = 'SOFTWARE') =>
  checkIn({
    type: 'BOOT',
    boot_id: NEW_BOOT,
    seq: 1,
    uptime_s: 5,
    reset_reason: resetReason,
    fw,
  });

async function installAndStart(): Promise<string> {
  await firstPing();
  const installed = await request(app())
    .post(`/api/v1/devices/${deviceId}/firmware-update`)
    .set('Authorization', userAuth)
    .send({});
  expect(installed.status).toBe(202);
  const pending = await asDevice(request(app()).get('/api/v1/device/updates/pending'));
  expect(pending.status).toBe(200);
  clock.set(START);
  const started = await start(pending.body.attempt_id);
  expect(started.body).toEqual({
    attempt_id: pending.body.attempt_id,
    window_ends_at: DEADLINE.toISOString(),
  });
  return pending.body.attempt_id;
}

const start = async (attemptId: string) => {
  const res = await asDevice(request(app()).post(`/api/v1/device/updates/${attemptId}/start`)).send(
    { version: '2.2.0', boot_id: OLD_BOOT },
  );
  expect(res.status).toBe(200);
  return res;
};

const result = async (
  attemptId: string,
  outcome: UpdateOutcome = 'SUCCEEDED',
  runningVersion = '2.2.0',
  extra: Record<string, unknown> = {},
) => {
  const res = await asDevice(
    request(app()).post(`/api/v1/device/updates/${attemptId}/result`),
  ).send({ outcome, running_version: runningVersion, boot_id: NEW_BOOT, ...extra });
  expect(res.status).toBe(204);
};

async function workerTick() {
  const deps = monitorDeps();
  await checkOffline(deps);
  const expired = await expireUpdateWindows(deps);
  await queueDueOffAlerts(deps);
  return expired;
}

const readDevice = async () =>
  (await t.db.select().from(device).where(eq(device.id, deviceId)))[0]!;
const readAttempt = async (id: string) =>
  (await t.db.select().from(firmwareUpdateAttempt).where(eq(firmwareUpdateAttempt.id, id)))[0]!;
const outages = () => t.db.select().from(outage).where(eq(outage.deviceId, deviceId));

test('1. a successful update leaves no outage and no notification', async () => {
  const id = await installAndStart();
  expect(await readDevice()).toMatchObject({ state: 'UPDATING', lastSeenAt: PING_AT });
  clock.advance(90_000);
  await result(id);
  expect(await readDevice()).toMatchObject({
    state: 'ONLINE',
    stateSince: at(90),
    lastSeenAt: PING_AT,
  });
  clock.advance(5_000);
  await bootAfterUpdate();
  expect(await readDevice()).toMatchObject({
    state: 'ONLINE',
    stateSince: at(90),
    lastSeenAt: at(95),
    bootId: NEW_BOOT,
    seq: 1,
    fwVersion: '2.2.0',
  });
  expect(await workerTick()).toBe(0);
  expect(await outages()).toEqual([]);
  expect(queue.calls).toEqual([]);
});

test('2. a rollback finishes the attempt on the old firmware without a power blip', async () => {
  const id = await installAndStart();
  clock.advance(120_000);
  await result(id, 'ROLLED_BACK', '2.1.0');
  expect(await readAttempt(id)).toMatchObject({
    status: 'FINISHED',
    outcome: 'ROLLED_BACK',
    runningVersion: '2.1.0',
  });
  expect(await readDevice()).toMatchObject({ state: 'ONLINE', fwVersion: '2.1.0' });
  clock.advance(5_000);
  await bootAfterUpdate('2.1.0');
  expect(await readDevice()).toMatchObject({ state: 'ONLINE', fwVersion: '2.1.0' });
  expect(await outages()).toEqual([]);
  expect(queue.calls).toEqual([]);
});

test('3. duplicate start and result requests change the state once', async () => {
  const id = await installAndStart();
  clock.advance(60_000);
  expect((await start(id)).body.window_ends_at).toBe(DEADLINE.toISOString());
  expect(await readDevice()).toMatchObject({ state: 'UPDATING', stateSince: START });
  clock.advance(30_000);
  await result(id);
  clock.advance(30_000);
  await result(id);
  expect(await readAttempt(id)).toMatchObject({ status: 'FINISHED', finishedAt: at(90) });
  expect(await readDevice()).toMatchObject({ state: 'ONLINE', stateSince: at(90) });
  expect(queue.calls).toEqual([]);
});

describe('4. a missed deadline', () => {
  test('alerts at the deadline, and a late result closes the outage', async () => {
    const id = await installAndStart();
    clock.set(at(601));
    expect(await workerTick()).toBe(1);
    expect(await readDevice()).toMatchObject({ state: 'OFFLINE', stateSince: DEADLINE });
    const [opened] = await outages();
    expect(opened).toMatchObject({ startedAt: DEADLINE, endedAt: null, otaAttemptId: id });
    expect(queue.calls).toEqual([{ kind: 'offAlert', deviceId, outageId: opened!.id }]);

    clock.set(new Date('2026-11-21T16:57:00Z'));
    await result(id);
    expect(await outages()).toMatchObject([
      { id: opened!.id, cause: 'UNKNOWN', durationS: 300, endedAt: clock.now() },
    ]);
    expect(queue.calls.map((c) => c.kind)).toEqual(['offAlert', 'recovery']);
    expect(await readAttempt(id)).toMatchObject({ status: 'TIMED_OUT', outcome: 'SUCCEEDED' });
    expect(await readDevice()).toMatchObject({ state: 'ONLINE', lastSeenAt: PING_AT });
  });
});

test('5. a BOOT after the deadline, before the worker, closes the outage with one summary', async () => {
  const id = await installAndStart();
  clock.set(at(660));
  await bootAfterUpdate();
  const [closed] = await outages();
  expect(closed).toMatchObject({
    startedAt: DEADLINE,
    endedAt: at(660),
    durationS: 60,
    cause: 'UNKNOWN',
    otaAttemptId: id,
  });
  expect(queue.calls).toEqual([{ kind: 'summary', deviceId, outageId: closed!.id }]);
  expect(await readAttempt(id)).toMatchObject({ status: 'TIMED_OUT', outcome: null });
  expect(await readDevice()).toMatchObject({ state: 'ONLINE', stateSince: at(660) });
  expect(await workerTick()).toBe(0);
  expect(queue.calls).toHaveLength(1);
});

test('6. a planned reboot inside the window creates no power blip', async () => {
  const id = await installAndStart();
  clock.advance(60_000);
  await bootAfterUpdate();
  expect(await readDevice()).toMatchObject({
    state: 'UPDATING',
    stateSince: START,
    offlineAt: null,
    lastSeenAt: at(60),
  });
  clock.advance(10_000);
  await result(id);
  clock.advance(30_000);
  await checkIn({ type: 'PING', boot_id: NEW_BOOT, seq: 2, uptime_s: 45, fw: '2.2.0' });
  expect(await readDevice()).toMatchObject({ state: 'ONLINE', stateSince: at(70) });
  expect(await workerTick()).toBe(0);
  expect(await outages()).toEqual([]);
  expect(queue.calls).toEqual([]);
});

test('7. a duplicate ping past the deadline changes nothing, and the worker expires the window', async () => {
  const id = await installAndStart();
  clock.set(at(605));
  await firstPing();
  expect(await readAttempt(id)).toMatchObject({ status: 'INSTALLING' });
  expect(await readDevice()).toMatchObject({
    state: 'UPDATING',
    stateSince: START,
    lastSeenAt: PING_AT,
  });
  expect(await outages()).toEqual([]);
  expect(await expireUpdateWindows(monitorDeps())).toBe(1);
  expect(await readAttempt(id)).toMatchObject({ status: 'TIMED_OUT' });
  expect(await readDevice()).toMatchObject({ state: 'OFFLINE', stateSince: DEADLINE });
});

describe('8. a power cut during the update', () => {
  test('a POWER_ON result and BOOT record exactly one power blip', async () => {
    const id = await installAndStart();
    clock.advance(120_000);
    await result(id, 'FAILED', '2.1.0', { reset_reason: 'POWER_ON' });
    expect(await readDevice()).toMatchObject({
      state: 'ONLINE',
      bootId: OLD_BOOT,
      fwVersion: '2.1.0',
    });
    clock.advance(5_000);
    await bootAfterUpdate('2.1.0', 'POWER_ON');
    const recorded = await outages();
    expect(recorded).toMatchObject([{ type: 'POWER_BLIP' }]);
    expect(await readDevice()).toMatchObject({ state: 'ONLINE', bootId: NEW_BOOT, seq: 1 });
    expect(await readAttempt(id)).toMatchObject({ status: 'FINISHED', outcome: 'FAILED' });
  });

  test('a SOFTWARE result and BOOT record no power blip', async () => {
    const id = await installAndStart();
    clock.advance(120_000);
    await result(id, 'FAILED', '2.1.0', { reset_reason: 'SOFTWARE' });
    clock.advance(5_000);
    await bootAfterUpdate('2.1.0', 'POWER_ON');
    expect(await outages()).toEqual([]);
  });

  test('an unknown reset reason is accepted as UNKNOWN and baselines', async () => {
    const id = await installAndStart();
    clock.advance(120_000);
    await result(id, 'FAILED', '2.1.0', { reset_reason: 'SOLAR_FLARE' });
    expect(await readDevice()).toMatchObject({ bootId: NEW_BOOT, seq: null });
  });
});
