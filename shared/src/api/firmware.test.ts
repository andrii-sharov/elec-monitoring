import { describe, expect, test } from 'vitest';
import { deviceSchema, firmwareInstallBodySchema, firmwareUpdateSchema } from './devices.ts';

const update = {
  attempt_id: 'a',
  version: '2.2.0',
  status: 'CANCELLED',
  window_ends_at: null,
  outcome: null,
  finished_at: null,
};

describe('firmwareUpdateSchema', () => {
  test('parses a cancelled attempt', () => {
    expect(firmwareUpdateSchema.safeParse(update).success).toBe(true);
  });

  test('rejects an unknown status', () => {
    expect(firmwareUpdateSchema.safeParse({ ...update, status: 'DONE' }).success).toBe(false);
  });
});

describe('firmwareInstallBodySchema', () => {
  test.each([{}, { version: '2.2.0' }])('accepts %j', (body) => {
    expect(firmwareInstallBodySchema.safeParse(body).success).toBe(true);
  });

  test.each([{ version: '' }, { foo: 1 }])('rejects %j', (body) => {
    expect(firmwareInstallBodySchema.safeParse(body).success).toBe(false);
  });
});

test('a device may have no firmware update', () => {
  expect(deviceSchema.shape.firmware.shape.update.safeParse(null).success).toBe(true);
});
