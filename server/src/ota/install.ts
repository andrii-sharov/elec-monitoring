import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { device, firmwareUpdateAttempt } from '../db/schema/index.ts';
import type { AttemptRow } from '../devices/queries.ts';
import { findCompatible } from '../firmware/releases.ts';
import { HttpError } from '../http/errors.ts';

type QueueInput = { deviceId: string; userId: string; version?: string; now: Date };

export function isUniqueViolation(err: unknown): boolean {
  const code = err as { code?: string; cause?: { code?: string } };
  return code.code === '23505' || code.cause?.code === '23505';
}

async function lockDevice(tx: Parameters<Parameters<Db['transaction']>[0]>[0], deviceId: string) {
  const [row] = await tx
    .select({ fwVersion: device.fwVersion })
    .from(device)
    .where(eq(device.id, deviceId))
    .for('update');
  if (!row) throw new HttpError(404, 'not_found', 'Device not found');
  return row;
}

export async function queueInstall(
  db: Db,
  { deviceId, userId, version, now }: QueueInput,
): Promise<{ attempt: AttemptRow; version: string }> {
  try {
    return await db.transaction(async (tx) => {
      const { fwVersion } = await lockDevice(tx, deviceId);
      const [active] = await tx
        .select({ id: firmwareUpdateAttempt.id })
        .from(firmwareUpdateAttempt)
        .where(
          and(
            eq(firmwareUpdateAttempt.deviceId, deviceId),
            inArray(firmwareUpdateAttempt.status, ['QUEUED', 'INSTALLING']),
          ),
        );
      if (active) throw new HttpError(409, 'conflict', 'A firmware update is already in progress');
      const release = await findCompatible(tx, fwVersion, version);
      if (!release) throw new HttpError(409, 'conflict', 'No compatible firmware version');
      const [attempt] = await tx
        .insert(firmwareUpdateAttempt)
        .values({ deviceId, releaseId: release.id, requestedBy: userId, createdAt: now })
        .returning();
      return { attempt: attempt!, version: release.version };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'conflict', 'A firmware update is already in progress');
    }
    throw err;
  }
}

export async function cancelInstall(db: Db, { deviceId }: { deviceId: string; now: Date }) {
  await db.transaction(async (tx) => {
    await lockDevice(tx, deviceId);
    const [active] = await tx
      .select()
      .from(firmwareUpdateAttempt)
      .where(
        and(
          eq(firmwareUpdateAttempt.deviceId, deviceId),
          inArray(firmwareUpdateAttempt.status, ['QUEUED', 'INSTALLING']),
        ),
      );
    if (!active) throw new HttpError(404, 'not_found', 'No queued firmware update');
    if (active.status === 'INSTALLING') {
      throw new HttpError(409, 'conflict', 'The firmware update has already started');
    }
    await tx
      .update(firmwareUpdateAttempt)
      .set({ status: 'CANCELLED' })
      .where(eq(firmwareUpdateAttempt.id, active.id));
  });
}
