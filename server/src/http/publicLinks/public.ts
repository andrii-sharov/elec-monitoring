import {
  publicOutagesPageSchema,
  publicOutagesQuerySchema,
  publicStatusSchema,
  publicTokenParamsSchema,
} from '@elec/shared/api';
import { Router, type RequestHandler } from 'express';
import type { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { listOutagePage } from '../../devices/outages.ts';
import {
  findActiveLink,
  loadPublicStatus,
  toPublicOutageItem,
  touchLink,
} from '../../publicLinks/status.ts';
import { PUBLIC_PER_IP } from '../../rateLimit/limiter.ts';
import type { AppDeps } from '../app.ts';
import { HttpError, errorResponse } from '../errors.ts';
import { rateLimit } from '../rateLimit.ts';

const json = (schema: z.ZodType) => ({ 'application/json': { schema } });
const gone = errorResponse('`expired`: the link is unknown, revoked or expired');
const limited = errorResponse('Too many requests from this IP');

export const publicPaths: ZodOpenApiPathsObject = {
  '/api/v1/public/{token}': {
    get: {
      summary: 'Public device status',
      description:
        'No auth. `name` is the link label or the device name. `people` is `null` below level `PEOPLE`. Sets `last_viewed_at` at most every 5 minutes.',
      requestParams: { path: publicTokenParamsSchema },
      responses: {
        '200': { description: 'The device status', content: json(publicStatusSchema) },
        '400': errorResponse('Invalid token'),
        '410': gone,
        '429': limited,
      },
    },
  },
  '/api/v1/public/{token}/outages': {
    get: {
      summary: 'Public outage history',
      description:
        'No auth. Same range and cursor rules as `/devices/{id}/outages`, newest first, without `ota_attempt_id`. Needs level `HISTORY` or `PEOPLE`.',
      requestParams: { path: publicTokenParamsSchema, query: publicOutagesQuerySchema },
      responses: {
        '200': { description: 'A page of outages', content: json(publicOutagesPageSchema) },
        '400': errorResponse('Invalid token, query or cursor'),
        '403': errorResponse('`forbidden`: the link level is `STATE`'),
        '410': gone,
        '429': limited,
      },
    },
  },
};

const publicHeaders: RequestHandler = (_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  next();
};

const linkGone = () => new HttpError(410, 'expired', 'Link not found or expired');

export function publicRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock } = deps;
  const guard = [publicHeaders, rateLimit(deps.rateLimiter, 'public', { ip: PUBLIC_PER_IP })];

  router.get('/api/v1/public/:token', ...guard, async (req, res) => {
    const { token } = publicTokenParamsSchema.parse(req.params);
    const now = clock.now();
    const link = await findActiveLink(db, token, now);
    if (!link) throw linkGone();
    const status = await loadPublicStatus(db, link);
    if (!status) throw linkGone();
    await touchLink(db, link.id, now);
    res.json(status);
  });

  router.get('/api/v1/public/:token/outages', ...guard, async (req, res) => {
    const { token } = publicTokenParamsSchema.parse(req.params);
    const link = await findActiveLink(db, token, clock.now());
    if (!link) throw linkGone();
    if (link.level === 'STATE') {
      throw new HttpError(403, 'forbidden', 'This link does not show history');
    }
    const q = publicOutagesQuerySchema.parse(req.query);
    const { items, next_cursor } = await listOutagePage(db, link.deviceId, q);
    res.json({ items: items.map(toPublicOutageItem), next_cursor });
  });

  return router;
}
