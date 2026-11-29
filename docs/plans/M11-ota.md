# M11 — Remote device management and OTA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** owners change device settings remotely and install signed firmware
over Wi-Fi, manually or automatically. A missed update deadline is treated
as an outage with its own alert.

**Architecture:** the database already has every table and column M11
needs (`firmware_release`, `firmware_update_attempt`, device settings
columns), so M11 has no migration. The server adds the device-side
settings and OTA endpoints, the owner install and cancel endpoints, an OTA
module (`server/src/ota/`) that owns the window rules, and a worker step
that expires windows. Check-in, OTA and worker code lock the device row
first and share one `expireAttempt` helper. The firmware adds pure,
natively tested modules in `lib/core` (protocol parsing, the OTA record
state machine, the update-check schedule) and device glue in `src/` that
streams the image to the inactive slot, verifies it with mbedtls and
confirms or rolls back. The client adds a firmware card and the
auto-update switch.

**Tech Stack:** Express 5, Drizzle, Zod + zod-openapi, Vitest on PGlite
(locks on real Postgres in `*.pg.test.ts`), PlatformIO pioarduino (Arduino
core 3.x, ESP-IDF 5) with Unity native tests, React + TanStack Query with
`components/ui`.

**Spec:** [PROJECT_V2.md](../PROJECT_V2.md) §4 Remote configuration,
Firmware distribution and OTA updates, §5 state machine and acceptance
checks · [API.md](../API.md) §2 Device API, §4 Devices and Firmware ·
[DATABASE.md](../DATABASE.md) §4 `device`, §5 · [DEVICE_STATUS.md](../DEVICE_STATUS.md).

## Global Constraints

- Lock order: `device` row first, then outages, attempts, deliveries. Worker
  selects use `for update skip locked` and re-check the condition after
  taking the lock (D §9).
- No HTTP, Telegram or storage calls inside a transaction.
- OTA reports (`start`, `result`) never change `device.last_seen_at`.
- Tests: controlled clock (`FakeClock`), no real timers, each test under
  ~1 s alone. Vitest timeout stays at the workspace 30 s. Run the full
  `npm test` from the root before calling a task done.
- Every new client endpoint gets stranger / viewer / owner access tests in
  `server/src/http/devices/access.test.ts`.
- User-facing text uses i18n keys present in uk, en and ru
  (`shared/src/i18n/locales/*`). The parity test enforces it.
- Client: build controls from `client/src/components/ui`. New content gets
  `data-motion="enter"`. Use motion tokens only.
- Firmware: never log the device token, the Wi-Fi password, the pairing
  code or the signature bytes. `partitions.csv`, `keys/` and the platform
  version do not change.
- Docs change in the same commit as the behaviour: API.md (endpoints),
  DEVICE_STATUS.md (LED, serial lines), PROJECT_V2.md (decisions).
- No code comments except for truly non-obvious logic.

## Decisions made in this plan

1. **Q12 window: 10 min** (`OTA_WINDOW_S = 600`). `start` sets
   `window_ends_at = now + 600 s`. Retries return the stored deadline.
2. **Self-check:** after the OTA reboot the new image counts as healthy
   only when the API answers its `update_finished` (`SUCCEEDED`) with `2xx`
   within **3 min** of boot. Then it calls
   `esp_ota_mark_app_valid_cancel_rollback()`. Otherwise it calls
   `esp_ota_mark_app_invalid_rollback_and_reboot()`, and the old firmware
   reports `ROLLED_BACK` from its saved record.
3. **Timeout alert:** an expired window opens an `OUTAGE` with
   `started_at = window_ends_at`, `ota_attempt_id` set, cause `UNKNOWN` when
   closed, and `off_alert_due_at = now`. The short-outage threshold and the
   network pause do not delay it. Webhooks keep `device.offline` (the
   payload's `outage.ota_attempt_id` says it is an update). Telegram uses
   `telegram.updateTimeout.*` text when `ota_attempt_id` is set.
4. **Q14:** `GET /firmware/releases` is **dropped**. `DELETE
   /devices/:id/firmware-update`, `GET /device/settings`, `POST
   /device/settings/applied`, `GET /device/firmware/:version` and
   `X-Settings-Version` are **accepted**. Remove their **(proposed)** markers.
5. **Q13:** `update.status` lists `CANCELLED` in API.md. Close D §12 Q5.
6. **Compatibility:** `parseFwVersion(fw)` reads `MAJOR.MINOR.PATCH` with an
   optional `-dev` suffix as its base version code, otherwise `null`. A
   release is compatible when it is published, `STABLE`, and its
   `version_code` is above the device's. `firmware.available` is the newest
   compatible version, or `null` (unknown firmware included).
7. **`firmware.update`** in `GET /devices/:id` is the device's latest
   attempt of any status (lateral `limit 1` on
   `firmware_update_attempt_device_idx`, like `admin/devices.ts`), joined to
   its release version. List items stay without `firmware`.
8. **Install:** `POST /devices/:id/firmware-update` `{ version? }` creates a
   `QUEUED` attempt with `requested_by = caller`. No version means
   `firmware.available`. `409 conflict` when there is no compatible
   version, the version is not compatible, or an attempt is already
   `QUEUED`/`INSTALLING` (also catch the `firmware_update_attempt_one_active`
   unique violation). Explicit installs ignore earlier failures.
9. **Cancel:** `DELETE` sets the `QUEUED` attempt to `CANCELLED` → `204`.
   `409` when it is `INSTALLING`, `404 not_found` when nothing is queued.
10. **Automatic OTA:** `GET /device/updates/pending` first returns the
    active attempt (`QUEUED`, or `INSTALLING` with an open window). Otherwise,
    with `auto_update` on, it creates a `QUEUED` attempt with
    `requested_by = null` for the newest compatible release. The release is
    skipped when this device already has an attempt for it in `FINISHED`,
    `TIMED_OUT` or `CANCELLED`. A `QUEUED` attempt whose release is not
    above the device's firmware (for example after a USB flash to a newer
    version) is set to `CANCELLED` first, so it never installs a downgrade.
