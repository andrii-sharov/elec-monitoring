import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

type VercelConfig = {
  rewrites?: { source: string; destination: string }[];
  headers?: { source: string; headers: { key: string; value: string }[] }[];
};

const config = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'vercel.json'), 'utf8'),
) as VercelConfig;

test('public status pages send noindex and no-referrer headers', () => {
  const rule = config.headers?.find((entry) => entry.source === '/s/(.*)');
  expect(rule?.headers).toEqual(
    expect.arrayContaining([
      { key: 'X-Robots-Tag', value: 'noindex' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ]),
  );
});

test('the SPA rewrite is kept', () => {
  expect(config.rewrites).toContainEqual({ source: '/(.*)', destination: '/index.html' });
});
