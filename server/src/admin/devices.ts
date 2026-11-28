import { deviceStates, updateStatuses } from '@elec/shared';
import type {
  AdminDevice,
  AdminDeviceDetail,
  AdminDevicesPage,
  AdminDevicesQuery,
  AdminDevicesSummary,
} from '@elec/shared/api';
import { and, count, desc, eq, ilike, like, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import {
  appUser,
  device,
  deviceViewer,
  firmwareRelease,
  firmwareUpdateAttempt,
  outage,
} from '../db/schema/index.ts';
import { toOutageItem } from '../http/devices/views.ts';
import { cursorDateSchema, encodeCursor, parseCursor } from '../http/pagination.ts';

const RECENT_OUTAGES = 10;
const RECENT_UPDATES = 5;

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

type Status = (typeof updateStatuses)[number];

export async function loadDevicesSummary(db: Db): Promise<AdminDevicesSummary> {
  const [states, versions] = await Promise.all([
    db.select({ state: device.state, count: count() }).from(device).groupBy(device.state),
    db
      .select({ version: device.fwVersion, count: count() })
      .from(device)
      .groupBy(device.fwVersion)
      .orderBy(desc(count()), sql`${device.fwVersion} asc nulls last`),
  ]);
  const byState = Object.fromEntries(deviceStates.map((s) => [s, 0])) as Record<
    (typeof deviceStates)[number],
    number
  >;
  for (const row of states) byState[row.state] = row.count;
  return {
    total: states.reduce((sum, row) => sum + row.count, 0),
    by_state: byState,
    by_firmware: versions.map((row) => ({
      version: row.version,
      count: row.count,
    })),
  };
}

const lastAttempt = (db: Db) =>
  db
    .select({
      status: firmwareUpdateAttempt.status,
      outcome: firmwareUpdateAttempt.outcome,
      toVersion: firmwareRelease.version,
      finishedAt: firmwareUpdateAttempt.finishedAt,
    })
    .from(firmwareUpdateAttempt)
    .innerJoin(firmwareRelease, eq(firmwareRelease.id, firmwareUpdateAttempt.releaseId))
    .where(eq(firmwareUpdateAttempt.deviceId, device.id))
    .orderBy(desc(firmwareUpdateAttempt.createdAt))
    .limit(1)
    .as('last_attempt');

function selectDevices(db: Db) {
  const last = lastAttempt(db);
  return db
    .select({
      device,
      owner: appUser,
      lastStatus: last.status,
      lastOutcome: last.outcome,
      lastToVersion: last.toVersion,
      lastFinishedAt: last.finishedAt,
    })
    .from(device)
    .innerJoin(appUser, eq(appUser.id, device.ownerId))
    .leftJoinLateral(last, sql`true`);
}

type DeviceRow = Awaited<ReturnType<typeof selectDevices>>[number];

function toAdminDevice({ device: d, owner, ...last }: DeviceRow): AdminDevice {
  return {
    id: d.id,
    name: d.name,
    state: d.state,
    state_since: d.stateSince.toISOString(),
    last_seen_at: d.lastSeenAt?.toISOString() ?? null,
    fw_version: d.fwVersion,
    created_at: d.createdAt.toISOString(),
    owner: {
      id: owner.id,
      name: owner.name,
      email: owner.email,
      phone: owner.phone,
    },
    last_update: last.lastStatus
      ? {
          status: last.lastStatus as Status,
          outcome: last.lastOutcome,
          to_version: last.lastToVersion!,
          finished_at: last.lastFinishedAt?.toISOString() ?? null,
        }
      : null,
  };
}

function searchCondition(q: string): SQL {
  if (z.uuid().safeParse(q).success) return eq(device.id, q.toLowerCase());
  const escaped = escapeLike(q);
  return or(
    ilike(device.name, `%${escaped}%`),
    ilike(appUser.email, `${escaped}%`),
    like(appUser.phone, `${escaped}%`),
  )!;
}

export async function searchDevices(db: Db, query: AdminDevicesQuery): Promise<AdminDevicesPage> {
  const conditions: SQL[] = [];
  if (query.q) conditions.push(searchCondition(query.q));
  if (query.state) conditions.push(eq(device.state, query.state));
  if (query.firmware) conditions.push(eq(device.fwVersion, query.firmware));
  if (query.cursor) {
    const [createdAt, id] = parseCursor(query.cursor, z.tuple([cursorDateSchema, z.uuid()]));
    conditions.push(
      sql`(${device.createdAt}, ${device.id}) < (${new Date(createdAt).toISOString()}::timestamptz, ${id}::uuid)`,
    );
  }
  const rows = await selectDevices(db)
    .where(and(...conditions))
    .orderBy(desc(device.createdAt), desc(device.id))
    .limit(query.limit + 1);
  const items = rows.slice(0, query.limit);
  const last = items.at(-1)?.device;
  return {
    items: items.map(toAdminDevice),
    next_cursor:
      rows.length > query.limit && last
        ? encodeCursor([last.createdAt.toISOString(), last.id])
        : null,
  };
}

export async function loadDeviceDetail(db: Db, id: string): Promise<AdminDeviceDetail | null> {
  const [row] = await selectDevices(db).where(eq(device.id, id));
  if (!row) return null;
  const [[viewers], outages, updates] = await Promise.all([
    db.select({ count: count() }).from(deviceViewer).where(eq(deviceViewer.deviceId, id)),
    db
      .select()
      .from(outage)
      .where(eq(outage.deviceId, id))
      .orderBy(desc(outage.startedAt), desc(outage.id))
      .limit(RECENT_OUTAGES),
    db
      .select({
        attempt: firmwareUpdateAttempt,
        toVersion: firmwareRelease.version,
      })
      .from(firmwareUpdateAttempt)
      .innerJoin(firmwareRelease, eq(firmwareRelease.id, firmwareUpdateAttempt.releaseId))
      .where(eq(firmwareUpdateAttempt.deviceId, id))
      .orderBy(desc(firmwareUpdateAttempt.createdAt), desc(firmwareUpdateAttempt.id))
      .limit(RECENT_UPDATES),
  ]);
  const d = row.device;
  return {
    ...toAdminDevice(row),
    viewers: viewers?.count ?? 0,
    settings: {
      ping_interval_s: d.pingIntervalS,
      offline_timeout_s: d.offlineTimeoutS,
      settings_version: d.settingsVersion,
      applied_settings_version: d.appliedSettingsVersion,
      auto_update: d.autoUpdate,
    },
    telemetry: { rssi: d.rssi, uptime_s: d.uptimeS, boot_id: d.bootId },
    recent_outages: outages.map(toOutageItem),
    recent_updates: updates.map(({ attempt, toVersion }) => ({
      id: attempt.id,
      status: attempt.status as Status,
      outcome: attempt.outcome,
      to_version: toVersion,
      running_version: attempt.runningVersion,
      created_at: attempt.createdAt.toISOString(),
      started_at: attempt.startedAt?.toISOString() ?? null,
      finished_at: attempt.finishedAt?.toISOString() ?? null,
    })),
  };
}
