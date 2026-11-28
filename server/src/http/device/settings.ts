import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { device } from '../../db/schema/index.ts';
import { appliedSettingsChanges } from '../../devices/settings.ts';
import { DEVICE_API } from '../../rateLimit/limiter.ts';
import type { AppDeps } from '../app.ts';
import { HttpError, errorResponse } from '../errors.ts';
import { rateLimit } from '../rateLimit.ts';
import { getDeviceAuth, requireDevice } from './auth.ts';

const settingsReplySchema = z.object({
  version: z.number().int().min(1),
  ping_interval_s: z.number().int(),
});

const appliedBodySchema = z.object({ version: z.number().int().min(1) });

export const deviceSettingsPaths: ZodOpenApiPathsObject = {
  '/api/v1/device/settings': {
    get: {
      summary: 'Device settings',
      description: 'Only the settings the device applies. Server-side settings stay on the server.',
      security: [{ deviceToken: [] }],
      responses: {
        '200': {
          description: 'Current settings',
          content: { 'application/json': { schema: settingsReplySchema } },
        },
        '401': errorResponse('Unknown or rotated device token'),
        '429': errorResponse('More than 30 calls a minute, with `Retry-After`'),
      },
    },
  },
  '/api/v1/device/settings/applied': {
    post: {
      summary: 'Report an applied settings version',
      description:
        'A version above the applied one and not above the current one is stored. Other versions are acknowledged and ignored.',
      security: [{ deviceToken: [] }],
      requestBody: {
        content: { 'application/json': { schema: appliedBodySchema } },
      },
      responses: {
        '204': { description: 'Acknowledged' },
        '400': errorResponse('Invalid body'),
        '401': errorResponse('Unknown or rotated device token'),
        '429': errorResponse('More than 30 calls a minute, with `Retry-After`'),
      },
    },
  },
};

export function deviceSettingsRouter(deps: AppDeps): Router {
  const router = Router();
  const guard = [
    requireDevice(deps),
    rateLimit(deps.rateLimiter, 'device-api', { device: DEVICE_API }),
  ];

  router.get('/api/v1/device/settings', ...guard, async (_req, res) => {
    const { deviceId } = getDeviceAuth(res);
    const [row] = await deps.db.select().from(device).where(eq(device.id, deviceId));
    if (!row) throw new HttpError(401, 'unauthorized', 'Unauthorized');
    res.json({
      version: row.settingsVersion,
      ping_interval_s: row.pingIntervalS,
    });
  });

  router.post('/api/v1/device/settings/applied', ...guard, async (req, res) => {
    const body = appliedBodySchema.parse(req.body ?? {});
    const { deviceId } = getDeviceAuth(res);
    await deps.db.transaction(async (tx) => {
      const [row] = await tx.select().from(device).where(eq(device.id, deviceId)).for('update');
      if (!row) throw new HttpError(401, 'unauthorized', 'Unauthorized');
      const changes = appliedSettingsChanges(row, body.version);
      if (changes) await tx.update(device).set(changes).where(eq(device.id, deviceId));
    });
    res.status(204).end();
  });

  return router;
}
