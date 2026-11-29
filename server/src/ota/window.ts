import type { ResetReason, UpdateOutcome } from '@elec/shared';
import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  device,
  deviceBoot,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import type { DeviceRow } from '../devices/access.ts';
import type { AttemptRow, OutageRow } from '../devices/queries.ts';
import type { AppDeps } from '../http/app.ts';
import { HttpError } from '../http/errors.ts';
import { MAX_BATCHES_PER_CALL, OFFLINE_BATCH, type MonitorDeps } from '../monitoring/offline.ts';
import { closeOutage } from '../monitoring/outages.ts';
import { closeEventFor, type UpdateWindow } from '../monitoring/plan.ts';
import { isPowerReset, offlineDeadline } from '../monitoring/rules.ts';

export const OTA_WINDOW_S = 600;

type Deps = Pick<AppDeps, 'db' | 'clock' | 'notifications'>;

type StartInput = { deviceId: string; attemptId: string; version: string; bootId: string };

type ResultInput = {
  deviceId: string;
  attemptId: string;
  outcome: UpdateOutcome;
  runningVersion: string;
  bootId: string;
  resetReason: ResetReason;
};

type Locked = {
  device: DeviceRow;
  open: OutageRow | undefined;
  attempt: AttemptRow;
  version: string;
};

async function lockAll(tx: Tx, deviceId: string, attemptId: string): Promise<Locked> {
  const [current] = await tx.select().from(device).where(eq(device.id, deviceId)).for('update');
  if (!current) throw new HttpError(401, 'unauthorized', 'Unauthorized');
  const [open] = await tx
    .select()
    .from(outage)
    .where(and(eq(outage.deviceId, deviceId), isNull(outage.endedAt)))
    .for('update');
  const [row] = await tx
    .select({ attempt: firmwareUpdateAttempt, version: firmwareRelease.version })
    .from(firmwareUpdateAttempt)
    .innerJoin(firmwareRelease, eq(firmwareRelease.id, firmwareUpdateAttempt.releaseId))
    .where(
      and(eq(firmwareUpdateAttempt.id, attemptId), eq(firmwareUpdateAttempt.deviceId, deviceId)),
    )
    .for('update', { of: firmwareUpdateAttempt });
  if (!row) throw new HttpError(404, 'not_found', 'Firmware update not found');
  return { device: current, open, ...row };
}

const conflict = (message: string) => new HttpError(409, 'conflict', message);
const expired = () => new HttpError(410, 'expired', 'The update window has passed');

const windowOpen = (attempt: AttemptRow, now: Date) =>
  attempt.windowEndsAt !== null && attempt.windowEndsAt.getTime() > now.getTime();

export async function startUpdate(deps: Deps, input: StartInput): Promise<{ windowEndsAt: Date }> {
  return deps.db.transaction(async (tx) => {
    const now = deps.clock.now();
    const {
      device: current,
      attempt,
      version,
    } = await lockAll(tx, input.deviceId, input.attemptId);
    switch (attempt.status) {
      case 'QUEUED': {
        if (current.state !== 'ONLINE') throw conflict('The device is not online');
        if (version !== input.version) throw conflict('The version does not match the update');
        const windowEndsAt = new Date(now.getTime() + OTA_WINDOW_S * 1000);
        await tx
          .update(firmwareUpdateAttempt)
          .set({ status: 'INSTALLING', startBootId: input.bootId, startedAt: now, windowEndsAt })
          .where(eq(firmwareUpdateAttempt.id, attempt.id));
        await tx
          .update(device)
          .set({ state: 'UPDATING', stateSince: now, offlineAt: null })
          .where(eq(device.id, current.id));
        return { windowEndsAt };
      }
      case 'INSTALLING':
        if (!windowOpen(attempt, now)) throw expired();
        return { windowEndsAt: attempt.windowEndsAt! };
      case 'TIMED_OUT':
        throw expired();
      default:
        throw conflict('The update was cancelled or has finished');
    }
  });
}

export async function recordUpdateResult(deps: Deps, input: ResultInput): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const now = deps.clock.now();
    const locked = await lockAll(tx, input.deviceId, input.attemptId);
    const { device: current, attempt } = locked;
    let open = locked.open;
    if (attempt.status === 'QUEUED' || attempt.status === 'CANCELLED') {
      throw conflict('The update has not started');
    }
    if (attempt.outcome !== null) return;

    const outcome = {
      outcome: input.outcome,
      runningVersion: input.runningVersion,
      resultBootId: input.bootId,
      finishedAt: now,
    };
    const restore = {
      bootId: input.bootId,
      runningVersion: input.runningVersion,
      resetReason: input.resetReason,
      now,
    };

    if (attempt.status === 'INSTALLING' && windowOpen(attempt, now)) {
      await tx
        .update(firmwareUpdateAttempt)
        .set({ status: 'FINISHED', ...outcome })
        .where(eq(firmwareUpdateAttempt.id, attempt.id));
      const powerCut = current.bootId !== input.bootId && isPowerReset(input.resetReason);
      await restoreAfterUpdate(tx, current, { ...restore, baseline: !powerCut });
      return;
    }
    if (attempt.status === 'INSTALLING') {
      open = await expireAttempt(tx, { device: current, attempt, now });
    }

    await tx
      .update(firmwareUpdateAttempt)
      .set(outcome)
      .where(eq(firmwareUpdateAttempt.id, attempt.id));
    if (open?.otaAttemptId !== attempt.id) return;
    const event = closeEventFor(open, now, current.shortOutageThresholdS, 'UNKNOWN');
    await closeOutage(deps.notifications, tx, current.id, open, event, now);
    await restoreAfterUpdate(tx, current, { ...restore, baseline: true });
  });
}

