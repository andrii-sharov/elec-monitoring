import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { expect, test } from 'vitest';
import { meFixture, outageFixture } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { server } from '../../test/server.ts';
import type { OutageSource } from './endpoints.ts';
import { sourceKey, useOutageRange } from './queries.ts';

const base = 'http://localhost:3000';
const range = { from: '2026-11-15T22:00:00.000Z', to: '2026-11-22T22:00:00.000Z' };

function Probe({ source }: { source: OutageSource }) {
  const outages = useOutageRange(source, range, false);
  if (!outages.data) return null;
  return (
    <ul>
      {outages.data.map((outage) => (
        <li key={outage.id}>{outage.started_at}</li>
      ))}
    </ul>
  );
}

function serve(path: string, items: object[]) {
  const requests: URLSearchParams[] = [];
  server.use(
    http.get(`${base}${path}`, ({ request }) => {
      requests.push(new URL(request.url).searchParams);
      return HttpResponse.json({ items, next_cursor: null });
    }),
  );
  return requests;
}

test('a public token source loads its range from the public outages endpoint', async () => {
  const { ota_attempt_id: _, ...item } = outageFixture();
  const requests = serve('/api/v1/public/abc/outages', [item]);
  renderInApp(<Probe source={{ token: 'abc' }} />);
  expect(await screen.findByText(item.started_at)).toBeInTheDocument();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.get('from')).toBe(range.from);
  expect(requests[0]?.get('to')).toBe(range.to);
  expect(requests[0]?.get('limit')).toBe('100');
});

test('a device source loads its range from the device outages endpoint', async () => {
  const item = outageFixture();
  const requests = serve('/api/v1/devices/d1/outages', [item]);
  renderInApp(<Probe source={{ deviceId: 'd1' }} />, { me: meFixture() });
  expect(await screen.findByText(item.started_at)).toBeInTheDocument();
  expect(requests[0]?.get('from')).toBe(range.from);
  expect(requests[0]?.get('limit')).toBe('100');
});

test('source keys keep device and public caches apart', () => {
  expect(sourceKey({ deviceId: 'x' })).toBe('device:x');
  expect(sourceKey({ token: 'x' })).toBe('public:x');
});
