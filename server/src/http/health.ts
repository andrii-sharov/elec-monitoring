import { sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import type { Db } from '../db/client.ts';

const PING_TIMEOUT_MS = 3000;

export const healthPaths: ZodOpenApiPathsObject = {
  '/health': {
    get: {
      summary: 'Health server check',
      description: 'Reports whether the API can reach its database.',
      responses: {
        '200': {
          description: 'The database is reachable',
          content: { 'application/json': { schema: z.object({ status: z.literal('ok') }) } },
        },
        '503': {
          description: 'The database is unreachable or did not answer in 3 s',
          content: {
            'application/json': { schema: z.object({ status: z.literal('unavailable') }) },
          },
        },
      },
    },
  },
};

export async function pingDatabase(db: Db): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PING_TIMEOUT_MS);
  });
  const start = performance.now();
  try {
    return await Promise.race([
      db.execute(sql`select 1`).then(() => performance.now() - start),
      timeout,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function healthRouter(db: Db): Router {
  const router = Router();
  router.get('/health', async (_req, res) => {
    if ((await pingDatabase(db)) !== null) res.json({ status: 'ok' });
    else res.status(503).json({ status: 'unavailable' });
  });
  return router;
}
