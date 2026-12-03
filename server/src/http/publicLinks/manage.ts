import {
  createPublicLinkBodySchema,
  deviceParamsSchema,
  publicLinkParamsSchema,
  publicLinkPatchSchema,
  publicLinkSchema,
  publicLinksSchema,
} from '@elec/shared/api';
import { and, asc, eq } from 'drizzle-orm';
import { Router } from 'express';
import type { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { publicLink } from '../../db/schema/index.ts';
import { getAccessibleDevice } from '../../devices/access.ts';
import { createPublicLink, toPublicLink } from '../../publicLinks/links.ts';
import { PUBLIC_LINK_PER_USER } from '../../rateLimit/limiter.ts';
import type { AppDeps } from '../app.ts';
import { getAuth, requireUser, requireVerified } from '../auth/middleware.ts';
import {
  bearer,
  deviceIdParam,
  deviceNotFound,
  ownerOnly,
  unauthorized,
} from '../devices/devices.ts';
import { HttpError, errorResponse } from '../errors.ts';
import { rateLimit } from '../rateLimit.ts';

const json = (schema: z.ZodType) => ({ 'application/json': { schema } });
const linkNotFound = errorResponse('Device or link not found');

export const publicLinksPaths: ZodOpenApiPathsObject = {
  '/api/v1/devices/{id}/public-links': {
    post: {
      summary: 'Create a public status link',
      description:
        'Owner only. The response carries the full `url` once; only a hash is stored. At most 10 unexpired links per device.',
      security: bearer,
      requestParams: { path: deviceParamsSchema },
      requestBody: { content: json(createPublicLinkBodySchema) },
      responses: {
        '201': { description: 'The new link', content: json(publicLinkSchema) },
        '400': errorResponse('Invalid body'),
        '401': unauthorized,
        '403': errorResponse('`forbidden` (not the owner) or `not_verified`'),
        '404': deviceNotFound,
        '409': errorResponse('The link limit is reached'),
        '429': errorResponse('Too many links'),
      },
    },
    get: {
      summary: 'List public status links',
      description: 'Owner only. Expired links are included, oldest first. No `url`.',
      security: bearer,
      requestParams: { path: deviceParamsSchema },
      responses: {
        '200': {
          description: 'Public links',
          content: json(publicLinksSchema),
        },
        '401': unauthorized,
        '403': ownerOnly,
        '404': deviceNotFound,
      },
    },
  },
  '/api/v1/devices/{id}/public-links/{linkId}': {
    patch: {
      summary: 'Change the level or label of a public link',
      description: 'Owner only. The expiry cannot be changed.',
      security: bearer,
      requestParams: { path: publicLinkParamsSchema },
      requestBody: { content: json(publicLinkPatchSchema) },
      responses: {
        '200': { description: 'The link', content: json(publicLinkSchema) },
        '400': errorResponse('Invalid body'),
        '401': unauthorized,
        '403': ownerOnly,
        '404': linkNotFound,
      },
    },
    delete: {
      summary: 'Revoke a public link',
      description: 'Owner only. Deletes the link; its URL stops working.',
      security: bearer,
      requestParams: { path: publicLinkParamsSchema },
      responses: {
        '204': { description: 'Revoked' },
        '401': unauthorized,
        '403': ownerOnly,
        '404': linkNotFound,
      },
    },
  },
};

export function publicLinksRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock, config } = deps;
  const auth = requireUser(deps);

  router.post(
    '/api/v1/devices/:id/public-links',
    auth,
    requireVerified,
    rateLimit(deps.rateLimiter, 'public-link', { user: PUBLIC_LINK_PER_USER }),
    async (req, res) => {
      const id = deviceIdParam(req);
      const body = createPublicLinkBodySchema.parse(req.body ?? {});
      const { link, token } = await db.transaction(async (tx) => {
        await getAccessibleDevice(tx, getAuth(res).user.id, id, 'manage', {
          lock: true,
        });
        return createPublicLink(tx, clock, {
          deviceId: id,
          level: body.level,
          label: body.label ?? null,
          expiresInDays: body.expires_in_days ?? null,
        });
      });
      res.status(201).json({
        ...toPublicLink(link),
        url: `${config.urls.client}/s/${token}`,
      });
    },
  );

  router.get('/api/v1/devices/:id/public-links', auth, async (req, res) => {
    const id = deviceIdParam(req);
    await getAccessibleDevice(db, getAuth(res).user.id, id, 'manage');
    const rows = await db
      .select()
      .from(publicLink)
      .where(eq(publicLink.deviceId, id))
      .orderBy(asc(publicLink.createdAt), asc(publicLink.id));
    res.json({ items: rows.map(toPublicLink) });
  });

  router.patch('/api/v1/devices/:id/public-links/:linkId', auth, async (req, res) => {
    const { id, linkId } = publicLinkParamsSchema.parse(req.params);
    const body = publicLinkPatchSchema.parse(req.body ?? {});
    const changes = {
      ...(body.level !== undefined ? { level: body.level } : {}),
      ...(body.label !== undefined ? { label: body.label } : {}),
    };
    const row = await db.transaction(async (tx) => {
      await getAccessibleDevice(tx, getAuth(res).user.id, id, 'manage', {
        lock: true,
      });
      const where = and(eq(publicLink.id, linkId), eq(publicLink.deviceId, id));
      if (Object.keys(changes).length === 0) {
        const [current] = await tx.select().from(publicLink).where(where);
        return current;
      }
      const [updated] = await tx.update(publicLink).set(changes).where(where).returning();
      return updated;
    });
    if (!row) throw new HttpError(404, 'not_found', 'Public link not found');
    res.json(toPublicLink(row));
  });

  router.delete('/api/v1/devices/:id/public-links/:linkId', auth, async (req, res) => {
    const { id, linkId } = publicLinkParamsSchema.parse(req.params);
    await getAccessibleDevice(db, getAuth(res).user.id, id, 'manage');
    const deleted = await db
      .delete(publicLink)
      .where(and(eq(publicLink.id, linkId), eq(publicLink.deviceId, id)))
      .returning({ id: publicLink.id });
    if (deleted.length === 0) throw new HttpError(404, 'not_found', 'Public link not found');
    res.status(204).end();
  });

  return router;
}