11. **Pending payload:** `sha256` and `signature` are lowercase hex.
    `url` is `${urls.api}/api/v1/device/firmware/<version>`.
12. **Download:** `GET /api/v1/device/firmware/:version` needs the device
    token, serves published releases only, and supports one
    `Range: bytes=<start>-[<end>]`. Answers: `206` with `Content-Range`, or
    `416` (`range_not_satisfiable`, new error code) with
    `Content-Range: bytes */<size>`. `Content-Length` is always set.
13. **Rate limits** (per device): `DEVICE_API = { limit: 30, windowS: 60 }`
    shared by settings, applied, pending, start and result.
    `FIRMWARE_DOWNLOAD_PER_DEVICE = { limit: 10, windowS: 600 }`.
14. **Settings applied:** `POST /device/settings/applied` and the ping's
    `settings_version` both go through `appliedSettingsChanges`. A version
    above `applied_settings_version` and not above `settings_version` is
    stored. When it equals `settings_version`, `previous_ping_interval_s` is
    cleared and an `ONLINE` device's `offline_at` is recomputed. Older or
    unknown versions change nothing.
15. **Ping headers:** every `204` (duplicates too) carries
    `X-Settings-Version: <settings_version>`, plus
    `X-Firmware-Update: pending` when a `QUEUED` attempt exists. CORS does
    not need them (devices only).
16. **Result baseline:** the result body carries `reset_reason` (the
    reporting boot's reason; missing means `SOFTWARE`, unknown values are
    caught as `UNKNOWN`). When a result's `boot_id` differs from
    `device.boot_id`, the handler sets `boot_id = result boot_id`,
    `seq = null`, `fw_version = running_version`, and inserts
    `device_boot (reset_reason = reported reason)` with `on conflict do
    nothing`. The following `BOOT` (seq 1) is then a known boot: no power
    blip. Exception: inside the window, a new boot with `POWER_ON` or
    `BROWNOUT` (`isPowerReset`) keeps `boot_id`, `seq` and `device_boot`
    unchanged and only sets `fw_version`, so the following `BOOT` records
    the power blip. A late result (`TIMED_OUT`) always baselines, because
    the deadline outage already records the downtime.
17. **Check-in while `UPDATING`:** with an open window the state stays and
    the live fields update. With an expired window the check-in first runs
    `expireAttempt` and then recovers like `OFFLINE` (cause `UNKNOWN`, one
    summary). With no `INSTALLING` attempt (inconsistent row) the device
    goes `ONLINE` with `state_since = now` and no event.
18. **First OTA-capable firmware is 2.2.0.** Boards on 2.0.0 or 2.1.0 need
    one USB reflash. No user devices exist yet (release constraint).
19. **Release publishing (Q9) is already built** (M5: `firmware-release.yml`,
    `firmware-publish.yml`, `scripts/firmware-release.ts`). M11 adds no
    publishing code. Its roadmap deliverable is met by `firmware.available`
    (Task 3).

## Review Focus

1. **Power cut during download:** the board reboots into the old image with
   a `STARTING`/`INSTALLING` record. It must report `FAILED` once and then
   ping normally (firmware Task 8 test `test_resume_mid_download_reports_failed`).
2. **Result lost, device already pinging:** a `BOOT` arrives while
   `UPDATING` and the window is still open. The state must stay `UPDATING`
   until the result or the deadline (server Task 6 test
   `boot while updating keeps state`).
3. **Owner cancels while the device is starting:** `start` on a
   `CANCELLED` attempt is `409`, and the device must drop its record and not
   flash (server Task 5 test `start on cancelled attempt is 409`, firmware
   Task 8 test `test_start_conflict_clears_record`).
4. **Release deleted from storage but row published:** download returns
   `404` and logs. The device reports `FAILED`, not a crash loop (server
   Task 4 test `missing image is 404`).
5. **Settings changed twice before the device applies them:** applying the
   older version keeps `previous_ping_interval_s`, and the newer one clears
   it (server Task 2 test `applying an older version keeps the allowance`).

---

### Task 1: Shared schemas and spec decisions

**Files:**

- Modify: `shared/src/api/devices.ts`, `shared/src/api/common.ts` (add `range_not_satisfiable` to `errorCodes`)
- Create: `shared/src/api/firmware.test.ts`
- Modify: `docs/PROJECT_V2.md` §4 (decisions 1–3), `docs/API.md` (decisions 4, 5, 11, 12, 13), `docs/DATABASE.md` §12 Q5, `docs/ROADMAP.md` (M11 🟡; Q12, Q13 ✅; Q14 add "✅ M11: …")

**Interfaces:**

- Produces (in `shared/src/api/devices.ts`, exported from `@elec/shared/api`):
  - `firmwareUpdateSchema` (`meta id 'FirmwareUpdate'`): `{ attempt_id: string, version: string, status: enum(updateStatuses), window_ends_at: isoDate|null, outcome: enum(updateOutcomes)|null, finished_at: isoDate|null }`, type `FirmwareUpdate`
  - `deviceSchema.firmware.update: firmwareUpdateSchema.nullable()`
  - `firmwareInstallBodySchema = z.strictObject({ version: z.string().min(1).max(32).optional() })`

- [ ] **Step 1: Write failing tests** in `firmware.test.ts`: `firmwareUpdateSchema` parses `{ attempt_id: 'a', version: '2.2.0', status: 'CANCELLED', window_ends_at: null, outcome: null, finished_at: null }`. It rejects `status: 'DONE'`. `firmwareInstallBodySchema` accepts `{}` and `{ version: '2.2.0' }` and rejects `{ version: '' }` and `{ foo: 1 }`. `deviceSchema.shape.firmware.shape.update` accepts `null`.
- [ ] **Step 2: Run** `npm test -w shared -- firmware` → FAIL.
- [ ] **Step 3: Implement** the schemas. `toDevice` in `server/src/http/devices/views.ts` still returns `update: null` (Task 3 fills it).
- [ ] **Step 4: Run** `npm test -w shared && npm run typecheck` → PASS. Run `npm test -w server -- -u openapi.snapshot` and check that the only diff is the `FirmwareUpdate` component and the error code.
- [ ] **Step 5: Update the docs** listed above. Leave the endpoint text to the tasks that build each endpoint, and change only the decisions here.
- [ ] **Step 6: Commit** `Plan OTA decisions and firmware schemas`.

