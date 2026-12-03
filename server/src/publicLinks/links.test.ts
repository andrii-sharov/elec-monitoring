import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createUser } from '../../test/auth.ts';
import { createTestDb, type TestDb } from '../../test/db.ts';
import { createDevice } from '../../test/devices.ts';
import { FakeClock } from '../../test/fakes.ts';
import { appUser, publicLink } from '../db/schema/index.ts';
import { sha256 } from '../lib/crypto.ts';
import { createPublicLink, isLinkExpired } from './links.ts';

let t: TestDb;
let clock: FakeClock;
let deviceId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  clock = new FakeClock(new Date('2026-12-03T10:00:00Z'));
  const owner = await createUser(t.db, {
    email: 'john@example.com',
    name: 'John',
  });
  deviceId = (await createDevice(t.db, owner.id, { name: 'Home' })).id;
});

const create = (expiresInDays: number | null = null) =>
  t.db.transaction((tx) =>
    createPublicLink(tx, clock, {
      deviceId,
      level: 'HISTORY',
      label: null,
      expiresInDays,
    }),
  );

const bulk = (count: number, expiresAt: Date | null) =>
  t.db.insert(publicLink).values(
    Array.from({ length: count }, () => ({
      deviceId,
      tokenHash: sha256(crypto.randomUUID()),
      level: 'STATE' as const,
      expiresAt,
    })),
  );

describe('createPublicLink', () => {
  test('sets the expiry from the days, or none', async () => {
    expect((await create(7)).link.expiresAt?.toISOString()).toBe('2026-12-10T10:00:00.000Z');
    expect((await create(null)).link.expiresAt).toBeNull();
  });

  test('returns a 43 char token whose hash is stored', async () => {
    const { link, token } = await create();
    expect(token).toHaveLength(43);
    expect(link.tokenHash).toEqual(sha256(token));
  });

  test('refuses an 11th unexpired link', async () => {
    await bulk(10, null);
    await expect(create()).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    });
  });

  test('expired links do not count', async () => {
    await bulk(9, new Date('2026-12-04T00:00:00Z'));
    await bulk(3, new Date('2026-12-03T09:00:00Z'));
    await expect(create()).resolves.toBeDefined();
  });
});

describe('isLinkExpired', () => {
  test('is true exactly at expiresAt', async () => {
    const { link } = await create(1);
    const at = link.expiresAt!;
    expect(isLinkExpired(link, new Date(at.getTime() - 1))).toBe(false);
    expect(isLinkExpired(link, at)).toBe(true);
    expect(isLinkExpired({ ...link, expiresAt: null }, at)).toBe(false);
  });
});
