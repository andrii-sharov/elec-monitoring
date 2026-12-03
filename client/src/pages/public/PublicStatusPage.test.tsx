import type { PublicStatus } from '@elec/shared/api';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { outageFixture } from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';

function statusFixture(overrides: Partial<PublicStatus> = {}): PublicStatus {
  return {
    name: 'Home',
    level: 'STATE',
    state: 'ONLINE',
    state_since: '2026-12-03T08:10:00Z',
    last_seen_at: '2026-12-03T09:59:41Z',
    open_outage: null,
    people: null,
    ...overrides,
  };
}

function serveStatus(status: PublicStatus) {
  const spy = vi.fn<() => void>();
  server.use(
    http.get(`${base}/api/v1/public/abc`, () => {
      spy();
      return HttpResponse.json(status);
    }),
  );
  return spy;
}

function serveOutages() {
  server.use(
    http.get(`${base}/api/v1/public/abc/outages`, () =>
      HttpResponse.json({
        items: [
          outageFixture({
            id: 'a',
            started_at: '2026-12-02T18:00:00Z',
            ended_at: '2026-12-02T20:00:00Z',
            duration_s: 7200,
          }),
        ],
        next_cursor: null,
      }),
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

test('at STATE it shows the name and power card without history or people', async () => {
  serveStatus(statusFixture());
  const outages = vi.fn<() => void>();
  server.use(
    http.get(`${base}/api/v1/public/abc/outages`, () => {
      outages();
      return HttpResponse.json({ error: { code: 'forbidden', message: 'x' } }, { status: 403 });
    }),
  );
  renderRoute('/s/abc');
  expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  expect(outages).not.toHaveBeenCalled();
  expect(screen.getByRole('region', { name: 'Power on' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'History' })).not.toBeInTheDocument();
  expect(screen.queryByText('Last 7 days')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Monitor your own power' })).toHaveAttribute('href', '/');
});

test('at HISTORY it shows the 7-day strip and the history from the public outages', async () => {
  serveStatus(statusFixture({ level: 'HISTORY' }));
  serveOutages();
  renderRoute('/s/abc');
  expect(await screen.findByRole('heading', { name: 'History' })).toBeVisible();
  expect(await screen.findByText('Last 7 days: outages 1, power blips 0')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
});

test('at PEOPLE it lists the owner and viewers with their roles', async () => {
  serveStatus(
    statusFixture({
      level: 'PEOPLE',
      people: [
        { name: 'John', role: 'OWNER' },
        { name: 'Johnny', role: 'VIEWER' },
      ],
    }),
  );
  serveOutages();
  renderRoute('/s/abc');
  expect(await screen.findByRole('heading', { name: 'People' })).toBeVisible();
  const rows = screen.getAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual(['JohnOwner', 'JohnnyViewer']);
});

test('an expired link says it no longer works and offers no retry', async () => {
  server.use(
    http.get(`${base}/api/v1/public/abc`, () =>
      HttpResponse.json({ error: { code: 'expired', message: 'x' } }, { status: 410 }),
    ),
  );
  renderRoute('/s/abc');
  expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a malformed token shows the gone page and is requested once', async () => {
  const spy = vi.fn<() => void>();
  server.use(
    http.get(`${base}/api/v1/public/abc`, () => {
      spy();
      return HttpResponse.json(
        { error: { code: 'validation_error', message: 'x' } },
        { status: 400 },
      );
    }),
  );
  renderRoute('/s/abc');
  expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(spy).toHaveBeenCalledTimes(1);
});

test('a rate-limited request shows the error and retries on demand', async () => {
  let calls = 0;
  server.use(
    http.get(`${base}/api/v1/public/abc`, () => {
      calls++;
      return calls === 1
        ? HttpResponse.json(
            { error: { code: 'rate_limited', message: 'x' } },
            { status: 429, headers: { 'Retry-After': '30' } },
          )
        : HttpResponse.json(statusFixture());
    }),
  );
  const { user } = renderRoute('/s/abc');
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
});

test('the page asks robots not to index it and browsers not to send a referrer', async () => {
  serveStatus(statusFixture());
  renderRoute('/s/abc');
  await screen.findByRole('heading', { level: 1, name: 'Home' });
  await waitFor(() => {
    expect(document.head.querySelector('meta[name="robots"][content="noindex"]')).not.toBeNull();
  });
  expect(
    document.head.querySelector('meta[name="referrer"][content="no-referrer"]'),
  ).not.toBeNull();
});

test('signed out, it renders the status without a session', async () => {
  const spy = serveStatus(statusFixture());
  renderRoute('/s/abc', { me: null });
  expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  expect(spy).toHaveBeenCalled();
});