### Task 2: Settings sync

**Files:**

- Modify: `server/src/devices/settings.ts`, `server/src/monitoring/checkIn.ts`, `server/src/http/device/ping.ts`, `server/src/rateLimit/limiter.ts`, `server/src/http/app.ts` (mount), `server/src/http/openapi.ts` (paths)
- Create: `server/src/http/device/settings.ts`, `server/src/http/device/settings.test.ts`
- Test: `server/src/devices/settings.test.ts`, `server/src/http/device/ping.test.ts`

**Interfaces:**

- Produces:
  - `appliedSettingsChanges(current: DeviceRow, version: number): DeviceChanges | null` in `devices/settings.ts` (decision 14)
  - `DEVICE_API: RateRule = { limit: 30, windowS: 60 }` in `limiter.ts`
  - `recordCheckIn` now returns `CheckInReply = { status: CheckInResult; settingsVersion: number; updateQueued: boolean }`. `updateQueued` stays `false` until Task 4.
  - `settingsRouter(deps)` with `GET /api/v1/device/settings` → `200 { version, ping_interval_s }` and `POST /api/v1/device/settings/applied` `{ version: int ≥ 1 }` → `204`. Both `requireDevice` + `rateLimit(..., 'device-api', { device: DEVICE_API })`.

- [ ] **Step 1: Write failing tests.**
  - `settings.test.ts` (pure): with `settingsVersion 3, applied 2, previous 20, interval 30`, `appliedSettingsChanges(row, 3)` → `{ appliedSettingsVersion: 3, previousPingIntervalS: null, offlineAt: lastSeenAt + 60 s }` for an `ONLINE` row with `offlineTimeoutS 60`. `(row, 2)` → `null`. `(row, 4)` → `null`. **applying an older version keeps the allowance**: `settingsVersion 4, applied 2`, `(row, 3)` → `{ appliedSettingsVersion: 3 }` only.
  - `http/device/settings.test.ts` (PGlite + supertest): GET returns `{ version: 1, ping_interval_s: 20 }` for a paired device. Unknown token → `401`. POST applied with the current version clears `previous_ping_interval_s` in the row. POST `{ version: 0 }` → `400`. The 31st request in a minute → `429`.
  - `ping.test.ts`: a `204` carries `X-Settings-Version: 1`. A duplicate also carries it. A ping with `settings_version` equal to the desired version marks it applied.
- [ ] **Step 2: Run** `npm test -w server -- settings ping` → FAIL.
- [ ] **Step 3: Implement.** In `recordCheckIn`, merge `appliedSettingsChanges(current, checkIn.settingsVersion)` into the final update when `settingsVersion` is present. Compute `offlineAt` with the cleared allowance. Pass `settings_version` from the ping body into `CheckIn` as `settingsVersion?: number`.
- [ ] **Step 4: Run** `npm test -w server` → PASS. Update the OpenAPI snapshot and review it.
- [ ] **Step 5: Update API.md §2** (both endpoints and the header, decision 13 limits). Remove the "Until OTA ships: `settings_version` is accepted and ignored" sentence.
- [ ] **Step 6: Commit** `Sync device settings on check-in`.

### Task 3: Firmware view, install and cancel

**Files:**

- Modify: `server/src/firmware/releases.ts`, `server/src/devices/queries.ts`, `server/src/http/devices/views.ts`, `server/src/http/devices/devices.ts` (or a new `server/src/http/devices/firmwareUpdate.ts` router, mounted in `app.ts`)
- Create: `server/src/ota/install.ts`, `server/src/ota/install.test.ts`, `server/src/http/devices/firmwareUpdate.test.ts`
- Test: `server/src/firmware/releases.test.ts`, `server/src/http/devices/access.test.ts`

**Interfaces:**

- Produces:
  - `parseFwVersion(fw: string | null): number | null` and `availableVersion(latest: FirmwareReleaseRow | null, fw: string | null): string | null` in `firmware/releases.ts`. Also `findCompatible(db, fw, version?): Promise<FirmwareReleaseRow | null>`.
  - `DeviceView.lastUpdate: { attempt: AttemptRow; version: string } | null` (detail query only). `toDevice(view, latest)` fills `firmware.available` and `firmware.update`.
  - `AttemptRow = typeof firmwareUpdateAttempt.$inferSelect`, `toFirmwareUpdate(attempt, version): FirmwareUpdate` in `views.ts`
  - `queueInstall(db, { deviceId, userId, version?: string, now }): Promise<{ attempt: AttemptRow; version: string }>`, which throws `HttpError(409, 'conflict', …)` per decision 8
  - `cancelInstall(db, { deviceId, now }): Promise<void>`, which throws `404` / `409` per decision 9
  - Routes: `POST /api/v1/devices/:id/firmware-update` → `202 FirmwareUpdate`, `DELETE` → `204`. Owner only (`getAccessibleDevice` + owner check like `PATCH`).

- [ ] **Step 1: Write failing tests.**
  - `releases.test.ts`: `parseFwVersion('2.1.0')` = `2001000`. `parseFwVersion('0.0.0-dev')` = `0`. `parseFwVersion('2.1')`, `('x')` and `(null)` = `null`. `availableVersion(release 2.2.0, '2.1.0')` = `'2.2.0'`. `(…, '2.2.0')` = `null`. `(null, '2.1.0')` = `null`.
  - `install.test.ts` (PGlite, releases inserted directly): queue with no version picks the newest published STABLE. A draft or `BETA` release is never picked. A version at or below the device's → `409`. A second queue while `QUEUED` → `409`. An explicit retry of a version with a `TIMED_OUT` attempt succeeds. Cancel `QUEUED` → status `CANCELLED`. Cancel `INSTALLING` → `409`. Cancel with nothing queued → `404`.
  - `firmwareUpdate.test.ts`: `POST` → `202` with `status: 'QUEUED'`, `window_ends_at: null`. `GET /devices/:id` then shows `firmware.update.status 'QUEUED'` and `firmware.available '2.2.0'`. `GET /devices` items have no `firmware` key.
  - `access.test.ts`: both routes → stranger `404`, viewer `403`, owner `202` / `204`.
