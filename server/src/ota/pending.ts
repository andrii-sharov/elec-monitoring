import { and, eq, gt, inArray, or } from 'drizzle-orm';
import type { Clock } from '../clock.ts';
import type { Db, Executor } from '../db/client.ts';
import { device, firmwareRelease, firmwareUpdateAttempt } from '../db/schema/index.ts';
import type { AttemptRow } from '../devices/queries.ts';
import { findCompatible, parseFwVersion, type FirmwareReleaseRow } from '../firmware/releases.ts';
import { isUniqueViolation } from './install.ts';

export type PendingUpdate = { attempt: AttemptRow; release: FirmwareReleaseRow };

type Deps = { db: Db; clock: Clock };

async function findActive(
  db: Executor,
  deviceId: string,
  now: Date,
): Promise<PendingUpdate | null> {
  const [row] = await db
    .select({ attempt: firmwareUpdateAttempt, release: firmwareRelease })
    .from(firmwareUpdateAttempt)
    .innerJoin(firmwareRelease, eq(firmwareRelease.id, firmwareUpdateAttempt.releaseId))
    .where(
      and(
        eq(firmwareUpdateAttempt.deviceId, deviceId),
        or(
          eq(firmwareUpdateAttempt.status, 'QUEUED'),
          and(
            eq(firmwareUpdateAttempt.status, 'INSTALLING'),
            gt(firmwareUpdateAttempt.windowEndsAt, now),
          ),
        ),
      ),
    );
  return row ?? null;
}

async function hasActive(db: Executor, deviceId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: firmwareUpdateAttempt.id })
    .from(firmwareUpdateAttempt)
    .where(
      and(
        eq(firmwareUpdateAttempt.deviceId, deviceId),
        inArray(firmwareUpdateAttempt.status, ['QUEUED', 'INSTALLING']),
      ),
    );
  return row !== undefined;
}

function isStaleQueued({ attempt, release }: PendingUpdate, fwVersion: string | null): boolean {
  const current = parseFwVersion(fwVersion);
  return attempt.status === 'QUEUED' && current !== null && release.versionCode <= current;
}

async function offerOrCreate(db: Db, deviceId: string, now: Date): Promise<PendingUpdate | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(device).where(eq(device.id, deviceId)).for('update');
    if (!row) return null;
    const active = await findActive(tx, deviceId, now);
    if (active && !isStaleQueued(active, row.fwVersion)) return active;
    if (active) {
      await tx
        .update(firmwareUpdateAttempt)
        .set({ status: 'CANCELLED' })
        .where(eq(firmwareUpdateAttempt.id, active.attempt.id));
    }
    if (!row.autoUpdate || (await hasActive(tx, deviceId))) return null;

    const tried = await tx
      .select({ releaseId: firmwareUpdateAttempt.releaseId })
      .from(firmwareUpdateAttempt)
      .where(
        and(
          eq(firmwareUpdateAttempt.deviceId, deviceId),
          inArray(firmwareUpdateAttempt.status, ['FINISHED', 'TIMED_OUT', 'CANCELLED']),
        ),
      );
    const release = await findCompatible(
      tx,
      row.fwVersion,
      undefined,
      tried.map((t) => t.releaseId),
    );
    if (!release) return null;
    const [attempt] = await tx
      .insert(firmwareUpdateAttempt)
      .values({ deviceId, releaseId: release.id, requestedBy: null, createdAt: now })
      .returning();
    return { attempt: attempt!, release };
  });
}

export async function pendingUpdate(deps: Deps, deviceId: string): Promise<PendingUpdate | null> {
  const now = deps.clock.now();
  try {
    return await offerOrCreate(deps.db, deviceId, now);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return findActive(deps.db, deviceId, now);
  }
}
