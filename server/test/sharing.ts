import type { Db } from '../src/db/client.ts';
import type { PublicLinkLevel } from '@elec/shared';
import { deviceInvite, deviceViewer, publicLink } from '../src/db/schema/index.ts';
import { randomToken, sha256 } from '../src/lib/crypto.ts';

export async function addViewer(db: Db, deviceId: string, userId: string): Promise<void> {
  await db.insert(deviceViewer).values({ deviceId, userId });
}

export async function seedInvite(
  db: Db,
  o: {
    deviceId: string;
    invitedBy: string;
    email?: string;
    phone?: string;
    expiresAt?: Date;
    acceptedAt?: Date | null;
  },
): Promise<{ id: string; token: string }> {
  const token = randomToken();
  const [row] = await db
    .insert(deviceInvite)
    .values({
      deviceId: o.deviceId,
      invitedBy: o.invitedBy,
      email: o.email,
      phone: o.phone,
      tokenHash: sha256(token),
      expiresAt: o.expiresAt ?? new Date('2026-11-28T16:42:00Z'),
      acceptedAt: o.acceptedAt ?? null,
      createdAt: new Date('2026-11-21T16:42:00Z'),
    })
    .returning({ id: deviceInvite.id });
  return { id: row!.id, token };
}

export async function seedPublicLink(
  db: Db,
  o: {
    deviceId: string;
    level?: PublicLinkLevel;
    label?: string | null;
    expiresAt?: Date | null;
    createdAt?: Date;
  },
): Promise<{ id: string; token: string }> {
  const token = randomToken();
  const [row] = await db
    .insert(publicLink)
    .values({
      deviceId: o.deviceId,
      tokenHash: sha256(token),
      level: o.level ?? 'HISTORY',
      label: o.label ?? null,
      expiresAt: o.expiresAt ?? null,
      createdAt: o.createdAt ?? new Date('2026-11-21T16:42:00Z'),
    })
    .returning({ id: publicLink.id });
  return { id: row!.id, token };
}