- [ ] **Step 2: Run** `npm test -w server -- releases install firmwareUpdate access` → FAIL.
- [ ] **Step 3: Implement.** The device detail route loads `latestPublished(db)` once and passes it to `toDevice`.
- [ ] **Step 4: Run** `npm test -w server` → PASS. Update the snapshot.
- [ ] **Step 5: Update API.md §4 Firmware** (drop `GET /firmware/releases`, describe install, cancel and `firmware.update`). Remove "Until OTA ships, `firmware.available` and `firmware.update` are `null`".
- [ ] **Step 6: Commit** `Queue and cancel firmware installs`.

### Task 4: Pending update, ping trigger and image download

**Files:**

- Create: `server/src/ota/pending.ts`, `server/src/ota/pending.test.ts`, `server/src/http/device/updates.ts`, `server/src/http/device/updates.test.ts`, `server/src/http/range.ts`, `server/src/http/range.test.ts`
- Modify: `server/src/firmware/store.ts` (+ `store.test.ts`), `server/src/monitoring/checkIn.ts`, `server/src/http/device/ping.ts`, `server/src/rateLimit/limiter.ts`, `server/src/http/app.ts`, `server/src/http/openapi.ts`

**Interfaces:**

- Consumes: `findCompatible`, `parseFwVersion` (Task 3), `DEVICE_API` (Task 2)
- Produces:
  - `pendingUpdate(deps, deviceId): Promise<{ attempt: AttemptRow; release: FirmwareReleaseRow } | null>` (decision 10, one transaction, device row locked first)
  - `FirmwareStore.get(path: string, range?: { start: number; end: number }): Promise<StoredFile | null>`. Supabase sends `Range: bytes=start-end` and accepts `206`. fs uses `createReadStream(file, { start, end })`. memory slices.
  - `parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null` in `http/range.ts`
  - `FIRMWARE_DOWNLOAD_PER_DEVICE: RateRule = { limit: 10, windowS: 600 }`
  - `updatesRouter(deps)`: `GET /api/v1/device/updates/pending` → `200 { attempt_id, version, url, size, sha256, signature }` | `204`. `GET /api/v1/device/firmware/:version` → `200` / `206` / `404` / `416`.
  - `CheckInReply.updateQueued` is true when a `QUEUED` attempt exists. The ping route sets `X-Firmware-Update: pending`.

- [ ] **Step 1: Write failing tests.**
  - `range.test.ts` (`test.each`, size 1000): `undefined` → `null`. `'bytes=0-'` → `{0, 999}`. `'bytes=500-599'` → `{500, 599}`. `'bytes=990-2000'` → `{990, 999}`. `'bytes=1000-'` → `'unsatisfiable'`. `'bytes=5-1'`, `'bytes=-100'`, `'bytes=0-1,5-6'` and `'items=0-1'` → `'unsatisfiable'`.
  - `pending.test.ts`: a `QUEUED` attempt is returned. Auto off with nothing queued → `null`. Auto on → creates a `QUEUED` attempt with `requestedBy null` for the newest compatible release. A second call returns the same attempt (no duplicate). Auto skips a release with a `TIMED_OUT`, `FINISHED`/`FAILED` or `CANCELLED` attempt for this device, and offers a newer release. An `INSTALLING` attempt with an expired window is not returned.
  - `updates.test.ts` (supertest, `memoryStore`): pending `200` has hex `sha256` (64 chars) and the `url` from `testConfig.urls.api`. `204` when nothing is pending. Download without `Range` → `200`, `Content-Length` = size, exact bytes. `Range: bytes=100-` → `206`, `Content-Range: bytes 100-<size-1>/<size>`, the tail bytes. `bytes=<size>-` → `416`. A draft version → `404`. **missing image is 404** (row published, store empty). No token → `401`.
  - `ping.test.ts`: after `queueInstall`, a ping `204` has `X-Firmware-Update: pending`. Without one the header is absent.
  - `store.test.ts`: fs and memory stores return `end - start + 1` bytes for a range. Supabase sends a `Range` header (fake fetch).
- [ ] **Step 2: Run** `npm test -w server -- range pending updates ping store` → FAIL.
- [ ] **Step 3: Implement.** Stream with `pipeline(Readable.fromWeb(...), res)` like `firmware.ts`.
- [ ] **Step 4: Run** `npm test -w server` → PASS. Update the snapshot.
- [ ] **Step 5: Update API.md §2** (pending payload, download with `Range`, limits).
- [ ] **Step 6: Commit** `Offer pending updates and serve OTA images`.

### Task 5: Update start and result

**Files:**

- Create: `server/src/ota/window.ts`, `server/src/ota/window.test.ts`
- Modify: `server/src/http/device/updates.ts` (+ `updates.test.ts`), `server/src/monitoring/plan.ts` (`OpenOutage.otaAttemptId`), `server/src/monitoring/checkIn.ts` (select `otaAttemptId`)

**Interfaces:**

- Consumes: `offlineDeadline` (`monitoring/rules.ts`), `NotificationQueue`
- Produces (in `ota/window.ts`):
  - `OTA_WINDOW_S = 600`
  - `startUpdate(deps, { deviceId, attemptId, version, bootId }): Promise<{ windowEndsAt: Date }>`
  - `recordUpdateResult(deps, { deviceId, attemptId, outcome: UpdateOutcome, runningVersion, bootId }): Promise<void>`
  - `expireAttempt(tx, deps, { device: DeviceRow, attempt: AttemptRow, now: Date }): Promise<OutageRow>`. It sets the attempt to `TIMED_OUT`, the device to `OFFLINE` with `state_since = window_ends_at` and `offline_at = null`, and inserts the outage per decision 3. It queues nothing itself.
  - `restoreAfterUpdate(tx, device: DeviceRow, { bootId, runningVersion, now }): Promise<void>` (decision 16, `ONLINE`, `state_since = now`, `offline_at = offlineDeadline(now, device)`)
  - Routes: `POST /api/v1/device/updates/:id/start` `{ version, boot_id }` → `200 { attempt_id, window_ends_at }`. `POST …/result` `{ outcome, running_version, boot_id }` → `204`. `DEVICE_API` limit.
