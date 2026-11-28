import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import { adminDeviceDetailFixture, meFixture, outageFixture } from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';
const id = '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01';
const admin = meFixture({ is_admin: true });

test('the detail shows owner, viewers, settings versions, updates and outages', async () => {
  server.use(
    http.get(`${base}/api/admin/devices/${id}`, () =>
      HttpResponse.json(
        adminDeviceDetailFixture({
          recent_outages: [outageFixture({ cause: 'POWER', kind: 'LONG' })],
          recent_updates: [
            {
              id: 'u1',
              status: 'FINISHED',
              outcome: 'SUCCEEDED',
              to_version: '1.2.0',
              running_version: '1.2.0',
              created_at: '2026-11-21T10:00:00Z',
              started_at: '2026-11-21T10:01:00Z',
              finished_at: '2026-11-21T10:05:00Z',
            },
          ],
        }),
      ),
    ),
  );
  renderRoute(`/admin/devices/${id}`, { me: admin });
  expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  expect(screen.getByText('john@example.com')).toBeInTheDocument();
  expect(screen.getByText('2')).toBeInTheDocument();
  expect(screen.getByText('3 / 3')).toBeInTheDocument();
  const update = screen.getByText('Succeeded').closest('li')!;
  expect(within(update).getByText('1.2.0')).toBeInTheDocument();
  expect(screen.getByText('Power outage')).toBeInTheDocument();
});

test('a 404 shows Not found', async () => {
  server.use(
    http.get(`${base}/api/admin/devices/${id}`, () =>
      HttpResponse.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
    ),
  );
  renderRoute(`/admin/devices/${id}`, { me: admin });
  expect(await screen.findByText('Device not found')).toBeInTheDocument();
});

test('the back link goes to the Devices tab', async () => {
  server.use(
    http.get(`${base}/api/admin/devices/${id}`, () =>
      HttpResponse.json(adminDeviceDetailFixture()),
    ),
  );
  renderRoute(`/admin/devices/${id}`, { me: admin });
  expect(await screen.findByRole('link', { name: 'Back to devices' })).toHaveAttribute(
    'href',
    '/admin?tab=devices',
  );
});

test('a non-admin sees the Not found page and sends no admin request', async () => {
  const calls: string[] = [];
  server.use(
    http.get(`${base}/api/admin/*`, ({ request }) => {
      calls.push(request.url);
      return HttpResponse.json({});
    }),
    http.get(`${base}/api/v1/devices`, () => HttpResponse.json({ items: [] })),
  );
  renderRoute(`/admin/devices/${id}`, { me: meFixture({ is_admin: false }) });
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  expect(calls).toEqual([]);
});
