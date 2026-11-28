import {
  deviceParamsSchema,
  firmwareInstallBodySchema,
  firmwareUpdateSchema,
} from '@elec/shared/api';
import { Router } from 'express';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { getAccessibleDevice } from '../../devices/access.ts';
import { cancelInstall, queueInstall } from '../../ota/install.ts';
import type { AppDeps } from '../app.ts';
import { getAuth, requireUser } from '../auth/middleware.ts';
import { errorResponse } from '../errors.ts';
import { bearer, deviceIdParam, deviceNotFound, ownerOnly, unauthorized } from './devices.ts';
import { toFirmwareUpdate } from './views.ts';

export const firmwareUpdatePaths: ZodOpenApiPathsObject = {
  '/api/v1/devices/{id}/firmware-update': {
    post: {
      summary: 'Queue a firmware install',
      description:
        'Without `version`, installs the newest compatible release. The device picks it up at its next check-in. Also used to retry a failed or timed-out version.',
      security: bearer,
      requestParams: { path: deviceParamsSchema },
      requestBody: {
        content: { 'application/json': { schema: firmwareInstallBodySchema } },
      },
      responses: {
        '202': {
          description: 'The queued update',
          content: { 'application/json': { schema: firmwareUpdateSchema } },
        },
        '400': errorResponse('`validation_error`'),
        '401': unauthorized,
        '403': ownerOnly,
        '404': deviceNotFound,
        '409': errorResponse(
          '`conflict`: no compatible version, or an update is already queued or installing',
        ),
      },
    },
    delete: {
      summary: 'Cancel a queued firmware install',
      security: bearer,
      requestParams: { path: deviceParamsSchema },
      responses: {
        '204': { description: 'Cancelled' },
        '401': unauthorized,
        '403': ownerOnly,
        '404': errorResponse('Device not accessible, or no update is queued'),
        '409': errorResponse('`conflict`: the update has already started'),
      },
    },
  },
};

export function firmwareUpdateRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock } = deps;
  const auth = requireUser(deps);

  router.post('/api/v1/devices/:id/firmware-update', auth, async (req, res) => {
    const deviceId = deviceIdParam(req);
    const { version } = firmwareInstallBodySchema.parse(req.body ?? {});
    const { user } = getAuth(res);
    await getAccessibleDevice(db, user.id, deviceId, 'manage');
    const queued = await queueInstall(db, { deviceId, userId: user.id, version, now: clock.now() });
    res.status(202).json(toFirmwareUpdate(queued.attempt, queued.version));
  });

  router.delete('/api/v1/devices/:id/firmware-update', auth, async (req, res) => {
    const deviceId = deviceIdParam(req);
    await getAccessibleDevice(db, getAuth(res).user.id, deviceId, 'manage');
    await cancelInstall(db, { deviceId, now: clock.now() });
    res.status(204).end();
  });

  return router;
}
