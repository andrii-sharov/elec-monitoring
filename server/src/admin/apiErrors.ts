import { sql } from 'drizzle-orm';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/client.ts';
import { apiErrorMinute } from '../db/schema/index.ts';
import type { Logger } from '../logger.ts';

export const API_ERROR_RETENTION_DAYS = 7;
const MINUTE_MS = 60_000;

export interface ApiErrorRecorder {
  record(): Promise<void>;
}

export function createApiErrorRecorder(
  db: Db,
  clock: Clock,
  instanceId: string,
  logger: Logger,
): ApiErrorRecorder {
  return {
    async record() {
      try {
        const minute = new Date(Math.floor(clock.now().getTime() / MINUTE_MS) * MINUTE_MS);
        await db
          .insert(apiErrorMinute)
          .values({ minute, instanceId, count: 1 })
          .onConflictDoUpdate({
            target: [apiErrorMinute.minute, apiErrorMinute.instanceId],
            set: { count: sql`${apiErrorMinute.count} + 1` },
          });
      } catch (err) {
        logger.error('failed to record api error', err);
      }
    },
  };
}
