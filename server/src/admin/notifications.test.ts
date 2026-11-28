import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { seedDelivery, seedWebhookDelivery } from '../../test/deliveries.ts';
import { appUser, delivery, outage } from '../db/schema/index.ts';
import { loadNotifications, RECENT_FAILURES_LIMIT } from './notifications.ts';

const NOW = new Date('2026-11-28T12:00:00Z');
const at = (iso: string) => new Date(iso);

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
});

describe('loadNotifications queue', () => {
  it('counts queued, retrying and due per channel type', async () => {
    const { user } = await seedDelivery(t.db, {
      nextAttemptAt: at('2026-11-28T11:00:00Z'),
    });
    await seedDelivery(t.db, {
      user,
      nextAttemptAt: at('2026-11-28T11:30:00Z'),
    });
    await seedDelivery(t.db, {
      user,
      nextAttemptAt: at('2026-11-28T13:00:00Z'),
    });
    await seedDelivery(t.db, {
      user,
      status: 'RETRYING',
      nextAttemptAt: at('2026-11-28T11:45:00Z'),
    });
    await seedDelivery(t.db, { user, status: 'SENT' });
    const { queue } = await loadNotifications(t.db, NOW);
    expect(queue).toEqual([
      {
        type: 'TELEGRAM_PLATFORM',
        queued: 3,
        retrying: 1,
        due: 3,
        oldest_due_at: '2026-11-28T11:00:00.000Z',
      },
      { type: 'WEBHOOK', queued: 0, retrying: 0, due: 0, oldest_due_at: null },
    ]);
  });
});

describe('loadNotifications failures', () => {
  it('counts failures in the last 24 hours', async () => {
    const user = await createUser(t.db);
    for (const iso of [
      '2026-11-28T11:00:00Z',
      '2026-11-28T00:00:00Z',
      '2026-11-27T13:00:00Z',
      '2026-11-26T12:00:00Z',
    ]) {
      const seeded = await seedDelivery(t.db, { user, status: 'FAILED' });
      await t.db
        .update(delivery)
        .set({ lastAttemptAt: at(iso) })
        .where(eq(delivery.id, seeded.delivery.id));
    }
    const result = await loadNotifications(t.db, NOW);
    expect(result.failures_24h).toBe(3);
    expect(result.recent_failures).toHaveLength(4);
  });

  it('orders by last attempt and carries the device name', async () => {
    const user = await createUser(t.db);
    const older = await seedWebhookDelivery(t.db, {
      user,
      status: 'FAILED',
      attempts: 8,
      deviceOverrides: { name: 'Garage' },
    });
    const newer = await seedDelivery(t.db, {
      user,
      status: 'FAILED',
      deviceOverrides: { name: 'Home' },
    });
    await t.db
      .update(delivery)
      .set({ lastAttemptAt: at('2026-11-28T09:00:00Z'), lastError: 'HTTP 500' })
      .where(eq(delivery.id, older.delivery.id));
    await t.db
      .update(delivery)
      .set({ lastAttemptAt: at('2026-11-28T10:00:00Z') })
      .where(eq(delivery.id, newer.delivery.id));
    const { recent_failures } = await loadNotifications(t.db, NOW);
    expect(recent_failures.map((f) => f.device.name)).toEqual(['Home', 'Garage']);
    expect(recent_failures[1]).toMatchObject({
      id: older.delivery.id,
      channel_type: 'WEBHOOK',
      event: 'device.offline',
      attempts: 8,
      last_error: 'HTTP 500',
      last_attempt_at: '2026-11-28T09:00:00.000Z',
      device: { id: older.device.id, name: 'Garage' },
    });
  });

  it('returns at most the newest 50 and no channel secrets or payload', async () => {
    const seed = await seedDelivery(t.db, { status: 'FAILED' });
    const outages = await t.db
      .insert(outage)
      .values(
        Array.from({ length: 59 }, (_, i) => ({
          deviceId: seed.device.id,
          type: 'OUTAGE' as const,
          startedAt: new Date(NOW.getTime() - (i + 1) * 3_600_000),
          endedAt: new Date(NOW.getTime() - (i + 1) * 3_600_000 + 60_000),
          cause: 'UNKNOWN' as const,
          kind: 'SHORT' as const,
        })),
      )
      .returning({ id: outage.id });
    await t.db.insert(delivery).values(
      outages.map((o, i) => ({
        outageId: o.id,
        channelId: seed.channel.id,
        event: 'device.offline',
        payload: {},
        status: 'FAILED',
        lastAttemptAt: new Date(NOW.getTime() - (i + 1) * 60_000),
      })),
    );
    const { recent_failures } = await loadNotifications(t.db, NOW);
    expect(recent_failures).toHaveLength(RECENT_FAILURES_LIMIT);
    const json = JSON.stringify(recent_failures);
    for (const key of ['webhook_url', 'telegram_chat_id', 'payload']) {
      expect(json).not.toContain(key);
    }
  });
});
