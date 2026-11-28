import type { AdminHealth, AdminWorker } from '@elec/shared/api';
import { gte, inArray, max, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { apiErrorMinute, workerHeartbeat } from '../db/schema/index.ts';
import type { Instance } from '../lib/instance.ts';
import { WORKER_NAMES } from '../worker/names.ts';

export const WORKER_STALE_S = 30;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const seconds = (ms: number) => Math.max(0, Math.floor(ms / 1000));

async function loadWorkers(db: Db, now: Date): Promise<AdminWorker[]> {
  const rows = await db
    .select()
    .from(workerHeartbeat)
    .where(inArray(workerHeartbeat.worker, [...WORKER_NAMES]));
  return WORKER_NAMES.map((worker) => {
    const row = rows.find((r) => r.worker === worker);
    if (!row) {
      return { worker, instance_id: null, beat_at: null, age_s: null, status: 'MISSING' };
    }
    const ageMs = now.getTime() - row.beatAt.getTime();
    return {
      worker,
      instance_id: row.instanceId,
      beat_at: row.beatAt.toISOString(),
      age_s: seconds(ageMs),
      status: ageMs <= WORKER_STALE_S * 1000 ? 'OK' : 'STALE',
    };
  });
}

async function loadErrors(db: Db, now: Date): Promise<AdminHealth['errors']> {
  const hourAgo = new Date(now.getTime() - HOUR_MS).toISOString();
  const [row] = await db
    .select({
      lastHour: sql<number>`coalesce(sum(${apiErrorMinute.count}) filter (where ${apiErrorMinute.minute} >= ${hourAgo}::timestamptz), 0)::int`,
      last24h: sql<number>`coalesce(sum(${apiErrorMinute.count}), 0)::int`,
      lastErrorAt: max(apiErrorMinute.minute),
    })
    .from(apiErrorMinute)
    .where(gte(apiErrorMinute.minute, new Date(now.getTime() - DAY_MS)));
  return {
    last_hour: row?.lastHour ?? 0,
    last_24h: row?.last24h ?? 0,
    last_error_at: row?.lastErrorAt?.toISOString() ?? null,
  };
}

export async function loadHealth(
  db: Db,
  now: Date,
  instance: Instance,
  latencyMs: number,
): Promise<AdminHealth> {
  const [workers, errors] = await Promise.all([loadWorkers(db, now), loadErrors(db, now)]);
  return {
    status: workers.every((w) => w.status === 'OK') ? 'OK' : 'DEGRADED',
    instance: {
      id: instance.id,
      started_at: instance.startedAt.toISOString(),
      uptime_s: seconds(now.getTime() - instance.startedAt.getTime()),
    },
    database: { latency_ms: latencyMs },
    workers,
    errors,
  };
}
