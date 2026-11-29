import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { outage } from '../db/schema/index.ts';
import type { NotificationQueue } from '../notifications/queue.ts';
import type { CloseOutageEvent } from './plan.ts';

export async function closeOutage(
  notifications: NotificationQueue,
  tx: Tx,
  deviceId: string,
  open: { startedAt: Date } | undefined,
  event: CloseOutageEvent,
  now: Date,
): Promise<void> {
  const startedAt = open?.startedAt ?? now;
  const endedAt = startedAt.getTime() > now.getTime() ? startedAt : now;
  await tx
    .update(outage)
    .set({ endedAt, cause: event.cause, kind: event.kind })
    .where(eq(outage.id, event.outageId));
  const closed = { deviceId, outageId: event.outageId };
  if (event.notify === 'RECOVERY') await notifications.recovery(tx, closed);
  else await notifications.summary(tx, closed);
}
