import {
  publicOutageItemSchema,
  type PublicOutageItem,
  type PublicPerson,
  type PublicStatus,
} from '@elec/shared/api';
import { and, eq, isNull, lte, or } from 'drizzle-orm';
import type { Executor } from '../db/client.ts';
import { publicLink } from '../db/schema/index.ts';
import { findDeviceView, type OutageRow } from '../devices/queries.ts';
import { toOutageItem } from '../http/devices/views.ts';
import { sha256 } from '../lib/crypto.ts';
import { listMembers } from '../sharing/members.ts';
import { isLinkExpired, TOUCH_INTERVAL_MS, type PublicLinkRow } from './links.ts';

export function toPublicOutageItem(row: OutageRow): PublicOutageItem {
  return publicOutageItemSchema.parse(toOutageItem(row));
}

export async function findActiveLink(
  db: Executor,
  token: string,
  now: Date,
): Promise<PublicLinkRow | null> {
  const [row] = await db
    .select()
    .from(publicLink)
    .where(eq(publicLink.tokenHash, sha256(token)));
  if (!row || isLinkExpired(row, now)) return null;
  return row;
}

async function listPeople(db: Executor, deviceId: string): Promise<PublicPerson[]> {
  const members = await listMembers(db, deviceId, { id: '', role: 'VIEWER' });
  return members.map(({ name, role }) => ({ name, role }));
}

export async function loadPublicStatus(
  db: Executor,
  link: PublicLinkRow,
): Promise<PublicStatus | null> {
  const view = await findDeviceView(db, link.deviceId, 'VIEWER');
  if (!view) return null;
  const d = view.device;
  return {
    name: link.label ?? d.name,
    level: link.level,
    state: d.state,
    state_since: d.stateSince.toISOString(),
    last_seen_at: d.lastSeenAt?.toISOString() ?? null,
    open_outage: view.openOutage ? toPublicOutageItem(view.openOutage) : null,
    people: link.level === 'PEOPLE' ? await listPeople(db, d.id) : null,
  };
}

export async function touchLink(db: Executor, linkId: string, now: Date): Promise<void> {
  await db
    .update(publicLink)
    .set({ lastViewedAt: now })
    .where(
      and(
        eq(publicLink.id, linkId),
        or(
          isNull(publicLink.lastViewedAt),
          lte(publicLink.lastViewedAt, new Date(now.getTime() - TOUCH_INTERVAL_MS)),
        ),
      ),
    );
}
