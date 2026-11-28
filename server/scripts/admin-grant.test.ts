import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createUser } from '../test/auth.ts';
import { createTestDb, type TestDb } from '../test/db.ts';
import { appUser } from '../src/db/schema/index.ts';
import { setAdmin } from './admin-grant.ts';

let t: TestDb;
let emailUserId: string;
let phoneUserId: string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.delete(appUser);
  emailUserId = (await createUser(t.db, { email: 'john@example.com' })).id;
  phoneUserId = (await createUser(t.db, { phone: '+380501234567' })).id;
});

async function isAdmin(id: string) {
  const [row] = await t.db.select().from(appUser).where(eq(appUser.id, id));
  return row?.isAdmin;
}

describe('setAdmin', () => {
  test('grants by case-insensitive email, then reports unchanged', async () => {
    expect(await setAdmin(t.db, 'John@Example.com', true)).toBe('updated');
    expect(await isAdmin(emailUserId)).toBe(true);
    expect(await setAdmin(t.db, 'John@Example.com', true)).toBe('unchanged');
  });

  test('revokes by phone', async () => {
    await t.db.update(appUser).set({ isAdmin: true }).where(eq(appUser.id, phoneUserId));
    expect(await setAdmin(t.db, '+380501234567', false)).toBe('updated');
    expect(await isAdmin(phoneUserId)).toBe(false);
  });

  test('answers not_found for an unknown email', async () => {
    expect(await setAdmin(t.db, 'nobody@example.com', true)).toBe('not_found');
  });

  test('answers not_found for an invalid phone without throwing', async () => {
    expect(await setAdmin(t.db, 'not-a-phone', true)).toBe('not_found');
  });
});