export async function expireAttempt(
  tx: Tx,
  { device: current, attempt, now }: { device: DeviceRow; attempt: AttemptRow; now: Date },
): Promise<OutageRow> {
  const startedAt = attempt.windowEndsAt ?? now;
  await tx
    .update(firmwareUpdateAttempt)
    .set({ status: 'TIMED_OUT' })
    .where(eq(firmwareUpdateAttempt.id, attempt.id));
  await tx
    .update(device)
    .set({ state: 'OFFLINE', stateSince: startedAt, offlineAt: null })
    .where(eq(device.id, current.id));
  const [opened] = await tx
    .insert(outage)
    .values({
      deviceId: current.id,
      type: 'OUTAGE',
      startedAt,
      otaAttemptId: attempt.id,
      offAlertDueAt: now,
      createdAt: now,
    })
    .returning();
  return opened!;
}

export async function applyUpdateDeadline(
  tx: Tx,
  current: DeviceRow,
  now: Date,
): Promise<{ device: DeviceRow; open?: OutageRow; update: UpdateWindow }> {
  const [attempt] = await tx
    .select()
    .from(firmwareUpdateAttempt)
    .where(
      and(
        eq(firmwareUpdateAttempt.deviceId, current.id),
        eq(firmwareUpdateAttempt.status, 'INSTALLING'),
      ),
    )
    .for('update');
  if (!attempt) return { device: current, update: 'NONE' };
  if (windowOpen(attempt, now)) return { device: current, update: 'OPEN' };
  const open = await expireAttempt(tx, { device: current, attempt, now });
  return {
    device: { ...current, state: 'OFFLINE', stateSince: open.startedAt, offlineAt: null },
    open,
    update: 'NONE',
  };
}

async function expireOne(deps: MonitorDeps, attemptId: string, deviceId: string) {
  return deps.db.transaction(async (tx) => {
    const now = deps.clock.now();
    const [current] = await tx
      .select()
      .from(device)
      .where(eq(device.id, deviceId))
      .for('update', { skipLocked: true });
    if (!current) return false;
    const [attempt] = await tx
      .select()
      .from(firmwareUpdateAttempt)
      .where(eq(firmwareUpdateAttempt.id, attemptId))
      .for('update');
    if (attempt?.status !== 'INSTALLING' || windowOpen(attempt, now)) return false;
    await expireAttempt(tx, { device: current, attempt, now });
    return true;
  });
}

async function expireBatch(deps: MonitorDeps): Promise<{ due: number; count: number }> {
  const due = await deps.db
    .select({ id: firmwareUpdateAttempt.id, deviceId: firmwareUpdateAttempt.deviceId })
    .from(firmwareUpdateAttempt)
    .where(
      and(
        eq(firmwareUpdateAttempt.status, 'INSTALLING'),
        lte(firmwareUpdateAttempt.windowEndsAt, deps.clock.now()),
      ),
    )
    .orderBy(asc(firmwareUpdateAttempt.windowEndsAt))
    .limit(OFFLINE_BATCH);

  let count = 0;
  for (const row of due) {
    try {
      if (await expireOne(deps, row.id, row.deviceId)) count += 1;
    } catch (err) {
      deps.logger.error('failed to expire OTA window', row.id, err);
    }
  }
  return { due: due.length, count };
}

export async function expireUpdateWindows(deps: MonitorDeps): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES_PER_CALL; i++) {
    const { due, count } = await expireBatch(deps);
    total += count;
    if (due < OFFLINE_BATCH || count === 0) break;
  }
  return total;
}

export async function restoreAfterUpdate(
  tx: Tx,
  current: DeviceRow,
  {
    bootId,
    runningVersion,
    resetReason,
    baseline,
    now,
  }: {
    bootId: string;
    runningVersion: string;
    resetReason: ResetReason;
    baseline: boolean;
    now: Date;
  },
): Promise<void> {
  const newBoot = current.bootId !== bootId;
  if (newBoot && baseline) {
    await tx
      .insert(deviceBoot)
      .values({ deviceId: current.id, bootId, resetReason, firstSeenAt: now })
      .onConflictDoNothing();
  }
  await tx
    .update(device)
    .set({
      state: 'ONLINE',
      stateSince: now,
      offlineAt: offlineDeadline(now, current),
      ...(newBoot && baseline && { bootId, seq: null }),
      ...(newBoot && { fwVersion: runningVersion }),
    })
    .where(eq(device.id, current.id));
}
