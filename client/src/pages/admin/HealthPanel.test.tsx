import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import { adminHealthFixture, meFixture } from '../../../test/fixtures.ts';
import { renderInApp } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';
import { HealthPanel } from './HealthPanel.tsx';

const url = 'http://localhost:3000/api/admin/health';

function renderPanel(health = adminHealthFixture()) {
  server.use(http.get(url, () => HttpResponse.json(health)));
  renderInApp(<HealthPanel />, { me: meFixture({ is_admin: true }) });
}

test('a stale worker shows Degraded overall and a Stale badge on its row', async () => {
  const health = adminHealthFixture();
  renderPanel({
    ...health,
    status: 'DEGRADED',
    workers: [health.workers[0]!, { ...health.workers[1]!, age_s: 90, status: 'STALE' }],
  });
  expect(await screen.findByText('Degraded')).toBeInTheDocument();
  const row = screen.getByText('delivery').closest('li')!;
  expect(within(row).getByText('Stale')).toBeInTheDocument();
  const ok = screen.getByText('main').closest('li')!;
  expect(within(ok).getByText('OK')).toBeInTheDocument();
});

test('error tiles show the counts', async () => {
  renderPanel();
  await screen.findByText('Last 24 hours');
  expect(screen.getByText('Last hour').parentElement).toHaveTextContent('0');
  expect(screen.getByText('Last 24 hours').parentElement).toHaveTextContent('4');
});

test('a missing last error time shows a dash', async () => {
  const health = adminHealthFixture();
  renderPanel({ ...health, errors: { ...health.errors, last_error_at: null } });
  await screen.findByText('Last 24 hours');
  expect(screen.getByText('Last error').parentElement).toHaveTextContent('—');
});