- `planOffline`: an open outage with `otaAttemptId` closes with cause `UNKNOWN`.

Rules (A §2, P §4):

| Attempt                                        | `start`                                                                     | `result`                                                                                                                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| not this device's                              | `404`                                                                       | `404`                                                                                                                                                                                                       |
| `QUEUED`, device `ONLINE`, version matches     | → `INSTALLING`, device `UPDATING`, `state_since = now`, `offline_at = null` | `409`                                                                                                                                                                                                       |
| `QUEUED`, device not `ONLINE` or wrong version | `409`                                                                       | `409`                                                                                                                                                                                                       |
| `INSTALLING`, window open                      | `200`, stored deadline                                                      | → `FINISHED` + outcome columns, `restoreAfterUpdate`                                                                                                                                                        |
| `INSTALLING`, window passed                    | `410 expired`                                                               | `expireAttempt`, then as the late row below                                                                                                                                                                 |
| `TIMED_OUT`, no outcome                        | `410`                                                                       | fill outcome columns. If the open outage has this `ota_attempt_id`: close it (cause `UNKNOWN`, kind from the gap), notify `recovery` if its OFF alert was queued, else `summary`, then `restoreAfterUpdate` |
| `FINISHED` or `TIMED_OUT` with outcome         | `409` / `410`                                                               | `204`, no change                                                                                                                                                                                            |
| `CANCELLED`                                    | `409`                                                                       | `409`                                                                                                                                                                                                       |

- [ ] **Step 1: Write failing tests** in `window.test.ts` (PGlite, `FakeClock` at `2026-11-21T16:42:00Z`, `RecordingNotificationQueue`), one per table row. Also: **start on cancelled attempt is 409**. A start retry 3 min later returns the same `window_ends_at` (`16:52:00Z`). Start and result leave `last_seen_at` unchanged. A `SUCCEEDED` result with a new `boot_id` sets `device.boot_id`, `seq null`, `fw_version '2.2.0'` and a `device_boot` row with `SOFTWARE`. A `FAILED` result with the same `boot_id` keeps `seq`. A repeated late result queues one notification in total. A late result after a `BOOT` already closed the outage only fills the outcome.
- [ ] **Step 2: Run** `npm test -w server -- window updates` → FAIL.
- [ ] **Step 3: Implement** the module and routes. Each handler is one transaction: lock the device (`for update`), then the open outage, then the attempt.
- [ ] **Step 4: Run** `npm test -w server` → PASS. Update the snapshot.
- [ ] **Step 5: Update API.md §2** start and result to the table above. Commit `Handle OTA start and result reports`.

### Task 6: Deadline worker, check-in rules and acceptance

**Files:**

- Modify: `server/src/ota/window.ts` (`expireUpdateWindows`), `server/src/worker.ts`, `server/src/monitoring/checkIn.ts`, `server/src/monitoring/plan.ts` (+ `plan.test.ts`), `server/src/notifications/render.ts` (+ `render.test.ts`), `shared/src/i18n/locales/{en,uk,ru}.ts`
- Create: `server/src/ota/acceptance.test.ts`, `server/src/ota/window.pg.test.ts`

**Interfaces:**

- Consumes: `expireAttempt`, `startUpdate`, `recordUpdateResult` (Task 5), `queueDueOffAlerts`
- Produces:
  - `expireUpdateWindows(deps: MonitorDeps): Promise<number>`. It selects `INSTALLING` attempts with `window_ends_at <= now` (`firmware_update_attempt_window_idx`, batch 100). Per attempt, one transaction locks the device with `skip locked`, re-checks, and calls `expireAttempt`. The worker tick runs it **before** `queueDueOffAlerts`, so the alert goes out in the same tick.
  - `planCheckIn(device, open, checkIn, now, update: 'OPEN' | 'NONE')`. `recordCheckIn` runs `expireAttempt` first when the window has passed, so the planner sees `OFFLINE` (decision 17).
  - i18n: `telegram.updateTimeout.title` = `'🟠 <b>{{name}}</b> — firmware update didn’t finish'`, `telegram.updateTimeout.body` = `'No result by {{time}}. The device counts as offline until it checks in.'` (en, translate for uk and ru)

- [ ] **Step 1: Write failing tests.**
  - `plan.test.ts`: **boot while updating keeps state**: `UPDATING` + `'OPEN'` with a new boot → `state UPDATING`, same `stateSince`, `event null`. `UPDATING` + `'NONE'` → `ONLINE`, `stateSince now`, `event null`. `OFFLINE` with an open outage that has `otaAttemptId` and the same boot → `CLOSE_OUTAGE` cause `UNKNOWN`.
  - `render.test.ts`: an offline payload with `ota_attempt_id` renders the `updateTimeout` title. Without it, the normal title.
  - `acceptance.test.ts` (supertest + worker functions, P §5 OTA list, each test drives the clock):
    1. success: ping → install → pending → start → `+90 s` `SUCCEEDED` with a new boot → `BOOT` seq 1 `SOFTWARE` → state `ONLINE`, no outage rows, no notifications, and `last_seen_at` changed only by the two check-ins.
    2. rollback: `ROLLED_BACK` with `running_version '2.1.0'` and a new boot → `FINISHED`, outcome `ROLLED_BACK`, `fw_version '2.1.0'`, no power blip.
    3. duplicate start and duplicate result → one state change, same deadline.
    4. deadline missed: `+601 s` → `expireUpdateWindows` + `queueDueOffAlerts` → `OFFLINE`, `state_since 16:52:00Z`, outage `started_at 16:52:00Z` with `ota_attempt_id`, one `offAlert`. A late `SUCCEEDED` at `+15 min` → outage closed with cause `UNKNOWN` and `duration_s 300`, one `recovery`, attempt `TIMED_OUT` with outcome `SUCCEEDED`.
    5. `BOOT` after expiry, before the worker runs → outage from the deadline closed in the same check-in, one `summary`.
    6. planned reboot inside the window → no `POWER_BLIP` row.
  - `window.pg.test.ts` (real Postgres, mirror `offline.pg.test.ts`): `expireUpdateWindows` skips a device locked by another transaction and expires it on the next run.
