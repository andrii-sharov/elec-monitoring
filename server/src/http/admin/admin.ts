import { Router } from 'express';
import { loadHealth } from '../../admin/health.ts';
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

  return router;
}
