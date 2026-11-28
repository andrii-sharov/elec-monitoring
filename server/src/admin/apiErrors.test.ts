import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { FakeClock, silentLogger } from '../../test/fakes.ts';
import type { Db } from '../db/client.ts';
import { apiErrorMinute } from '../db/schema/index.ts';
import { createApiErrorRecorder } from './apiErrors.ts';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(apiErrorMinute);
});

describe('createApiErrorRecorder', () => {
  test('counts errors within the same UTC minute in one row', async () => {
    const clock = new FakeClock(new Date('2026-11-21T10:15:20Z'));
    const recorder = createApiErrorRecorder(t.db, clock, 'host:1', silentLogger());
    await recorder.record();
    clock.set(new Date('2026-11-21T10:15:59Z'));
    await recorder.record();
    const rows = await t.db.select().from(apiErrorMinute);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.minute).toEqual(new Date('2026-11-21T10:15:00Z'));
    expect(rows[0]!.instanceId).toBe('host:1');
    expect(rows[0]!.count).toBe(2);
  });

  test('starts a new row in the next minute', async () => {
    const clock = new FakeClock(new Date('2026-11-21T10:15:59Z'));
    const recorder = createApiErrorRecorder(t.db, clock, 'host:1', silentLogger());
    await recorder.record();
    clock.set(new Date('2026-11-21T10:16:00Z'));
    await recorder.record();
    expect(await t.db.select().from(apiErrorMinute)).toHaveLength(2);
  });

  test('resolves and logs once when the insert throws', async () => {
    const logger = silentLogger();
    const db = {
      insert: () => {
        throw new Error('db down');
      },
    } as unknown as Db;
    const recorder = createApiErrorRecorder(db, new FakeClock(new Date()), 'host:1', logger);
    await expect(recorder.record()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