- [ ] **Step 2: Run** `npm test -w server -- plan render acceptance window` → FAIL.
- [ ] **Step 3: Implement.** Add the worker step `await step('OTA deadlines', () => expireUpdateWindows(monitorDeps))` before the OFF-alert step.
- [ ] **Step 4: Run** `npm test` from the root → PASS (shared parity included).
- [ ] **Step 5: Update docs:** PROJECT_V2 §4 "Update signals" item 5 (alert at the deadline, Telegram text), API.md §2 ping processing step 2, A §8 webhooks (`ota_attempt_id` marks an update timeout), DATABASE.md §9 OTA path (worker runs before OFF alerts). Commit `Expire OTA windows and alert on timeouts`.

### Task 7: Firmware protocol parsing and settings sync

**Files:**

- Create: `firmware/lib/core/device_api.h`, `firmware/lib/core/device_api.cpp`, `firmware/test/test_device_api/test_main.cpp`
- Modify: `firmware/lib/core/scheduler.{h,cpp}` (+ test), `firmware/src/api.{h,cpp}`, `firmware/src/store.{h,cpp}`, `firmware/src/main.cpp`, `docs/DEVICE_STATUS.md`

**Interfaces:**

- Produces (`device_api.h`):

```cpp
enum class UpdateOutcome : uint8_t { Succeeded = 1, Failed = 2, RolledBack = 3 };
struct PendingUpdate {
  std::string attemptId;
  std::string version;
  uint32_t size;
  std::array<uint8_t, 32> sha256;
  std::vector<uint8_t> signature;
};
std::optional<DeviceSettings> parseSettingsResponse(const char* json);
std::optional<PendingUpdate> parsePendingUpdate(const char* json);
bool startConfirmed(const char* json, const std::string& attemptId);
std::optional<uint32_t> parseHeaderUint(const char* header);
bool hexDecode(const char* hex, uint8_t* out, size_t len);
std::string buildAppliedJson(uint32_t version);
std::string buildStartJson(const std::string& version, const std::string& bootId);
std::string buildResultJson(UpdateOutcome outcome, const std::string& runningVersion,
                            const std::string& bootId);
const char* outcomeName(UpdateOutcome outcome);
```

- `CheckInScheduler::setInterval(uint32_t pingIntervalS)`: the next interval uses the new value.
- `api::Response` gains `std::optional<uint32_t> settingsVersion` and `bool firmwarePending` (headers `X-Settings-Version`, `X-Firmware-Update`). Add `api::getSettings(token)`, `api::postSettingsApplied(version, token)`, `api::getPendingUpdate(token)`, `api::postUpdateStart(id, json, token)` and `api::postUpdateResult(id, json, token)`, each returning `{ status, retryAfterS, body }` (`RawResponse` made public as `api::RawResponse`).
- `store::saveSettings(const DeviceSettings&)` writes `set_ver` and `ping_s`.

- [ ] **Step 1: Write failing native tests.** `parseSettingsResponse('{"version":3,"ping_interval_s":10}')` → `{3, 10}`. A `ping_interval_s` of 2 is clamped to 20 (`clampSettings`). A missing field → `nullopt`. `parsePendingUpdate` with valid JSON decodes `sha256` to 32 bytes and a 70-byte DER signature. Odd-length hex, non-hex, a `size` of 0 or above `0x1E0000`, or a missing `attempt_id` → `nullopt`. `startConfirmed('{"attempt_id":"a1","window_ends_at":"…"}', "a1")` is true, and false for `"a2"`. `parseHeaderUint("12")` = 12, `("")` and `("x")` → `nullopt`. `buildResultJson(RolledBack, "2.1.0", "b1")` = `{"outcome":"ROLLED_BACK","running_version":"2.1.0","boot_id":"b1"}`. Scheduler: after `setInterval(10)`, an accepted ping makes the next ping due at `+10 s`.
- [ ] **Step 2: Run** `pio test -e native` in `firmware/` → FAIL.
- [ ] **Step 3: Implement** the core module and the scheduler setter. In `api.cpp`, collect both headers and add `get()` next to `post()`.
- [ ] **Step 4: Settings sync in `main.cpp`.** After an accepted check-in whose `settingsVersion` differs from `config.settings.version`: `getSettings` → on `200` parse → `scheduler->setInterval` → `store::saveSettings` → `postSettingsApplied`. On failure, retry on the next accepted check-in. Log `settings v3 applied (ping 10 s)` / `settings fetch -> <status>`.
- [ ] **Step 5: Run** `pio test -e native && pio run -e staging` → PASS and build OK.
- [ ] **Step 6: Update DEVICE_STATUS.md** serial lines. Commit `Sync settings on the device`.

### Task 8: Firmware OTA state machine and update schedule

**Files:**

- Create: `firmware/lib/core/ota_record.{h,cpp}`, `firmware/lib/core/update_check.{h,cpp}`, `firmware/test/test_ota_record/test_main.cpp`, `firmware/test/test_update_check/test_main.cpp`

**Interfaces:**

- Produces:

