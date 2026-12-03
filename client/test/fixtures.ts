import {
  adminDeviceDetailSchema,
  adminDeviceSchema,
  adminDevicesSummarySchema,
  adminHealthSchema,
  adminNotificationsSchema,
  type AdminDevice,
  type AdminDeviceDetail,
  type AdminDevicesSummary,
  type AdminHealth,
  type AdminNotifications,
  type Channel,
  type DeliveryItem,
  type Device,
  type Invite,
  type InvitePreview,
  type Me,
  type Member,
  type OutageItem,
  type PublicLink,
  type Session,
  type DeviceStats,
} from '@elec/shared/api';

export function meFixture(overrides: Partial<Me> = {}): Me {
  return {
    id: '5b0c1f0e-4f1a-4c39-9d2a-0a8f3c1d2e01',
    email: 'johnny@example.com',
    email_verified: true,
    phone: null,
    phone_verified: false,
    name: 'Johnny',
    language: 'en',
    timezone: 'Europe/Kyiv',
    has_password: true,
    google_linked: false,
    is_admin: false,
    ...overrides,
  };
}

export function sessionFixture(overrides: Partial<Session> = {}): Session {
  return { access_token: 'access-token', expires_in: 900, user: meFixture(), ...overrides };
}

export function outageFixture(overrides: Partial<OutageItem> = {}): OutageItem {
  return {
    id: '9e1d2c3b-4a5f-4e6d-8c7b-1a2b3c4d5e01',
    type: 'OUTAGE',
    started_at: '2026-11-21T16:42:00Z',
    ended_at: '2026-11-21T18:57:00Z',
    duration_s: 8100,
    cause: 'POWER',
    kind: 'LONG',
    ota_attempt_id: null,
    ...overrides,
  };
}

export function deviceFixture(overrides: Partial<Device> = {}): Device {
  return {
    id: '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01',
    name: 'Home',
    role: 'OWNER',
    state: 'ONLINE',
    state_since: '2026-11-21T14:02:00Z',
    last_seen_at: '2026-11-21T16:41:30Z',
    open_outage: null,
    network_pause_until: null,
    settings: {
      ping_interval_s: 30,
      offline_timeout_s: 120,
      short_outage_threshold_s: 180,
      notify_short_outages: true,
      notify_network_outages: true,
      quiet_hours: { start: '23:00', end: '07:00' },
      auto_update: false,
    },
    telemetry: { rssi: -61, uptime_s: 9420, reset_reason: 'POWER_ON' },
    settings_sync: { desired_version: 3, applied_version: 3, pending: false },
    firmware: { version: '2.0.0', available: null, update: null },
    ...overrides,
  };
}

export function channelFixture(overrides: Partial<Channel> = {}): Channel {
  return {
    id: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c01',
    type: 'TELEGRAM_PLATFORM',
    name: 'Home chat',
    enabled: true,
    disabled_reason: null,
    config: { chat_id: '-1001234567890' },
    created_at: '2026-11-21T16:42:00Z',
    device_ids: [],
    failures: 0,
    language: null,
    ...overrides,
  };
}

export function webhookFixture(overrides: Partial<Channel> = {}): Channel {
  return channelFixture({
    id: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c09',
    type: 'WEBHOOK',
    name: 'Automation',
    config: {
      url: 'https://hooks.example.com/elec',
      events: ['device.offline', 'device.online'],
    },
    ...overrides,
  });
}

export function deliveryFixture(overrides: Partial<DeliveryItem> = {}): DeliveryItem {
  return {
    id: '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a01',
    event: 'device.offline',
    device_id: '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01',
    status: 'SENT',
    attempts: 1,
    last_attempt_at: '2026-11-21T16:42:05Z',
    last_error: null,
    created_at: '2026-11-21T16:42:00Z',
    ...overrides,
  };
}

export function memberFixture(overrides: Partial<Member> = {}): Member {
  return {
    user_id: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e01',
    name: 'Mary',
    email: 'mary@example.com',
    phone: null,
    role: 'VIEWER',
    joined_at: '2026-11-21T16:42:00Z',
    ...overrides,
  };
}

export function inviteFixture(overrides: Partial<Invite> = {}): Invite {
  return {
    id: '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f01',
    email: 'anna@example.com',
    phone: null,
    expires_at: '2026-11-28T16:42:00Z',
    created_at: '2026-11-21T16:42:00Z',
    ...overrides,
  };
}

export function publicLinkFixture(overrides: Partial<PublicLink> = {}): PublicLink {
  return {
    id: '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a01',
    level: 'STATE',
    label: 'Kitchen',
    expires_at: null,
    last_viewed_at: null,
    created_at: '2026-11-20T09:00:00Z',
    ...overrides,
  };
}

export function invitePreviewFixture(overrides: Partial<InvitePreview> = {}): InvitePreview {
  return {
    device_name: 'Home',
    inviter_name: 'John',
    email: 'mary@example.com',
    phone: null,
    expires_at: '2026-11-28T16:42:00Z',
    accepted: false,
    ...overrides,
  };
}

