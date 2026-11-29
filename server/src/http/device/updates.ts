import { resetReasons, updateOutcomes } from '@elec/shared';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { Router } from 'express';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { findPublished, versionCode } from '../../firmware/releases.ts';
import { pendingUpdate } from '../../ota/pending.ts';
import { recordUpdateResult, startUpdate } from '../../ota/window.ts';
import { DEVICE_API, FIRMWARE_DOWNLOAD_PER_DEVICE } from '../../rateLimit/limiter.ts';
import type { AppDeps } from '../app.ts';
import { HttpError, errorResponse } from '../errors.ts';
import { rateLimit } from '../rateLimit.ts';
import { parseRange } from '../range.ts';
import { getDeviceAuth, requireDevice } from './auth.ts';
import { fwSchema } from './claim.ts';

const pendingSchema = z.object({
  attempt_id: z.uuid(),
  version: z.string().meta({ example: '2.1.0' }),
  url: z.url(),
  size: z.number().int(),
  sha256: z.string().length(64).meta({ description: 'Lowercase hex of the SHA-256 of the image' }),
  signature: z.string().meta({ description: 'Lowercase hex of the DER ECDSA P-256 signature' }),
});

const versionParams = z.object({ version: z.string().meta({ example: '2.1.0' }) });

const attemptParams = z.object({ id: z.uuid() });

const startBodySchema = z.object({ version: fwSchema, boot_id: z.uuid() });

const startReplySchema = z.object({
  attempt_id: z.uuid(),
  window_ends_at: z.iso.datetime().meta({ example: '2026-11-21T16:52:00Z' }),
});

const resultBodySchema = z.object({
  outcome: z.enum(updateOutcomes),
  running_version: fwSchema,
  boot_id: z.uuid(),
  reset_reason: z
    .enum(resetReasons)
    .catch('UNKNOWN')
    .default('SOFTWARE')
    .meta({ description: 'Reset reason of the boot that sends the result' }),
});

const binary = { 'application/octet-stream': { schema: z.string().meta({ format: 'binary' }) } };

export const updatesPaths: ZodOpenApiPathsObject = {
  '/api/v1/device/updates/pending': {
    get: {
      summary: 'Pending firmware update',
      description:
        'The queued attempt, or with automatic updates on a newly queued one for the newest compatible release. Rate limit 30 / min per device.',
      security: [{ deviceToken: [] }],
      responses: {
        '200': {
          description: 'An update to install',
          content: { 'application/json': { schema: pendingSchema } },
        },
        '204': { description: 'Nothing to install' },
        '401': errorResponse('Unknown or rotated device token'),
        '429': errorResponse('Too many requests, with `Retry-After`'),
      },
    },
  },
  '/api/v1/device/updates/{id}/start': {
    post: {
      summary: 'Start a firmware update',
      description:
        '`update_started`. Opens a 10 min maintenance window for an online device and sets it `UPDATING`. Retries return the stored deadline. Does not advance `last_seen_at`. Rate limit 30 / min per device.',
      security: [{ deviceToken: [] }],
      requestParams: { path: attemptParams },
      requestBody: { content: { 'application/json': { schema: startBodySchema } } },
      responses: {
        '200': {
          description: 'The window is open. Install only after this answer',
          content: { 'application/json': { schema: startReplySchema } },
        },
        '400': errorResponse('Invalid body or attempt id'),
        '401': errorResponse('Unknown or rotated device token'),
        '404': errorResponse("Not this device's attempt"),
        '409': errorResponse('Cancelled, finished, wrong version, or the device is not `ONLINE`'),
        '410': errorResponse('The window has passed'),
        '429': errorResponse('Too many requests, with `Retry-After`'),
      },
    },
  },
  '/api/v1/device/updates/{id}/result': {
    post: {
      summary: 'Report a firmware update result',
      description:
        '`update_finished`. Before the deadline the device returns to `ONLINE`. A late result records the outcome and closes the outage opened at the deadline. Repeats change nothing. Does not advance `last_seen_at`. Rate limit 30 / min per device.',
      security: [{ deviceToken: [] }],
      requestParams: { path: attemptParams },
      requestBody: { content: { 'application/json': { schema: resultBodySchema } } },
      responses: {
        '204': { description: 'Recorded, or a repeat acknowledged' },
        '400': errorResponse('Invalid body or attempt id'),
        '401': errorResponse('Unknown or rotated device token'),
        '404': errorResponse("Not this device's attempt"),
        '409': errorResponse('The attempt is queued or cancelled'),
        '429': errorResponse('Too many requests, with `Retry-After`'),
      },
    },
  },
  '/api/v1/device/firmware/{version}': {
    get: {
      summary: 'Download a signed firmware image',
      description:
        'Published releases only. One `Range: bytes=<start>-[<end>]` is supported. Rate limit 10 / 10 min per device.',
      security: [{ deviceToken: [] }],
      requestParams: { path: versionParams },
      responses: {
        '200': { description: 'The whole image', content: binary },
        '206': { description: 'The requested range, with `Content-Range`', content: binary },
        '401': errorResponse('Unknown or rotated device token'),
        '404': errorResponse('Unknown, draft or missing image'),
        '416': errorResponse('Range outside the image, with `Content-Range: bytes */<size>`'),
        '429': errorResponse('Too many requests, with `Retry-After`'),
      },
    },
  },
};

