import { adminDevicesQuerySchema, deviceParamsSchema } from '@elec/shared/api';
import { Router } from 'express';
import { loadDeviceDetail, loadDevicesSummary, searchDevices } from '../../admin/devices.ts';
import { loadHealth } from '../../admin/health.ts';
import { loadNotifications } from '../../admin/notifications.ts';
import type { AppDeps } from '../app.ts';
import { requireAdmin, requireUser } from '../auth/middleware.ts';
import { HttpError } from '../errors.ts';
import { pingDatabase } from '../health.ts';

export function adminRouter(deps: AppDeps): Router {
  const router = Router();
  router.use(requireUser(deps), requireAdmin);

  router.get('/health', async (_req, res) => {
    const latencyMs = await pingDatabase(deps.db);
    if (latencyMs === null) throw new HttpError(503, 'internal', 'Database is unreachable');
    res.json(await loadHealth(deps.db, deps.clock.now(), deps.instance, Math.round(latencyMs)));
  });

  router.get('/devices/summary', async (_req, res) => {
    res.json(await loadDevicesSummary(deps.db));
  });

  router.get('/devices', async (req, res) => {
    res.json(await searchDevices(deps.db, adminDevicesQuerySchema.parse(req.query)));
  });

  router.get('/devices/:id', async (req, res) => {
    const params = deviceParamsSchema.safeParse(req.params);
    const detail = params.success ? await loadDeviceDetail(deps.db, params.data.id) : null;
    if (!detail) throw new HttpError(404, 'not_found', 'Device not found');
    res.json(detail);
  });

  router.get('/notifications', async (_req, res) => {
    res.json(await loadNotifications(deps.db, deps.clock.now()));
  });

  return router;
}
