import type { PublicLinkLevel } from '@elec/shared';
import type { PublicLink } from '@elec/shared/api';
import { and, count, eq, isNull, or, gt } from 'drizzle-orm';
import type { Clock } from '../clock.ts';
import type { Tx } from '../db/client.ts';
import { publicLink } from '../db/schema/index.ts';
import { HttpError } from '../http/errors.ts';
import { randomToken, sha256 } from '../lib/crypto.ts';

export type PublicLinkRow = typeof publicLink.$inferSelect;

export const MAX_PUBLIC_LINKS = 10;
export const TOUCH_INTERVAL_MS = 300_000;
const DAY_MS = 86_400_000;

export function toPublicLink(row: PublicLinkRow): PublicLink {
  return {
    id: row.id,
    level: row.level,
    label: row.label,
    expires_at: row.expiresAt?.toISOString() ?? null,
    last_viewed_at: row.lastViewedAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function isLinkExpired(row: PublicLinkRow, now: Date): boolean {
  return row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime();
}

export async function createPublicLink(
  tx: Tx,
  clock: Clock,
  input: {
    deviceId: string;
    level: PublicLinkLevel;
    label: string | null;
    expiresInDays: number | null;
  },
): Promise<{ link: PublicLinkRow; token: string }> {
  const now = clock.now();
  const [active] = await tx
    .select({ n: count() })
    .from(publicLink)
    .where(
      and(
        eq(publicLink.deviceId, input.deviceId),
        or(isNull(publicLink.expiresAt), gt(publicLink.expiresAt, now)),
      ),
    );
  if ((active?.n ?? 0) >= MAX_PUBLIC_LINKS) {
    throw new HttpError(409, 'conflict', 'Public link limit reached');
  }
  const token = randomToken();
  const [link] = await tx
    .insert(publicLink)
    .values({
      deviceId: input.deviceId,
      tokenHash: sha256(token),
      level: input.level,
      label: input.label,
      expiresAt:
        input.expiresInDays === null
          ? null
          : new Date(now.getTime() + input.expiresInDays * DAY_MS),
      createdAt: now,
    })
    .returning();
  return { link: link!, token };
}