function isPlainVersion(version: string): boolean {
  try {
    versionCode(version);
    return true;
  } catch {
    return false;
  }
}

export function updatesRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock, config, firmware, logger } = deps;

  const deviceApi = [
    requireDevice(deps),
    rateLimit(deps.rateLimiter, 'device-api', { device: DEVICE_API }),
  ];

  router.get('/api/v1/device/updates/pending', ...deviceApi, async (_req, res) => {
    const { deviceId } = getDeviceAuth(res);
    const pending = await pendingUpdate({ db, clock }, deviceId);
    if (!pending) {
      res.status(204).end();
      return;
    }
    const { attempt, release } = pending;
    res.json({
      attempt_id: attempt.id,
      version: release.version,
      url: `${config.urls.api}/api/v1/device/firmware/${release.version}`,
      size: release.sizeBytes,
      sha256: release.sha256.toString('hex'),
      signature: release.signature.toString('hex'),
    });
  });

  router.post('/api/v1/device/updates/:id/start', ...deviceApi, async (req, res) => {
    const { id } = attemptParams.parse(req.params);
    const body = startBodySchema.parse(req.body ?? {});
    const { deviceId } = getDeviceAuth(res);
    const { windowEndsAt } = await startUpdate(deps, {
      deviceId,
      attemptId: id,
      version: body.version,
      bootId: body.boot_id,
    });
    res.json({ attempt_id: id, window_ends_at: windowEndsAt.toISOString() });
  });

  router.post('/api/v1/device/updates/:id/result', ...deviceApi, async (req, res) => {
    const { id } = attemptParams.parse(req.params);
    const body = resultBodySchema.parse(req.body ?? {});
    const { deviceId } = getDeviceAuth(res);
    await recordUpdateResult(deps, {
      deviceId,
      attemptId: id,
      outcome: body.outcome,
      runningVersion: body.running_version,
      bootId: body.boot_id,
      resetReason: body.reset_reason,
    });
    res.status(204).end();
  });

  router.get(
    '/api/v1/device/firmware/:version',
    requireDevice(deps),
    rateLimit(deps.rateLimiter, 'device-firmware-download', {
      device: FIRMWARE_DOWNLOAD_PER_DEVICE,
    }),
    async (req, res) => {
      const { version } = versionParams.parse(req.params);
      const release = isPlainVersion(version) ? await findPublished(db, version) : null;
      if (!release) throw new HttpError(404, 'not_found', 'Firmware not found');

      const range = parseRange(req.get('Range'), release.sizeBytes);
      if (range === 'unsatisfiable') {
        throw new HttpError(416, 'range_not_satisfiable', 'Range not satisfiable', undefined, {
          'Content-Range': `bytes */${release.sizeBytes}`,
        });
      }

      const path = `${release.imagePath}/app.bin`;
      const file = await firmware.get(path, range ?? undefined);
      if (!file) {
        logger.error(`firmware image missing from the store: ${path}`);
        throw new HttpError(404, 'not_found', 'Firmware not found');
      }

      const length = range ? range.end - range.start + 1 : release.sizeBytes;
      if (file.size !== length) {
        await file.body.cancel();
        logger.error(
          `firmware image size mismatch for ${path}: expected ${length}, store returned ${file.size}`,
        );
        throw new HttpError(500, 'internal', 'Firmware image is inconsistent');
      }
      res.status(range ? 206 : 200).set({
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(length),
        'Accept-Ranges': 'bytes',
        ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${release.sizeBytes}` }),
      });
      await pipeline(Readable.fromWeb(file.body as NodeReadableStream), res);
    },
  );

  return router;
}
