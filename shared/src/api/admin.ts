import { z } from 'zod';
import {
  channelTypes,
  deliveryEvents,
  deviceStates,
  updateOutcomes,
  updateStatuses,
} from '../enums.ts';
import { isoDate, limitSchema, page } from './common.ts';
import { outageItemSchema } from './devices.ts';

export const workerStatuses = ['OK', 'STALE', 'MISSING'] as const;
export type WorkerStatus = (typeof workerStatuses)[number];

export const healthStatuses = ['OK', 'DEGRADED'] as const;

const count = z.number().int();

export const adminWorkerSchema = z.object({
  worker: z.string(),
  instance_id: z.string().nullable(),
  beat_at: isoDate.nullable(),
  age_s: count.nullable(),
  status: z.enum(workerStatuses),
});

export const adminHealthSchema = z.object({
  status: z.enum(healthStatuses),
  instance: z.object({ id: z.string(), started_at: isoDate, uptime_s: count }),
  database: z.object({ latency_ms: z.number() }),
  workers: z.array(adminWorkerSchema),
  errors: z.object({ last_hour: count, last_24h: count, last_error_at: isoDate.nullable() }),
});

export const adminDevicesSummarySchema = z.object({
  total: count,
  by_state: z.record(z.enum(deviceStates), count),
  by_firmware: z.array(z.object({ version: z.string().nullable(), count })),
});

export const adminDeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(deviceStates),
  state_since: isoDate,
  last_seen_at: isoDate.nullable(),
  fw_version: z.string().nullable(),
  created_at: isoDate,
  owner: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
  }),
  last_update: z
    .object({
      status: z.enum(updateStatuses),
      outcome: z.enum(updateOutcomes).nullable(),
      to_version: z.string(),
      finished_at: isoDate.nullable(),
    })
    .nullable(),
});

export const adminDevicesQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  state: z.enum(deviceStates).optional(),
  firmware: z.string().max(100).optional(),
  cursor: z.string().max(512).optional(),
  limit: limitSchema,
});

export const adminDevicesPageSchema = page(adminDeviceSchema);

export const adminDeviceDetailSchema = adminDeviceSchema.extend({
  viewers: count,
  settings: z.object({
    ping_interval_s: count,
    offline_timeout_s: count,
    settings_version: count,
    applied_settings_version: count.nullable(),
    auto_update: z.boolean(),
  }),
  telemetry: z.object({
    rssi: count.nullable(),
    uptime_s: count.nullable(),
    boot_id: z.string().nullable(),
  }),
  recent_outages: z.array(outageItemSchema),
  recent_updates: z.array(
    z.object({
      id: z.string(),
      status: z.enum(updateStatuses),
      outcome: z.enum(updateOutcomes).nullable(),
      to_version: z.string(),
      running_version: z.string().nullable(),
      created_at: isoDate,
      started_at: isoDate.nullable(),
      finished_at: isoDate.nullable(),
    }),
  ),
});

export const adminNotificationsSchema = z.object({
  queue: z.array(
    z.object({
      type: z.enum(channelTypes),
      queued: count,
      retrying: count,
      due: count,
      oldest_due_at: isoDate.nullable(),
    }),
  ),
  failures_24h: count,
  recent_failures: z.array(
    z.object({
      id: z.string(),
      channel_type: z.enum(channelTypes),
      event: z.enum(deliveryEvents),
      attempts: count,
      last_error: z.string().nullable(),
      last_attempt_at: isoDate.nullable(),
      created_at: isoDate,
      device: z.object({ id: z.string(), name: z.string() }),
    }),
  ),
});

export type AdminWorker = z.infer<typeof adminWorkerSchema>;
export type AdminHealth = z.infer<typeof adminHealthSchema>;
export type AdminDevicesSummary = z.infer<typeof adminDevicesSummarySchema>;
export type AdminDevice = z.infer<typeof adminDeviceSchema>;
export type AdminDevicesQuery = z.infer<typeof adminDevicesQuerySchema>;
export type AdminDevicesPage = z.infer<typeof adminDevicesPageSchema>;
export type AdminDeviceDetail = z.infer<typeof adminDeviceDetailSchema>;
export type AdminNotifications = z.infer<typeof adminNotificationsSchema>;
