import { expect, test } from 'vitest';
import {
  createPublicLinkBodySchema,
  publicLinkPatchSchema,
  publicOutageItemSchema,
  publicStatusSchema,
} from './publicLinks.ts';

const status = {
  name: 'Home',
  level: 'PEOPLE',
  state: 'OFFLINE',
  state_since: '2026-12-03T08:10:00Z',
  last_seen_at: '2026-12-03T08:09:41Z',
  open_outage: {
    id: '1',
    type: 'OUTAGE',
    started_at: '2026-12-03T08:10:00Z',
    ended_at: null,
    duration_s: null,
    cause: null,
    kind: null,
  },
  people: [
    { name: 'John', role: 'OWNER' },
    { name: 'Johnny', role: 'VIEWER' },
  ],
};

test('create body accepts a bare level and a full body', () => {
  expect(createPublicLinkBodySchema.safeParse({ level: 'STATE' }).success).toBe(true);
  const parsed = createPublicLinkBodySchema.parse({
    level: 'PEOPLE',
    label: ' Home ',
    expires_in_days: 7,
  });
  expect(parsed.label).toBe('Home');
});

test.each([
  { level: 'ALL' },
  { level: 'STATE', expires_in_days: 0 },
  { level: 'STATE', expires_in_days: 366 },
  { level: 'STATE', label: '' },
  { level: 'STATE', foo: 1 },
])('create body rejects %o', (input) => {
  expect(createPublicLinkBodySchema.safeParse(input).success).toBe(false);
});

test('patch cannot change the expiry', () => {
  expect(publicLinkPatchSchema.safeParse({ expires_in_days: 7 }).success).toBe(false);
  expect(publicLinkPatchSchema.safeParse({ level: 'HISTORY', label: null }).success).toBe(true);
});

test('public status parses the documented shape', () => {
  expect(publicStatusSchema.safeParse(status).success).toBe(true);
  expect(publicStatusSchema.safeParse({ ...status, level: 'STATE', people: null }).success).toBe(
    true,
  );
});

test('public status strips contact details from people', () => {
  const parsed = publicStatusSchema.parse({
    ...status,
    people: [{ name: 'John', role: 'OWNER', email: 'x' }],
  });
  expect(parsed.people?.[0]).not.toHaveProperty('email');
});

test('public outage item has no ota_attempt_id', () => {
  expect(publicOutageItemSchema.shape).not.toHaveProperty('ota_attempt_id');
});