```cpp
enum class OtaStage : uint8_t { None = 0, Starting = 1, Installing = 2, Rebooting = 3, Result = 4 };
struct OtaRecord {
  OtaStage stage;
  std::string attemptId;
  std::string targetVersion;
  UpdateOutcome outcome;
};
enum class OtaBootAction { None, SelfCheck, Report };
struct OtaResume { OtaBootAction action; OtaRecord record; };
OtaResume resumeAfterBoot(const OtaRecord& saved, const std::string& runningVersion,
                          bool pendingVerify);
enum class ReportAck { Done, Retry };
ReportAck reportAckFor(int httpStatus);
ReportAck startAckFor(int httpStatus);

class UpdateCheckSchedule {
 public:
  explicit UpdateCheckSchedule(Random& random);
  void onContact(uint64_t nowMs);
  void onTrigger(uint64_t nowMs);
  void onResult(bool ok, uint64_t nowMs);
  bool due(uint64_t nowMs) const;
};
```

Rules for `resumeAfterBoot`: `None` → `None`. `Starting`/`Installing` → `Report` with `Failed`. `Rebooting`: if `running == target` and `pendingVerify` → `SelfCheck` with `Succeeded`. If `running == target` and not pending → `Report` `Succeeded`. If `running != target` → `Report` `RolledBack`. `Result` → `Report` with the saved outcome.
`reportAckFor` and `startAckFor`: `2xx` and `4xx` except `429` → `Done` (the record is cleared, so a deleted or cancelled attempt never loops). Network errors, `429` and `5xx` → `Retry`.
`UpdateCheckSchedule`: `onContact` and `onTrigger` make it due at once. `onResult(true)` sets the next check 55–65 min later (jitter from `Random`). `onResult(false)` backs off 1, 2, 4 … 60 min (`Backoff` with base 60 000, cap 3 600 000).

