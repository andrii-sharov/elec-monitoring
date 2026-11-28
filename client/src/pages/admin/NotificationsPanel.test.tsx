import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import { adminNotificationsFixture, meFixture } from '../../../test/fixtures.ts';
import { renderInApp } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';
import { NotificationsPanel } from './NotificationsPanel.tsx';

const url = 'http://localhost:3000/api/admin/notifications';

function renderPanel(data = adminNotificationsFixture()) {
  server.use(http.get(url, () => HttpResponse.json(data)));
  renderInApp(<NotificationsPanel />, { me: meFixture({ is_admin: true }) });
}

test('the queue shows queued, retrying and due counts per channel type', async () => {
  renderPanel();
  const row = (await screen.findByText('Telegram')).closest('li')!;
  expect(within(row).getByText('3 / 1 / 3')).toBeInTheDocument();
});

test('a failure row shows the event, the error and a link to the device', async () => {
  renderPanel();
  const row = (await screen.findByText('HTTP 500')).closest('li')!;
  expect(within(row).getByText('Device went offline')).toBeInTheDocument();
  expect(within(row).getByRole('link', { name: /Home/ })).toHaveAttribute(
    'href',
    '/admin/devices/4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01',
  );
});

test('an empty failure list shows the empty message', async () => {
  renderPanel(adminNotificationsFixture({ failures_24h: 0, recent_failures: [] }));
  expect(await screen.findByText('No failed deliveries in the last 24 hours.')).toBeInTheDocument();
});

test('a single attempt reads in the singular', async () => {
  renderPanel(
    adminNotificationsFixture({
      recent_failures: [{ ...adminNotificationsFixture().recent_failures[0]!, attempts: 1 }],
    }),
  );
  expect(await screen.findByText('1 attempt')).toBeInTheDocument();
});
