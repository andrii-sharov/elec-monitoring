import { channelTypes, type ChannelType, type DeliveryEvent } from '@elec/shared';
import type { AdminNotifications } from '@elec/shared/api';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { delivery, device, notificationChannel, outage } from '../db/schema/index.ts';

export const RECENT_FAILURES_LIMIT = 50;

const DAY_MS = 24 * 3_600_000;

async function loadQueue(db: Db, now: Date): Promise<AdminNotifications['queue']> {
  const rows = await db
    .select({
      type: notificationChannel.type,
      queued: sql<number>`count(*) filter (where ${delivery.status} = 'QUEUED')::int`,
      retrying: sql<number>`count(*) filter (where ${delivery.status} = 'RETRYING')::int`,
      due: sql<number>`count(*) filter (where ${delivery.nextAttemptAt} <= ${now.toISOString()}::timestamptz)::int`,
      oldestDueAt: sql<Date | null>`min(${delivery.nextAttemptAt}) filter (where ${delivery.nextAttemptAt} <= ${now.toISOString()}::timestamptz)`,
    })
    .from(delivery)
    .innerJoin(notificationChannel, eq(notificationChannel.id, delivery.channelId))
    .where(sql`${delivery.status} in ('QUEUED', 'RETRYING')`)
    .groupBy(notificationChannel.type);
  return channelTypes.map((type) => {
    const row = rows.find((r) => r.type === type);
    return {
      type,
      queued: row?.queued ?? 0,
      retrying: row?.retrying ?? 0,
      due: row?.due ?? 0,
      oldest_due_at: row?.oldestDueAt ? new Date(row.oldestDueAt).toISOString() : null,
    };
  });
}

async function loadFailures(
  db: Db,
  now: Date,
): Promise<Pick<AdminNotifications, 'failures_24h' | 'recent_failures'>> {
  const since = new Date(now.getTime() - DAY_MS);
  const [counted, recent] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(delivery)
      .where(and(eq(delivery.status, 'FAILED'), gte(delivery.lastAttemptAt, since))),
    db
      .select({
        id: delivery.id,
        channelType: notificationChannel.type,
        event: delivery.event,
        attempts: delivery.attempts,
        lastError: delivery.lastError,
        lastAttemptAt: delivery.lastAttemptAt,
        createdAt: delivery.createdAt,
        deviceId: device.id,
        deviceName: device.name,
      })
      .from(delivery)
      .innerJoin(notificationChannel, eq(notificationChannel.id, delivery.channelId))
      .innerJoin(outage, eq(outage.id, delivery.outageId))
      .innerJoin(device, eq(device.id, outage.deviceId))
      .where(eq(delivery.status, 'FAILED'))
      .orderBy(desc(delivery.lastAttemptAt), desc(delivery.id))
      .limit(RECENT_FAILURES_LIMIT),
  ]);
  return {
    failures_24h: counted[0]?.n ?? 0,
    recent_failures: recent.map((r) => ({
      id: r.id,
      channel_type: r.channelType as ChannelType,
      event: r.event as DeliveryEvent,
      attempts: r.attempts,
      last_error: r.lastError,
      last_attempt_at: r.lastAttemptAt?.toISOString() ?? null,
      created_at: r.createdAt.toISOString(),
      device: { id: r.deviceId, name: r.deviceName },
    })),
  };
}

export async function loadNotifications(db: Db, now: Date): Promise<AdminNotifications> {
  const [queue, failures] = await Promise.all([loadQueue(db, now), loadFailures(db, now)]);
  return { queue, ...failures };
}
