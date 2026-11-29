import type { FirmwareUpdate } from '@elec/shared/api';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { deviceFixture, meFixture } from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';
const id = '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01';

const update: FirmwareUpdate = {
  attempt_id: 'a1',
  version: '2.2.0',
  status: 'QUEUED',
  window_ends_at: null,
  outcome: null,
  finished_at: null,
};

function serveDevice(overrides: Parameters<typeof deviceFixture>[0] = {}) {
  server.use(
    http.get(`${base}/api/v1/devices/${id}`, () => HttpResponse.json(deviceFixture(overrides))),
  );
}

function firmware(patch: Partial<FirmwareUpdate>, available: string | null = null) {
  return { firmware: { version: '2.0.0', available, update: { ...update, ...patch } } };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-21T18:42:00Z'));
  server.use(
    http.get(`${base}/api/v1/channels`, () => HttpResponse.json({ items: [] })),
    http.get(`${base}/api/v1/devices/${id}/channels`, () => HttpResponse.json({ channel_ids: [] })),
    http.get(`${base}/api/v1/devices/${id}/outages`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

test('an available release is installed with an empty body', async () => {
  serveDevice({ firmware: { version: '2.0.0', available: '2.2.0', update: null } });
  const bodies: unknown[] = [];
  server.use(
    http.post(`${base}/api/v1/devices/${id}/firmware-update`, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(update, { status: 202 });
    }),
  );
  const { user } = renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Firmware 2.2.0 is available. You have 2.0.0.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Install' }));
  await vi.waitFor(() => expect(bodies).toEqual([{}]));
});

test('a queued update can be cancelled', async () => {
  serveDevice(firmware({ status: 'QUEUED' }));
  let cancelled = false;
  server.use(
    http.delete(`${base}/api/v1/devices/${id}/firmware-update`, () => {
      cancelled = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(
    await screen.findByText('Update to 2.2.0 queued. It starts when the device checks in.'),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await vi.waitFor(() => expect(cancelled).toBe(true));
});

test('an installing update shows the deadline and no action', async () => {
  serveDevice(firmware({ status: 'INSTALLING', window_ends_at: '2026-11-21T18:52:00Z' }));
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Installing 2.2.0. Done by 20:52.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
});

test('a recent success is reported', async () => {
  serveDevice(
    firmware({ status: 'FINISHED', outcome: 'SUCCEEDED', finished_at: '2026-11-21T18:30:00Z' }),
  );
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Updated to 2.2.0.')).toBeVisible();
});

test('a late success after the deadline is reported as updated without Retry', async () => {
  serveDevice(
    firmware(
      { status: 'TIMED_OUT', outcome: 'SUCCEEDED', finished_at: '2026-11-21T18:30:00Z' },
      null,
    ),
  );
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Updated to 2.2.0.')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('a late failure after the deadline names the outcome', async () => {
  serveDevice(
    firmware({ status: 'TIMED_OUT', outcome: 'FAILED', finished_at: '2026-11-21T18:30:00Z' }),
  );
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Update to 2.2.0 failed: Failed.')).toBeVisible();
});

test('a success older than a day falls back to nothing', async () => {
  serveDevice(
    firmware({ status: 'FINISHED', outcome: 'SUCCEEDED', finished_at: '2026-11-20T10:00:00Z' }),
  );
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByRole('button', { name: 'Router work' })).toBeVisible();
  expect(screen.queryByText(/Updated to/)).toBeNull();
});

test('a timed out update can be retried for the same version', async () => {
  serveDevice(firmware({ status: 'TIMED_OUT', finished_at: '2026-11-21T18:30:00Z' }, '2.3.0'));
  const bodies: unknown[] = [];
  server.use(
    http.post(`${base}/api/v1/devices/${id}/firmware-update`, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(update, { status: 202 });
    }),
  );
  const { user } = renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Update to 2.2.0 failed: Timed out.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await vi.waitFor(() => expect(bodies).toEqual([{ version: '2.2.0' }]));
});

test('a rolled back update names the outcome', async () => {
  serveDevice(
    firmware({ status: 'FINISHED', outcome: 'ROLLED_BACK', finished_at: '2026-11-21T18:30:00Z' }),
  );
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Update to 2.2.0 failed: Rolled back.')).toBeVisible();
});

test('a cancelled attempt shows the available release', async () => {
  serveDevice(firmware({ status: 'CANCELLED' }, '2.3.0'));
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByText('Firmware 2.3.0 is available. You have 2.0.0.')).toBeVisible();
});

test('a viewer sees no firmware card', async () => {
  serveDevice({
    role: 'VIEWER',
    firmware: { version: '2.0.0', available: '2.2.0', update: null },
  });
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByRole('heading', { name: 'Home' })).toBeVisible();
  expect(screen.queryByText(/is available/)).toBeNull();
});

test('nothing to show renders no card', async () => {
  serveDevice();
  renderRoute(`/devices/${id}`, { me: meFixture() });
  expect(await screen.findByRole('button', { name: 'Router work' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
});
