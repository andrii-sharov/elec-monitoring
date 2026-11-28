import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import {
  adminHealthFixture,
  adminNotificationsFixture,
  meFixture,
} from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';

function devicesHandler() {
  server.use(http.get(`${base}/api/v1/devices`, () => HttpResponse.json({ items: [] })));
}

test('a non-admin sees Not found and sends no admin request', async () => {
  devicesHandler();
  const calls: string[] = [];
  server.use(
    http.get(`${base}/api/admin/*`, ({ request }) => {
      calls.push(request.url);
      return HttpResponse.json({});
    }),
  );
  renderRoute('/admin', { me: meFixture({ is_admin: false }) });
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  expect(calls).toEqual([]);
});

test('an admin sees the Health tab by default', async () => {
  server.use(http.get(`${base}/api/admin/health`, () => HttpResponse.json(adminHealthFixture())));
  renderRoute('/admin', { me: meFixture({ is_admin: true }) });
  expect(await screen.findByRole('tab', { name: 'Health', selected: true })).toBeInTheDocument();
  expect(await screen.findByText('ip-10-0-0-5:4123')).toBeInTheDocument();
});

test('?tab=notifications opens the Notifications panel', async () => {
  server.use(
    http.get(`${base}/api/admin/notifications`, () =>
      HttpResponse.json(adminNotificationsFixture()),
    ),
  );
  renderRoute('/admin?tab=notifications', { me: meFixture({ is_admin: true }) });
  expect(
    await screen.findByRole('tab', { name: 'Notifications', selected: true }),
  ).toBeInTheDocument();
  expect(await screen.findByText('HTTP 500')).toBeInTheDocument();
});
