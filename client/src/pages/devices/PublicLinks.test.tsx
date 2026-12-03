import type { Device, PublicLink } from '@elec/shared/api';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  deviceFixture,
  meFixture,
  memberFixture,
  publicLinkFixture,
} from '../../../test/fixtures.ts';
import { renderRoute } from '../../../test/render.tsx';
import { server } from '../../../test/server.ts';

const base = 'http://localhost:3000';
const id = '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01';
const links = `${base}/api/v1/devices/${id}/public-links`;
const johnny = meFixture();
const mary = memberFixture();
const owner = memberFixture({ user_id: johnny.id, name: 'Johnny', role: 'OWNER' });
const kitchen = publicLinkFixture();
const porch = publicLinkFixture({
  id: '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a02',
  level: 'HISTORY',
  label: 'Porch',
  expires_at: '2026-11-20T00:00:00Z',
  last_viewed_at: '2026-11-19T12:00:00Z',
});

function serve(o: { role?: Device['role']; items?: () => PublicLink[] } = {}) {
  const linksSeen = vi.fn<() => void>();
  server.use(
    http.get(`${base}/api/v1/devices/${id}`, () =>
      HttpResponse.json(deviceFixture({ id, role: o.role ?? 'OWNER' })),
    ),
    http.get(`${base}/api/v1/devices/${id}/outages`, () =>
      HttpResponse.json({ items: [], next_cursor: null }),
    ),
    http.get(`${base}/api/v1/devices/${id}/members`, () =>
      HttpResponse.json({ items: [owner, mary] }),
    ),
    http.get(`${base}/api/v1/devices/${id}/invites`, () => HttpResponse.json({ items: [] })),
    http.get(links, () => {
      linksSeen();
      return HttpResponse.json({ items: o.items?.() ?? [kitchen, porch] });
    }),
  );
  return { linksSeen };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-21T18:42:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

const linksSection = async () =>
  screen.findByRole('region', { name: 'Public links' }).then((region) => within(region));

async function openCreate() {
  const { user } = renderRoute(`/devices/${id}?tab=members`, { me: johnny });
  const section = await linksSection();
  await user.click(await section.findByRole('button', { name: 'Create link' }));
  const dialog = within(await screen.findByRole('dialog'));
  return { user, dialog };
}

async function openMenu(name: string) {
  const { user } = renderRoute(`/devices/${id}?tab=members`, { me: johnny });
  const section = await linksSection();
  await user.click(
    await section.findByRole('button', { name: new RegExp(`^Actions for ${name}`) }),
  );
  return { user, section };
}

test('a viewer sees no public links and never asks for them', async () => {
  const me = meFixture({ id: mary.user_id, email: 'mary@example.com', name: 'Mary' });
  const { linksSeen } = serve({ role: 'VIEWER' });
  renderRoute(`/devices/${id}?tab=members`, { me });
  const members = within(await screen.findByRole('region', { name: 'Members' }));
  expect(await members.findByText('Johnny')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Public links' })).not.toBeInTheDocument();
  expect(linksSeen).not.toHaveBeenCalled();
});

test('the owner sees each link with its level, label, expiry and last view', async () => {
  serve();
  renderRoute(`/devices/${id}?tab=members`, { me: johnny });
  const section = await linksSection();
  const first = (await section.findByText('Kitchen')).closest('li')!;
  expect(within(first).getByText('Status')).toBeVisible();
  expect(within(first).getByText('Never expires')).toBeVisible();
  expect(within(first).getByText('Never opened')).toBeVisible();
  const second = section.getByText('Porch').closest('li')!;
  expect(within(second).getByText('History')).toBeVisible();
  expect(within(second).getByText('Expired')).toBeVisible();
  expect(within(second).queryByText('Never opened')).not.toBeInTheDocument();
});

test('unlabelled links get distinct menu names from their level and creation date', async () => {
  serve({
    items: () => [
      publicLinkFixture({
        id: '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a0a',
        label: null,
        level: 'STATE',
        created_at: '2026-11-20T09:00:00Z',
      }),
      publicLinkFixture({
        id: '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a0b',
        label: null,
        level: 'HISTORY',
        created_at: '2026-11-19T09:00:00Z',
      }),
    ],
  });
  renderRoute(`/devices/${id}?tab=members`, { me: johnny });
  const section = await linksSection();
  const buttons = await section.findAllByRole('button', { name: /^Actions for / });
  const names = buttons.map((button) => button.getAttribute('aria-label'));
  expect(names).toHaveLength(2);
  expect(new Set(names).size).toBe(2);
  expect(names[0]).toContain('Status');
  expect(names[1]).toContain('History');
});

test('creating a link posts the choice and shows the url once', async () => {
  const url = 'https://app.test/s/abc';
  const body = vi.fn<(value: unknown) => void>();
  serve();
  server.use(
    http.post(links, async ({ request }) => {
      body(await request.json());
      return HttpResponse.json(publicLinkFixture({ level: 'HISTORY', label: null, url }), {
        status: 201,
      });
    }),
  );
  const copy = vi.spyOn(navigator.clipboard, 'writeText');
  const { user, dialog } = await openCreate();
  await user.click(dialog.getByRole('button', { name: 'History' }));
  await user.click(dialog.getByRole('combobox', { name: 'Expires' }));
  await user.click(await screen.findByRole('option', { name: '7 days' }));
  await user.click(dialog.getByRole('button', { name: 'Create link' }));
  expect(await dialog.findByLabelText('Public link')).toHaveValue(url);
  expect(body).toHaveBeenCalledWith({ level: 'HISTORY', label: null, expires_in_days: 7 });
  await user.click(dialog.getByRole('button', { name: 'Copy' }));
  expect(copy).toHaveBeenCalledWith(url);
  expect(await screen.findByText('Link copied')).toBeVisible();
});

test('choosing People warns that names are shown', async () => {
  serve();
  const { user, dialog } = await openCreate();
  const warning =
    "Anyone with the link sees the names of everyone on this device. They aren't told.";
  expect(dialog.queryByText(warning)).not.toBeInTheDocument();
  await user.click(dialog.getByRole('button', { name: 'People' }));
  expect(dialog.getByText(warning)).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Status' }));
  expect(dialog.queryByText(warning)).not.toBeInTheDocument();
});

test('a create at the limit explains it', async () => {
  serve();
  server.use(
    http.post(links, () =>
      HttpResponse.json({ error: { code: 'conflict', message: 'Conflict' } }, { status: 409 }),
    ),
  );
  const { user, dialog } = await openCreate();
  await user.click(dialog.getByRole('button', { name: 'Create link' }));
  expect(
    await dialog.findByText(
      'A device can have up to 10 active links. Revoke one to create another.',
    ),
  ).toBeVisible();
});

test('editing sends only the level and the label', async () => {
  const body = vi.fn<(value: unknown) => void>();
  serve();
  server.use(
    http.patch(`${links}/${kitchen.id}`, async ({ request }) => {
      body(await request.json());
      return HttpResponse.json({ ...kitchen, level: 'PEOPLE', label: 'Yard' });
    }),
  );
  const { user } = await openMenu('Kitchen');
  await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByLabelText('Label')).toHaveValue('Kitchen');
  expect(dialog.queryByRole('combobox', { name: 'Expires' })).not.toBeInTheDocument();
  await user.click(dialog.getByRole('button', { name: 'People' }));
  expect(dialog.getByText(/They aren't told/)).toBeVisible();
  await user.clear(dialog.getByLabelText('Label'));
  await user.type(dialog.getByLabelText('Label'), 'Yard');
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body).toHaveBeenCalledWith({ level: 'PEOPLE', label: 'Yard' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

test('revoking asks first, deletes and drops the row', async () => {
  let items = [kitchen, porch];
  const removed = vi.fn<() => void>();
  serve({ items: () => items });
  server.use(
    http.delete(`${links}/${kitchen.id}`, () => {
      removed();
      items = [porch];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user, section } = await openMenu('Kitchen');
  await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }));
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(removed).not.toHaveBeenCalled();
  await user.click(confirm.getByRole('button', { name: 'Revoke' }));
  await vi.waitFor(() => expect(removed).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(section.queryByText('Kitchen')).not.toBeInTheDocument());
  expect(section.getByText('Porch')).toBeVisible();
});
