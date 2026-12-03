import { z } from 'zod';
import { deviceRoles, deviceStates, publicLinkLevels } from '../enums.ts';
import { isoDate, page } from './common.ts';
import { checkRange, deviceNameSchema, outageItemSchema, rangeQueryFields } from './devices.ts';

const levelSchema = z.enum(publicLinkLevels);

export const publicLinkSchema = z
  .object({
    id: z.uuid(),
    level: levelSchema,
    label: z.string().nullable(),
    expires_at: isoDate.nullable(),
    last_viewed_at: isoDate.nullable(),
    created_at: isoDate,
    url: z.string().optional(),
  })
  .meta({ id: 'PublicLink' });

export const publicLinksSchema = z.object({ items: z.array(publicLinkSchema) });

export const createPublicLinkBodySchema = z.strictObject({
  level: levelSchema,
  label: deviceNameSchema.nullable().optional(),
  expires_in_days: z.int().min(1).max(365).nullable().optional(),
});

export const publicLinkPatchSchema = z.strictObject({
  level: levelSchema.optional(),
  label: deviceNameSchema.nullable().optional(),
});

export const publicLinkParamsSchema = z.object({ id: z.uuid(), linkId: z.uuid() });

export const publicTokenParamsSchema = z.object({ token: z.string().min(1).max(128) });

export const publicOutageItemSchema = outageItemSchema
  .omit({ ota_attempt_id: true })
  .meta({ id: 'PublicOutageItem' });

export const publicOutagesQuerySchema = z.object(rangeQueryFields).superRefine(checkRange);

export const publicOutagesPageSchema = page(publicOutageItemSchema);

export const publicPersonSchema = z.object({
  name: z.string(),
  role: z.enum(deviceRoles),
});

export const publicStatusSchema = z
  .object({
    name: z.string(),
    level: levelSchema,
    state: z.enum(deviceStates),
    state_since: isoDate,
    last_seen_at: isoDate.nullable(),
    open_outage: publicOutageItemSchema.nullable(),
    people: z.array(publicPersonSchema).nullable(),
  })
  .meta({ id: 'PublicStatus' });

export type PublicLink = z.infer<typeof publicLinkSchema>;
export type PublicStatus = z.infer<typeof publicStatusSchema>;
export type PublicOutageItem = z.infer<typeof publicOutageItemSchema>;
export type PublicPerson = z.infer<typeof publicPersonSchema>;