- [ ] **Step 1: Write failing native tests:** every `resumeAfterBoot` rule (`test_resume_mid_download_reports_failed`, `test_rebooted_into_target_pending_self_checks`, `test_rebooted_into_old_reports_rolled_back`, `test_result_is_resent`). `test_start_conflict_clears_record`: `startAckFor(409)` and `(410)` → `Done`. `reportAckFor(503)` and `(-1)` → `Retry`. The schedule: due at contact. Not due 54 min after success with min jitter and due at 65 min with max jitter. Failure backoff 1 → 2 → 4 min. A trigger makes it due immediately.
- [ ] **Step 2: Run** `pio test -e native` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pio test -e native` → PASS.
- [ ] **Step 5: Commit** `Add OTA record and update check schedule`.

### Task 9: Firmware OTA install, self-check and rollback

**Files:**

- Create: `firmware/src/ota.h`, `firmware/src/ota.cpp`
- Modify: `firmware/src/main.cpp`, `firmware/src/store.{h,cpp}`, `firmware/lib/core/led_pattern.{h,cpp}` (+ `test_led`), `firmware/README.md`, `docs/DEVICE_STATUS.md`

**Interfaces:**

- Consumes: Task 7 parsing and `api::*`, Task 8 `resumeAfterBoot`, `UpdateCheckSchedule`, `reportAckFor`, `startAckFor`
- Produces:
  - `store::loadOta() -> OtaRecord`, `store::saveOta(const OtaRecord&)`, `store::clearOta()` (NVS keys `ota_stage`, `ota_id`, `ota_ver`, `ota_out`)
  - `enum class InstallResult { Ok, DownloadFailed, VerifyFailed, FlashFailed }`. `InstallResult ota::install(const PendingUpdate& update, const std::string& token)` streams `GET <url>` in 4 KB chunks to `esp_ota_begin(esp_ota_get_next_update_partition(nullptr), OTA_WITH_SEQUENTIAL_WRITES, …)`. It feeds the watchdog per chunk and resumes up to 3 times with `Range: bytes=<written>-`. It hashes with incremental `mbedtls_sha256` and compares with `update.sha256`. It checks `mbedtls_pk_verify(MBEDTLS_MD_SHA256, hash, signature)` against the embedded `otaKeyPem`, then calls `esp_ota_end` and `esp_ota_set_boot_partition`. It calls `esp_ota_abort` on any failure.
  - `LedPattern::Updating` (2 Hz, 250 ms on / 250 ms off), with `DeviceLedState.updating`

Device flow in `main.cpp`:

1. `bool verifyRollbackLater() { return true; }` keeps the Arduino core from marking the image valid at start. First check that the pinned core calls it: `grep -rn verifyRollbackLater ~/.platformio/packages/framework-arduinoespressif32*/cores`. If it does not, stop and report.
2. In `setup()`: `pendingVerify = esp_ota_get_state_partition(running) == ESP_OTA_IMG_PENDING_VERIFY`. Call `resumeAfterBoot(store::loadOta(), FW_VERSION, pendingVerify)`. With `pendingVerify` and no record, mark valid at once.
3. In `loop()`, before check-ins and once the link is ready: a `Report` or `SelfCheck` record sends `postUpdateResult` (backoff 2 s → 60 s). On `Done`: in `SelfCheck`, call `esp_ota_mark_app_valid_cancel_rollback()` first, then `store::clearOta()`. A `SelfCheck` with no `2xx` 180 s after boot calls `esp_ota_mark_app_invalid_rollback_and_reboot()`. Check-ins wait while a report is outstanding.
4. Update check: after the `BOOT` is acknowledged, call `onContact` on each `LinkReady` and `onTrigger` on `firmwarePending`. When it is due, call `getPendingUpdate`. On `200`, save `Starting` and `postUpdateStart`. If `200` and `startConfirmed`, save `Installing`, set `wifiLog.setPlanned(true)` and show the `Updating` LED, then `ota::install`. On `Ok`, save `Rebooting` and `esp_restart()`. On failure, save `Result`/`Failed`, report it and resume pings. If `start` returns `Done` without confirmation, clear the record.
5. Log lines: `update check -> 204`, `update 2.2.0 offered (attempt a1b2…)`, `update start -> 200, window until …`, `update download 512/1183744 KB` every 25 %, `update verify ok` / `update verify failed (sha256|signature)`, `update rebooting into 2.2.0`, `update self-check ok, image confirmed`, `update self-check timed out, rolling back`, `update result ROLLED_BACK -> 204`.

- [ ] **Step 1: Write the failing LED test:** `ledPatternFor({false, true, false, true})` → `Updating`. `ledOn(Updating, 0)` is true, `(…, 300)` is false.
- [ ] **Step 2: Run** `pio test -e native` → FAIL. Implement the LED pattern. Run → PASS.
- [ ] **Step 3: Implement** `store` OTA keys, `ota.cpp` and the `main.cpp` flow above.
- [ ] **Step 4: Run** `pio test -e native && pio run -e staging && pio run -e production` → PASS. Both images are under `0x1E0000` bytes (check `.pio/build/*/firmware.bin` size).
- [ ] **Step 5: Update DEVICE_STATUS.md** (the `Updating` LED, OTA log lines) and the README (OTA flow, 2.2.0 needs one USB flash on older boards). Commit `Install signed firmware over the air`.

### Task 10: Client firmware card and settings

**Files:**

- Create: `client/src/pages/devices/FirmwareUpdate.tsx`, `client/src/pages/devices/FirmwareUpdate.test.tsx`
- Modify: `client/src/api/endpoints.ts`, `client/src/api/queries.ts`, `client/src/pages/devices/DevicePage.tsx`, `client/src/pages/devices/DeviceSettingsForm.tsx` (+ test), `client/src/components/DeviceTelemetry.tsx`, `shared/src/i18n/locales/{en,uk,ru}.ts`

**Interfaces:**

- Consumes: `Device.firmware` (Task 1/3), the install and cancel routes (Task 3)
- Produces: `installFirmware(id: string, version?: string): Promise<FirmwareUpdate>`, `cancelFirmwareUpdate(id: string): Promise<void>`, `useInstallFirmware(id)`, `useCancelFirmwareUpdate(id)` (both invalidate the device query). `<FirmwareUpdate device={device} />` renders on `DevicePage` below `NetworkPause` for owners.

Card states (`data-motion="enter"`, hidden when none apply):

| Condition                                                   | Text (en)                                                                                                    | Action                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| `update.status === 'QUEUED'`                                | `Update to {{version}} queued. It starts when the device checks in.`                                         | Cancel                        |
| `INSTALLING`                                                | `Installing {{version}}. Done by {{time}}.`                                                                  | none                          |
| `FINISHED` + `SUCCEEDED`, finished < 24 h ago               | `Updated to {{version}}.`                                                                                    | none                          |
| `FINISHED` + `FAILED`/`ROLLED_BACK`, or `TIMED_OUT`, < 24 h | `Update to {{version}} failed: {{outcome}}.` (reuse `app.admin.updateOutcome.*`, `Timed out` for no outcome) | Retry (installs that version) |
| otherwise `firmware.available !== null`                     | `Firmware {{version}} is available. You have {{current}}.`                                                   | Install                       |

- Settings form: a `Switch` for `auto_update` labelled `Install updates automatically`, with the hint `Stable releases install on the device’s next update check.` Changing it sends `{ settings: { auto_update } }`.
- Telemetry "Settings" detail: when pending, show `Pending (v{{desired}}, device has v{{applied}})`.

- [ ] **Step 1: Write failing tests** (`FirmwareUpdate.test.tsx`, MSW or the existing fetch mock pattern): available → Install posts to `/devices/:id/firmware-update` with an empty body. `QUEUED` → Cancel sends `DELETE`. `INSTALLING` shows the formatted time. `TIMED_OUT` → Retry posts `{ version: '2.2.0' }`. Not rendered for a viewer, and not rendered with nothing to show. `DeviceSettingsForm.test.tsx`: the switch sends `auto_update: true`.
- [ ] **Step 2: Run** `npm test -w client -- FirmwareUpdate DeviceSettingsForm` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -w client` (motion and consistency tests included) and `npm test -w shared` → PASS.
- [ ] **Step 5: Commit** `Show firmware updates and auto update`.

### Task 11: Close out

**Files:** `docs/ROADMAP.md`, `docs/PROJECT_V2.md` §9 (owner actions: firmware card, auto update), `docs/API.md` §9 (remove resolved gaps)

- [ ] **Step 1:** Run `npm run lint && npm run fmt:check && npm run typecheck && npm run build && npm test` from the root, and `pio test -e native` in `firmware/`. All pass.
- [ ] **Step 2:** Tick the M11 server, firmware and client deliverables in ROADMAP. Leave M11 🟡 until the manual checks pass. Strike `GET /firmware/releases` from the deliverable text (decision 4).
- [ ] **Step 3: Commit** `Document M11 and tick its deliverables`.

## Verify by hand after all tasks

On staging with a real ESP32-C3. Tag `fw-v2.2.0`, USB-flash it from the
**Flash firmware** page, then tag `fw-v2.2.1` so an update exists.

- Change the ping interval in the app → serial shows
  `settings v… applied (ping … s)`, and the app shows the settings as applied.
- **Successful OTA:** Install 2.2.1 → the app shows Queued, then
  `UPDATING`, then `Updated to 2.2.1`. Serial shows download, verify,
  reboot and `self-check ok`. History shows no outage or power blip, and no
  Telegram message arrives.
- **Forced rollback:** install the next release, then turn the router off
  as the board reboots into it, and keep it off for 4 min → serial shows
  `self-check timed out, rolling back`. The old version boots and reports
  `ROLLED_BACK`, and the app shows the failure with Retry.
- **Power cut during download:** unplug the board mid-download → after
  power returns it reports `FAILED`. If the 10 min window passed first, a
  `🟠 … firmware update didn’t finish` Telegram message arrives at the
  deadline.
- **Wi-Fi drop during download:** turn the router off mid-download for
  about 20 s → the download resumes through `Range` (serial shows a
  resume) and the update succeeds.
- **Power cut and quick restore:** unplug the board mid-download and
  restore power within 10 min → the board reports `FAILED`, the history
  shows a suspected power interruption (power blip), and a power-blip
  message arrives.
- **Heap during OTA:** `heap free … min …` stays above ~40 KB through the
  download.
- **Automatic updates:** turn the switch on and publish a newer release →
  the board installs it within about an hour without an Install click.
- Cancel a queued install before the board checks in → nothing installs.