export function statsFixture(overrides: Partial<DeviceStats> = {}): DeviceStats {
  const days = Array.from({ length: 7 }, (_day, index) => ({
    from: new Date(Date.parse('2026-11-15T22:00:00Z') + index * 86_400_000).toISOString(),
    to: new Date(Date.parse('2026-11-16T22:00:00Z') + index * 86_400_000).toISOString(),
    outages: index === 1 ? 2 : 0,
    power_blips: index === 3 ? 1 : 0,
    total_downtime_s: index === 1 ? 3600 : 0,
    network_downtime_s: 0,
    availability_pct: index === 1 ? 95.83 : 100,
  }));
  return {
    period: 'WEEK',
    timezone: 'Europe/Kyiv',
    from: '2026-11-15T22:00:00Z',
    to: '2026-11-22T22:00:00Z',
    bucket: 'DAY',
    monitoring_since: '2026-10-02T09:14:05Z',
    outages: 7,
    long_outages: 3,
    open_outage: false,
    power_blips: 2,
    by_cause: { power: 5, network: 1, unknown: 1 },
    total_downtime_s: 28800,
    network_downtime_s: 0,
    avg_outage_s: 4114,
    longest_outage_s: 14400,
    availability_pct: 95.24,
    buckets: days,
    ...overrides,
  };
}

export function adminHealthFixture(overrides: Partial<AdminHealth> = {}): AdminHealth {
  return {
    ...adminHealthSchema.parse({
      status: 'OK',
      instance: { id: 'ip-10-0-0-5:4123', started_at: '2026-11-20T10:00:00Z', uptime_s: 86400 },
      database: { latency_ms: 3 },
      workers: [
        {
          worker: 'main',
          instance_id: 'ip-10-0-0-5:4123',
          beat_at: '2026-11-21T16:41:58Z',
          age_s: 2,
          status: 'OK',
        },
        {
          worker: 'delivery',
          instance_id: 'ip-10-0-0-5:4123',
          beat_at: '2026-11-21T16:41:57Z',
          age_s: 3,
          status: 'OK',
        },
      ],
      errors: { last_hour: 0, last_24h: 4, last_error_at: '2026-11-21T09:15:00Z' },
    }),
    ...overrides,
  };
}

export function adminNotificationsFixture(
  overrides: Partial<AdminNotifications> = {},
): AdminNotifications {
  return {
    ...adminNotificationsSchema.parse({
      queue: [
        {
          type: 'TELEGRAM_PLATFORM',
          queued: 3,
          retrying: 1,
          due: 3,
          oldest_due_at: '2026-11-21T16:40:00Z',
        },
        { type: 'WEBHOOK', queued: 0, retrying: 0, due: 0, oldest_due_at: null },
      ],
      failures_24h: 1,
      recent_failures: [
        {
          id: '7d2e9a10-5b3c-4d6e-8f70-1a2b3c4d5e01',
          channel_type: 'WEBHOOK',
          event: 'device.offline',
          attempts: 8,
          last_error: 'HTTP 500',
          last_attempt_at: '2026-11-21T16:30:00Z',
          created_at: '2026-11-21T14:00:00Z',
          device: { id: '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01', name: 'Home' },
        },
      ],
    }),
    ...overrides,
  };
}

export function adminSummaryFixture(
  overrides: Partial<AdminDevicesSummary> = {},
): AdminDevicesSummary {
  return {
    ...adminDevicesSummarySchema.parse({
      total: 120,
      by_state: { PENDING: 3, ONLINE: 100, OFFLINE: 15, UPDATING: 2 },
      by_firmware: [
        { version: '1.2.0', count: 80 },
        { version: null, count: 3 },
      ],
    }),
    ...overrides,
  };
}

export function adminDeviceDetailFixture(
  overrides: Partial<AdminDeviceDetail> = {},
): AdminDeviceDetail {
  return {
    ...adminDeviceDetailSchema.parse({
      id: '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01',
      name: 'Home',
      state: 'ONLINE',
      state_since: '2026-11-21T14:02:00Z',
      last_seen_at: '2026-11-21T16:41:30Z',
      fw_version: '1.2.0',
      created_at: '2026-10-01T09:00:00Z',
      owner: {
        id: '5b0c1f0e-4f1a-4c39-9d2a-0a8f3c1d2e01',
        name: 'John',
        email: 'john@example.com',
        phone: null,
      },
      last_update: null,
      viewers: 2,
      settings: {
        ping_interval_s: 20,
        offline_timeout_s: 40,
        settings_version: 3,
        applied_settings_version: 3,
        auto_update: false,
      },
      telemetry: { rssi: -61, uptime_s: 5400, boot_id: 'boot-1' },
      recent_outages: [],
      recent_updates: [],
    }),
    ...overrides,
  };
}

export function adminDeviceFixture(overrides: Partial<AdminDevice> = {}): AdminDevice {
  return {
    ...adminDeviceSchema.parse({
      id: '4c0f6a1e-2b3d-4e5f-9a8b-7c6d5e4f3a01',
      name: 'Home',
      state: 'ONLINE',
      state_since: '2026-11-21T14:02:00Z',
      last_seen_at: '2026-11-21T16:41:30Z',
      fw_version: '1.2.0',
      created_at: '2026-10-01T09:00:00Z',
      owner: {
        id: '5b0c1f0e-4f1a-4c39-9d2a-0a8f3c1d2e01',
        name: 'John',
        email: 'john@example.com',
        phone: null,
      },
      last_update: null,
    }),
    ...overrides,
  };
}
