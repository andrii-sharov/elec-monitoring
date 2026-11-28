import type { DeviceRole, ResetReason } from '@elec/shared';
import { and, asc, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Executor } from '../db/client.ts';
import {
  device,
  deviceBoot,
  deviceViewer,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import type { DeviceRow } from './access.ts';

export type OutageRow = typeof outage.$inferSelect;
export type AttemptRow = typeof firmwareUpdateAttempt.$inferSelect;

export type DeviceView = {
  device: DeviceRow;
  role: DeviceRole;
  resetReason: ResetReason | null;
  openOutage: OutageRow | null;
  lastUpdate: { attempt: AttemptRow; version: string } | null;
};

async function selectViews(db: Executor, where: SQL | undefined) {
  const rows = await db
    .select({ device, resetReason: deviceBoot.resetReason, openOutage: outage })
    .from(device)
    .leftJoin(
      deviceBoot,
      and(eq(deviceBoot.deviceId, device.id), eq(deviceBoot.bootId, device.bootId)),
    )
    .leftJoin(outage, and(eq(outage.deviceId, device.id), isNull(outage.endedAt)))
    .where(where)
    .orderBy(asc(device.createdAt), asc(device.id));
  return rows.map((row) => ({ ...row, lastUpdate: null }));
}

async function findLastUpdate(db: Executor, deviceId: string): Promise<DeviceView['lastUpdate']> {
  const [row] = await db
    .select({ attempt: firmwareUpdateAttempt, version: firmwareRelease.version })
    .from(firmwareUpdateAttempt)
    .innerJoin(firmwareRelease, eq(firmwareRelease.id, firmwareUpdateAttempt.releaseId))
    .where(eq(firmwareUpdateAttempt.deviceId, deviceId))
    .orderBy(desc(firmwareUpdateAttempt.createdAt), desc(firmwareUpdateAttempt.id))
    .limit(1);
  return row ?? null;
}

export async function findDeviceView(
  db: Executor,
  deviceId: string,
  role: DeviceRole,
): Promise<DeviceView | null> {
  const [row] = await selectViews(db, eq(device.id, deviceId));
  if (!row) return null;
  return { ...row, role, lastUpdate: await findLastUpdate(db, deviceId) };
}

export async function findDeviceViews(db: Executor, userId: string): Promise<DeviceView[]> {
  const rows = await selectViews(
    db,
    or(
      eq(device.ownerId, userId),
      sql`exists (select 1 from ${deviceViewer} where ${deviceViewer.deviceId} = ${device.id} and ${deviceViewer.userId} = ${userId})`,
    ),
  );
  return rows.map((row) => ({
    ...row,
    role: row.device.ownerId === userId ? ('OWNER' as const) : ('VIEWER' as const),
  }));
}

export async function accessibleDeviceIds(db: Executor, userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: device.id })
    .from(device)
    .where(
      or(
        eq(device.ownerId, userId),
        sql`exists (select 1 from ${deviceViewer} where ${deviceViewer.deviceId} = ${device.id} and ${deviceViewer.userId} = ${userId})`,
      ),
    );
  return new Set(rows.map((row) => row.id));
}
