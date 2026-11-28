import { act, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, test, vi } from 'vitest';
import { adminDeviceFixture, adminSummaryFixture, meFixture } from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';
const admin = meFixture({ is_admin: true });

afterEach(() => {
  vi.useRealTimers();
});

function serve(
  items = [adminDeviceFixture()],
  next_cursor: string | null = null,
  requests: URL[] = [],
) {
  server.use(
    http.get(`${base}/api/admin/devices/summary`, () => HttpResponse.json(adminSummaryFixture())),
    http.get(`${base}/api/admin/devices`, ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json({ items, next_cursor });
    }),
  );
  return requests;
}

test('chips show counts per state and a click filters by that state', async () => {
  const requests = serve();
  const { user, router } = renderRoute('/admin?tab=devices', { me: admin });
  const offline = await screen.findByRole('button', { name: /Offline/ });
  await vi.waitFor(() => expect(offline).toHaveTextContent('15'));
  expect(screen.getByRole('button', { name: /All/ })).toHaveTextContent('120');
  await user.click(offline);
  expect(router.state.location.search).toBe('?tab=devices&state=OFFLINE');
  await vi.waitFor(() => expect(requests.at(-1)?.searchParams.get('state')).toBe('OFFLINE'));
});

test('typing sends one request after 300 ms, not one per key', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const requests = serve();
  const { router } = renderRoute('/admin?tab=devices', { me: admin });
  await vi.waitFor(() => expect(screen.getByText('Home')).toBeInTheDocument());
  const before = requests.length;
  const box = screen.getByRole('searchbox');
  for (const partial of ['h', 'ho', 'hom', 'home']) {
    fireEvent.change(box, { target: { value: partial } });
    await act(() => vi.advanceTimersByTimeAsync(100));
  }
  expect(requests.length).toBe(before);
  await act(() => vi.advanceTimersByTimeAsync(300));
  await vi.waitFor(() => expect(requests.length).toBe(before + 1));
  const queries = requests.slice(before).map((url) => url.searchParams.get('q'));
  expect(queries).toEqual(['home']);
  expect(router.state.location.search).toContain('q=home');
});

test('the firmware select lists summary versions without the null one', async () => {
  serve();
  const { user } = renderRoute('/admin?tab=devices', { me: admin });
  await user.click(await screen.findByRole('combobox', { name: 'Firmware' }));
  expect(await screen.findByRole('option', { name: '1.2.0' })).toBeInTheDocument();
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Any firmware',
    '1.2.0',
  ]);
});

test('Load more appends the next page and hides on the last one', async () => {
  let calls = 0;
  server.use(
    http.get(`${base}/api/admin/devices/summary`, () => HttpResponse.json(adminSummaryFixture())),
    http.get(`${base}/api/admin/devices`, () => {
      calls += 1;
      return calls === 1
        ? HttpResponse.json({ items: [adminDeviceFixture()], next_cursor: 'c2' })
        : HttpResponse.json({
            items: [adminDeviceFixture({ id: 'second-id', name: 'Cabin' })],
            next_cursor: null,
          });
    }),
  );
  const { user } = renderRoute('/admin?tab=devices', { me: admin });
  await user.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Cabin')).toBeInTheDocument();
  expect(screen.getByText('Home')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

test('no results shows the empty message', async () => {
  serve([]);
  renderRoute('/admin?tab=devices', { me: admin });
  expect(await screen.findByText('No devices match.')).toBeInTheDocument();
});

test('a pending row shows a dash for last seen and firmware', async () => {
  serve([adminDeviceFixture({ state: 'PENDING', last_seen_at: null, fw_version: null })]);
  renderRoute('/admin?tab=devices', { me: admin });
  const row = await screen.findByRole('link', { name: /Home/ });
  expect(within(row).getAllByText('—')).toHaveLength(2);
  expect(row).toHaveAttribute('href', '/admin/devices/4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01');
});
