import type { OutageCause, OutageKind, OutageType } from '@elec/shared';
import { and, desc, eq, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from '../db/client.ts';
import { outage } from '../db/schema/index.ts';
import { cursorDateSchema, encodeCursor, parseCursor } from '../http/pagination.ts';
import type { OutageRow } from './queries.ts';

export type OutagePageQuery = {
  from?: string;
  to?: string;
  limit: number;
  cursor?: string;
  type?: OutageType;
  cause?: OutageCause;
  kind?: OutageKind;
};

function outageRange(q: { from?: string; to?: string }): SQL[] {
  const conditions: SQL[] = [];
  if (q.to) conditions.push(lt(outage.startedAt, new Date(q.to)));
  if (q.from) conditions.push(or(isNull(outage.endedAt), gt(outage.endedAt, new Date(q.from)))!);
  return conditions;
}

export async function listOutagePage(
  db: Executor,
  deviceId: string,
  q: OutagePageQuery,
): Promise<{ items: OutageRow[]; next_cursor: string | null }> {
  const conditions = [eq(outage.deviceId, deviceId), ...outageRange(q)];
  if (q.type) conditions.push(eq(outage.type, q.type));
  if (q.cause) conditions.push(eq(outage.cause, q.cause));
  if (q.kind) conditions.push(eq(outage.kind, q.kind));
  if (q.cursor) {
    const [startedAt, outageId] = parseCursor(q.cursor, z.tuple([cursorDateSchema, z.uuid()]));
    conditions.push(
      sql`(${outage.startedAt}, ${outage.id}) < (${new Date(startedAt).toISOString()}::timestamptz, ${outageId}::uuid)`,
    );
  }
  const rows = await db
    .select()
    .from(outage)
    .where(and(...conditions))
    .orderBy(desc(outage.startedAt), desc(outage.id))
    .limit(q.limit + 1);
  const items = rows.slice(0, q.limit);
  const last = items.at(-1);
  return {
    items,
    next_cursor:
      rows.length > q.limit && last ? encodeCursor([last.startedAt.toISOString(), last.id]) : null,
  };
}
