# M10 — Admin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** platform administrators open read-only `/admin` pages in the client app and see API and worker health, the 5xx error rate, device counts, a searchable device list with details, and the notification queue with recent failures.

**Architecture:** the admin UI lives inside the existing client app, not in a separate app (decided with the user). It's a lazy-loaded route chunk shown only to accounts with `is_admin`. That removes `ADMIN_URL`, the admin CORS origin and the Google `app=ADMIN` target. A new `server/src/admin/` module holds the read queries. `server/src/http/admin/` holds one router mounted at `/api/admin` behind `requireUser` and `requireAdmin`, and it stays out of the OpenAPI document. The error handler counts 5xx responses in a new per-minute table, `api_error_minute` (Q11).

**Tech Stack:** unchanged (server: Node 26, Express 5, Drizzle + Drizzle Kit, Zod, Vitest + PGlite + supertest; client: React 19, React Router 8 `lazy` routes, TanStack Query 5, `components/ui`, Vitest + Testing Library + MSW). No new dependencies.

**Spec:** [ROADMAP.md § M10](../ROADMAP.md#m10--admin-pages) · [PROJECT_V2.md](../PROJECT_V2.md) §2, §9 Admin pages, §12, §13 · [API.md](../API.md) §3, §5 · [DATABASE.md](../DATABASE.md) §7 `delivery`, §8, §10 Cleanup.

## Global Constraints

- Everything from the [M0](M00-foundation.md#global-constraints)–[M9](M09-statistics.md#global-constraints) constraints still applies (ESM, strict TS, `newId()`, `clock.now()` only, error shape, no comments, no real names, shared Zod schemas, theme and motion tokens, `components/ui` only, MSW `onUnhandledRequest: 'error'`).
- Admin endpoints are **read-only** (`GET` only) and **never** appear in the OpenAPI document or Swagger UI (A §5).
- No anonymous request reaches admin data: `401 unauthorized` without a valid token, and `403 forbidden` for a signed-in account without `is_admin`. The flag is read from the database on every request, so a revoke takes effect at once.
- Admin responses never include password hashes, token hashes, pairing codes, webhook URLs or secrets, or Telegram chat IDs. Owner email and phone are allowed (staff only, P §9).
- One migration in this milestone: `0011_admin` (Task 2). Make it with `npm run db:generate -w server -- --name admin` and review the SQL against D §11.
- Seed list tests with one bulk `insert`, never a helper call per row (CLAUDE.md, Tests in CI). No real timers: use `FakeClock`.
- User-facing text uses `app.admin.*` keys in `uk`, `en` and `ru` (parity test).
- Client motion: tab panels use `data-motion="panel"`, appearing sections use `data-motion="enter"`, and list rows use `style={{ '--i': index }}`. There's no ambient or decorative animation in admin.
- Admin code stays out of the main client chunk. Only `router.tsx` and `AccountMenu.tsx` change outside `client/src/pages/admin/`, plus a `components/ui` addition if a control is missing.

## Design decisions

Each task records its decisions in the spec it touches (P, A, D). Task 1 marks Q11 ✅ in the ROADMAP.

1. **Admin is part of the client app (decided with the user).** The pages are `/admin` (tabs Health · Devices · Notifications, `?tab=`) and `/admin/devices/:id`. Admins sign in the same way as everyone else. `AccountMenu` shows an **Admin** item when `me.is_admin`. A non-admin who opens an admin URL sees the normal Not found page, and no `/api/admin` request is sent.
2. **Removed:** `ADMIN_URL` (config, `.env.example`, `staging.env.example`, P §12), the admin origin in CORS and in the `refresh`/`logout` origin check, `appTargets` and `AppTarget` in `shared`, and the `app` query parameter and OAuth-state field in Google sign-in. Google always returns to `CLIENT_URL`. An old link with `?app=CLIENT` still works because the query schema ignores unknown keys.
3. **Q11 error rate: a 5xx counter table (decided with the user).**

   ```sql
   create table api_error_minute (
     minute      timestamptz not null,
     instance_id text not null,
     count       integer not null,
     primary key (minute, instance_id)
   );
   ```

   The error handler records a row only when it answers `500`, as a fire-and-forget upsert of `count = count + 1` for the current UTC minute. A failed upsert is logged and never changes the response. The worker deletes rows older than **7 days** in the daily cleanup. `instance_id` is `${hostname()}:${process.pid}`, the same format the worker already uses.

4. **Index for failures:** `create index delivery_failed_idx on delivery (last_attempt_at desc) where status = 'FAILED'`, in the same migration.
5. **Worker health.** The expected workers are `main` and `delivery`. A row whose `beat_at` is at most **30 s** old is `OK`, an older one is `STALE`, and a missing row is `MISSING`. Overall `status` is `OK` when every worker is `OK`, otherwise `DEGRADED`.
6. **Response shapes** (Zod schemas in `shared/src/api/admin.ts`, all dates ISO):

   ```jsonc
   // GET /api/admin/health
   {
     "status": "OK",
     "instance": { "id": "ip-10-0-0-5:4123", "started_at": "…", "uptime_s": 86400 },
     "database": { "latency_ms": 3 },
     "workers": [{ "worker": "main", "instance_id": "…", "beat_at": "…", "age_s": 2, "status": "OK" }],
     "errors": { "last_hour": 0, "last_24h": 4, "last_error_at": "…" }   // last_error_at: minute or null
   }
   // GET /api/admin/devices/summary
   {
     "total": 120,
     "by_state": { "PENDING": 3, "ONLINE": 100, "OFFLINE": 15, "UPDATING": 2 },   // all four keys
     "by_firmware": [{ "version": "1.2.0", "count": 80 }, { "version": null, "count": 3 }]  // count desc, version asc, null last
   }
   // GET /api/admin/devices?q&state&firmware&cursor&limit → { items: AdminDevice[], next_cursor }
   // AdminDevice:
   {
     "id": "…", "name": "Home", "state": "ONLINE", "state_since": "…",
     "last_seen_at": "…", "fw_version": "1.2.0", "created_at": "…",
     "owner": { "id": "…", "name": "John", "email": "john@example.com", "phone": null },
     "last_update": { "status": "FINISHED", "outcome": "SUCCEEDED", "to_version": "1.2.0", "finished_at": "…" }  // or null
   }
   // GET /api/admin/devices/:id → AdminDevice plus:
   {
     "viewers": 2,
     "settings": { "ping_interval_s": 20, "offline_timeout_s": 40, "settings_version": 3,
                   "applied_settings_version": 3, "auto_update": false },
     "telemetry": { "rssi": -61, "uptime_s": 5400, "boot_id": "…" },
     "recent_outages": [OutageItem],          // 10 newest by started_at, reuses outageItemSchema
     "recent_updates": [{ "id": "…", "status": "…", "outcome": null, "to_version": "1.2.0",
                          "running_version": null, "created_at": "…", "started_at": null, "finished_at": null }]  // 5 newest
   }
   // GET /api/admin/notifications
   {
     "queue": [{ "type": "TELEGRAM_PLATFORM", "queued": 3, "retrying": 1, "due": 2, "oldest_due_at": "…" },
               { "type": "WEBHOOK", "queued": 0, "retrying": 0, "due": 0, "oldest_due_at": null }],  // both types, always
     "failures_24h": 4,
     "recent_failures": [{ "id": "…", "channel_type": "WEBHOOK", "event": "device.offline", "attempts": 8,
                           "last_error": "HTTP 500", "last_attempt_at": "…", "created_at": "…",
                           "device": { "id": "…", "name": "Home" } }]   // 50 newest by last_attempt_at
   }
   ```

   `due` counts `QUEUED`/`RETRYING` rows with `next_attempt_at <= now`, and `oldest_due_at` is the smallest such `next_attempt_at`. It shows how far the queue lags.

7. **Device search.** `q` is trimmed, 1–100 characters, and optional.
   - A UUID `q` matches `device.id` exactly.
   - Otherwise it matches `device.name ILIKE %q%`, `owner.email ILIKE q%` or `owner.phone LIKE q%`. `%`, `_` and `\` in `q` are escaped, so they match literally.
   - `state` is one of `deviceStates`. `firmware` matches `fw_version` exactly.
   - Rows are ordered `created_at desc, id desc`, with cursor `[created_at, id]` and `limitSchema` (default 50, max 100).
   - Admin queries use plain scans (low volume, staff only). D §9 lists them as "no dedicated index".
8. **Granting admin:** `npm run admin:grant -w server -- <email|phone>` and `npm run admin:revoke -w server -- <email|phone>`, run against an environment's `DATABASE_URL` like `firmware:release`. An identifier with `@` is matched by lowercased email. Anything else goes through the shared `phoneSchema` (E.164). The script exits `1` for an unknown account or bad usage.
9. **Client polling:** health and notifications refresh every `pollMs.device` (15 s), and the device summary every `pollMs.devices` (30 s). The device list and device detail don't poll and refresh on focus as usual.

## Review Focus

1. **Admin revoked mid-session.** The next admin request returns `403`, not data from a cached flag. Pinned in Task 3.
2. **Wildcards in search.** `q = "%"` or `"_"` matches only names that contain that character, not every device. Pinned in Task 4.
3. **The counter fails while answering a 500.** The client still gets the `500` body, and no unhandled rejection escapes. Pinned in Task 2.
4. **A non-admin types `/admin` into the address bar.** They see Not found, and MSW sees no `/api/admin` call. Pinned in Task 6.
5. **A fresh `PENDING` device** has no firmware, check-in or attempts. Its nulls appear as `—` in the list and detail, and the summary groups it under `version: null`. Pinned in Task 4 and Task 7.

---

### Task 1: Move admin into the client in spec and config

**Files:**

- Modify: `shared/src/enums.ts` (drop `appTargets`, `AppTarget`), `server/src/config.ts` (drop `ADMIN_URL`, `AppUrls = { client: string; api: string }`), `server/src/config.test.ts`, `server/src/http/cors.ts`, `server/src/http/cors.test.ts`, `server/src/auth/google.ts`, `server/src/auth/google.test.ts`, `server/src/http/auth/google.ts`, `server/src/http/auth/google.test.ts`, `server/test/app.ts` (`testConfig.urls`), `client/src/lib/google.ts` (drop `app=CLIENT`), `client/src/lib/google.test.ts`, `server/src/http/__snapshots__/openapi.json`
- Modify: `server/.env.example`, `deploy/staging.env.example` (remove `ADMIN_URL`)
- Docs: `docs/PROJECT_V2.md` §2 (separate apps → one client with admin pages), §9 Admin app (rewrite per decision 1), §12 (drop the admin Vercel project, `admin.<domain>`, `staging-admin.<domain>`, `ADMIN_URL` in the config list), §13 (drop `admin/`), §14 M10 line; `docs/API.md` §3 (CORS and redirects mention only `CLIENT_URL`, Google start has no `app`); `CLAUDE.md` (replace the `admin/` bullet with "admin pages live in `client/src/pages/admin/`, lazy-loaded, shown to platform administrators"); `docs/ROADMAP.md` (M10 deliverables below, Q11 ✅, board plan link `[M10](plans/M10-admin.md)` and status 🟡)

**Interfaces:**

- Produces: `Config['urls']` is `{ client, api }`. `OAuthState = { state; codeVerifier; intent; userId? }`. The Google start query is `{ intent }`.

New M10 deliverables in ROADMAP:

```
- [ ] Admin endpoints (A §5) behind `requireAdmin`, not in OpenAPI; 5xx counter (Q11)
- [ ] Script to grant and revoke `is_admin`
- [ ] Admin pages at `/admin` in the client (read-only, lazy chunk)

**Done when:** every admin route rejects anonymous and non-admin callers
(test), and admin code is not in the main client chunk. 👤 Browse
`/admin` on staging as an admin and as a normal user.
```

- [ ] **Step 1: Update the failing tests.**
  - `config.test.ts`: a config without `ADMIN_URL` loads.
  - `cors.test.ts`: `Origin: https://admin.test` gets no `Access-Control-Allow-Origin`, and `refresh` from that origin is rejected the same way as an unknown origin.
  - `http/auth/google.test.ts`: `GET /api/auth/google?intent=LOGIN` redirects to Google, and the callback lands on `https://app.test/auth/google…`. `?app=ADMIN&intent=LOGIN` also lands on the client. Remove the old `runLogin('ADMIN')` case.
  - `client/src/lib/google.test.ts`: the URL is `…/api/auth/google?intent=LOGIN`.
- [ ] **Step 2: Run** `npm test -w server -- config cors google` and `npm test -w client -- google`. Expected: FAIL.
- [ ] **Step 3: Remove the admin target and `ADMIN_URL`** in the files listed. Then run `npm run test -w server -- -u openapi.snapshot` and check that the only diff is the removed `app` parameter.
- [ ] **Step 4: Run** `npm run typecheck && npm test -w server && npm test -w client`. Expected: PASS.
- [ ] **Step 5: Update the docs listed above.** Note in the summary that the staging `.env` can drop `ADMIN_URL` (an extra key is ignored).
- [ ] **Step 6: Commit** `Move admin pages into the client app`.

### Task 2: 5xx counter and admin migration

**Files:**

- Create: `server/src/admin/apiErrors.ts`, `server/src/admin/apiErrors.test.ts`, `server/src/lib/instance.ts`, `server/drizzle/0011_admin.sql` (generated)
- Modify: `server/src/db/schema/platform.ts` (`apiErrorMinute`), `server/src/db/schema/notifications.ts` (`delivery_failed_idx`), `server/src/http/errors.ts`, `server/src/http/errors.test.ts` (new), `server/src/http/app.ts` (`AppDeps`), `server/src/api.ts`, `server/src/worker.ts` (use `instanceId()`), `server/src/worker/cleanup.ts`, `server/src/worker/cleanup.test.ts`, `server/test/app.ts`, `server/test/fakes.ts`
- Docs: `docs/DATABASE.md` §7 `delivery` (new index), §8 (`api_error_minute`, and remove "API error metrics (logs)" from "Not stored"), §9 (failed deliveries row), §10 Cleanup (7 days)

**Interfaces:**

- Produces:

  ```ts
  // server/src/lib/instance.ts
  export function instanceId(): string; // `${hostname()}:${process.pid}`
  export type Instance = { id: string; startedAt: Date };

  // server/src/admin/apiErrors.ts
  export interface ApiErrorRecorder {
    record(): Promise<void>;
  } // never rejects
  export function createApiErrorRecorder(
    db: Db,
    clock: Clock,
    instanceId: string,
    logger: Logger,
  ): ApiErrorRecorder;
  export const API_ERROR_RETENTION_DAYS = 7;

  // AppDeps gains
  instance: Instance;
  apiErrors: ApiErrorRecorder;

  // errorHandler(logger: Logger, apiErrors: ApiErrorRecorder)
  // CleanupResult gains `apiErrors: number`

  // server/test/fakes.ts
  export class RecordingApiErrors implements ApiErrorRecorder {
    calls: number;
  }
  ```

- `testApp` defaults: `instance: { id: 'test:1', startedAt: clock.now() }` and `apiErrors: new RecordingApiErrors()`.

- [ ] **Step 1: Write failing tests.**
  - `apiErrors.test.ts` (PGlite): two `record()` calls at 10:15:20 and 10:15:59 give one row `minute = 10:15:00Z, count = 2`. A call at 10:16:00 adds a second row. With a `db` whose `insert` throws, `record()` resolves and `logger.error` was called once.
  - `errors.test.ts`: a route that throws `new Error()` → `500` and `apiErrors.calls === 1`. `HttpError(404)` and a `ZodError` → `calls === 0`. A recorder whose `record` returns a never-settling promise still produces the `500` body.
  - `cleanup.test.ts`: rows at `now − 8 d` are deleted, rows at `now − 6 d` stay, and `apiErrors` is counted.
- [ ] **Step 2: Run** `npm test -w server -- apiErrors errors cleanup`. Expected: FAIL.
- [ ] **Step 3: Add the table and index to the Drizzle schema** (`enableRLS()` like the other platform tables). Generate `0011_admin`, review the SQL and run `npm test -w server -- schema privileges`.
- [ ] **Step 4: Implement the recorder, the `errorHandler` hook** (`void apiErrors.record()` only on the `500` branch), `instanceId()`, the `AppDeps` wiring in `api.ts` and `testApp`, and the cleanup step.
- [ ] **Step 5: Run** `npm test -w server`. Expected: PASS.
- [ ] **Step 6: Update DATABASE.md.** Commit `Count API 5xx errors per minute`.

### Task 3: `requireAdmin` and `GET /api/admin/health`

**Files:**

- Create: `shared/src/api/admin.ts` (all admin schemas from decision 6, exported from `shared/src/api/index.ts`), `server/src/worker/names.ts`, `server/src/admin/health.ts`, `server/src/http/admin/admin.ts`, `server/src/http/admin/access.test.ts`, `server/src/http/admin/health.test.ts`
- Modify: `server/src/http/auth/middleware.ts` (`requireAdmin`), `server/src/http/health.ts` (export `ping` as `pingDatabase` returning latency), `server/src/worker.ts` (import names), `server/src/http/app.ts` (mount `adminRouter`), `server/src/http/openapi.test.ts`
- Docs: `docs/API.md` §5 (drop "(proposed)", document auth, 401/403, the health shape and the "not in OpenAPI" rule)

**Interfaces:**

- Consumes: `AppDeps.instance`, `api_error_minute` (Task 2).
- Produces:

  ```ts
  // shared/src/api/admin.ts
  export const adminHealthSchema, adminDevicesSummarySchema, adminDeviceSchema,
    adminDevicesQuerySchema, adminDevicesPageSchema, adminDeviceDetailSchema,
    adminNotificationsSchema; // + inferred types AdminHealth, AdminDevice, …
  export const workerStatuses = ['OK', 'STALE', 'MISSING'] as const;

  // server/src/worker/names.ts
  export const MONITOR_WORKER = 'main', DELIVERY_WORKER = 'delivery';
  export const WORKER_NAMES = [MONITOR_WORKER, DELIVERY_WORKER] as const;

  // server/src/http/auth/middleware.ts — use after requireUser
  export const requireAdmin: RequestHandler; // 403 'forbidden' 'Admin only' unless getAuth(res).user.isAdmin

  // server/src/admin/health.ts
  export const WORKER_STALE_S = 30;
  export function loadHealth(db: Db, now: Date, instance: Instance, latencyMs: number): Promise<AdminHealth>;

  // server/src/http/admin/admin.ts
  export function adminRouter(deps: AppDeps): Router; // Router mounted at '/api/admin', use(requireUser(deps), requireAdmin)
  ```

- [ ] **Step 1: Write failing tests.**
  - `access.test.ts` is table-driven over every admin path, `['/api/admin/health', '/api/admin/devices/summary', '/api/admin/devices', '/api/admin/devices/<device id>', '/api/admin/notifications']`:
    - no token → `401`;
    - a user with `isAdmin: false` who owns the device → `403` `forbidden`;
    - an admin → `200`;
    - an admin whose flag is set to `false` after `signIn` → `403` on the next request.

    Later tasks make the remaining paths pass. Mark their rows `it.todo` until then and flip them in Tasks 4 and 5.

  - `health.test.ts`, with the clock at `2026-11-28T12:00:00Z`:
    - `main` beat 5 s ago → `OK`, `age_s: 5`;
    - `delivery` beat 31 s ago → `STALE`, `status: 'DEGRADED'`;
    - with no `delivery` row it is `MISSING`;
    - error rows at 11:30 (count 2), 00:30 (count 1) and the day before at 11:00 (count 9) → `last_hour: 2`, `last_24h: 3`, `last_error_at: '2026-11-28T11:30:00.000Z'`;
    - `instance.uptime_s` comes from `startedAt`.
  - `openapi.test.ts`: no key in `apiDocument().paths` starts with `/api/admin`.
- [ ] **Step 2: Run** `npm test -w server -- admin openapi`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, `requireAdmin`, `loadHealth`, the router and its mount, and `pingDatabase` (latency measured with `performance.now()`; tests assert only `>= 0`).
- [ ] **Step 4: Run** `npm test -w server`. Expected: PASS.
- [ ] **Step 5: Update API.md §5.** Commit `Add admin health endpoint`.

### Task 4: Admin device endpoints

**Files:**

- Create: `server/src/admin/devices.ts`, `server/src/admin/devices.test.ts`
- Modify: `server/src/http/admin/admin.ts`, `server/src/http/admin/access.test.ts` (flip the todos)
- Docs: `docs/API.md` §5 (summary, list query and search rules, detail shape), `docs/DATABASE.md` §9 (admin queries: no dedicated index)

**Interfaces:**

- Consumes: `adminDevicesQuerySchema` etc. (Task 3), `encodeCursor`, `parseCursor`, `cursorDateSchema` from `server/src/http/pagination.ts`.
- Produces:

  ```ts
  export function loadDevicesSummary(db: Db): Promise<AdminDevicesSummary>;
  export function searchDevices(db: Db, query: AdminDevicesQuery): Promise<AdminDevicesPage>;
  export function loadDeviceDetail(db: Db, id: string): Promise<AdminDeviceDetail | null>; // route → 404 not_found
  export function escapeLike(value: string): string;
  ```

- [ ] **Step 1: Write failing tests** (PGlite, one bulk insert per table):
  - Summary: 3 `ONLINE` on `1.2.0`, 1 `OFFLINE` on `1.1.0` and 1 `PENDING` with no firmware give `total: 5`, `by_state: { PENDING: 1, ONLINE: 3, OFFLINE: 1, UPDATING: 0 }`, and `by_firmware: [{ version: '1.2.0', count: 3 }, { version: '1.1.0', count: 1 }, { version: null, count: 1 }]`.
  - Search:
    - `q: 'home'` finds "Home" and "My home", but not "Dacha";
    - `q: 'jo'` finds devices owned by `john@example.com`;
    - `q: '+38050'` finds the phone owner;
    - `q` equal to a device UUID returns only that device;
    - `q: '%'` returns only "100% box";
    - `state: 'OFFLINE'` and `firmware: '1.1.0'` filter, combined with `q`;
    - 120 devices with `limit: 50` page as 50, 50, 20 with no duplicates, and the last `next_cursor` is `null`;
    - a bad cursor → `400 validation_error`.
  - `last_update` is the newest attempt by `created_at` with `to_version` from the release, or `null` without attempts.
  - Detail:
    - `viewers` counts `device_viewer` rows;
    - `recent_outages` is the 10 newest of 12;
    - `recent_updates` is the 5 newest of 6;
    - a `PENDING` device has `last_seen_at: null`, `fw_version: null`, `telemetry` all null and empty arrays;
    - an unknown ID → `404`.
  - The response never contains `token_hash`, `pairing_code` or `password` keys. Assert the parsed JSON keys with `adminDeviceDetailSchema.strict()`.
- [ ] **Step 2: Run** `npm test -w server -- admin`. Expected: FAIL.
- [ ] **Step 3: Implement the three loaders and routes.** `last_update` is a lateral `limit 1` subquery ordered by `created_at desc`, which uses `firmware_update_attempt_device_idx`. Parse queries with the shared schemas.
- [ ] **Step 4: Run** `npm test -w server`. Expected: PASS.
- [ ] **Step 5: Update the docs.** Commit `Add admin device search and details`.

### Task 5: Admin notifications endpoint and grant script

**Files:**

- Create: `server/src/admin/notifications.ts`, `server/src/admin/notifications.test.ts`, `server/scripts/admin-grant.ts`, `server/scripts/admin-grant.test.ts`
- Modify: `server/src/http/admin/admin.ts`, `server/src/http/admin/access.test.ts`, `server/package.json` (`admin:grant`, `admin:revoke` scripts like `firmware:release`)
- Docs: `docs/API.md` §5 (notifications shape), `deploy/README.md` (a short "Grant admin" section with both commands, run with the staging `DATABASE_URL`)

**Interfaces:**

- Produces:

  ```ts
  export const RECENT_FAILURES_LIMIT = 50;
  export function loadNotifications(db: Db, now: Date): Promise<AdminNotifications>;

  // server/scripts/admin-grant.ts
  export type GrantResult = 'updated' | 'unchanged' | 'not_found';
  export function setAdmin(db: Db, identifier: string, isAdmin: boolean): Promise<GrantResult>;
  // CLI: argv[2] = 'grant' | 'revoke', argv[3] = identifier; exit 1 on not_found or bad usage
  ```

- [ ] **Step 1: Write failing tests.**
  - `notifications.test.ts` (seed with `seedDelivery`/`seedWebhookDelivery`, now = `2026-11-28T12:00:00Z`):
    - Telegram has 2 `QUEUED` due, 1 `QUEUED` not due and 1 `RETRYING` due, so `queue[TELEGRAM_PLATFORM]` is `{ queued: 3, retrying: 1, due: 3, oldest_due_at: <smallest due next_attempt_at> }`;
    - `WEBHOOK` has zeros and `oldest_due_at: null`;
    - 3 `FAILED` rows in the last 24 h and 1 older give `failures_24h: 3`;
    - `recent_failures` is ordered by `last_attempt_at desc` and carries the device name through the outage;
    - with 60 failures it returns 50;
    - no item has `webhook_url`, `telegram_chat_id` or `payload`.
  - `admin-grant.test.ts`:
    - `setAdmin(db, 'John@Example.com', true)` → `'updated'` and the flag is set;
    - a repeat → `'unchanged'`;
    - `setAdmin(db, '+380501234567', false)` on the phone user → `'updated'`;
    - an unknown email → `'not_found'`;
    - `'not-a-phone'` → `'not_found'`, not a throw.
- [ ] **Step 2: Run** `npm test -w server -- notifications admin-grant`. Expected: FAIL.
- [ ] **Step 3: Implement** the loader and route. Failures use `delivery_failed_idx`. Build the script with the same entry pattern as `scripts/firmware-release.ts`.
- [ ] **Step 4: Run** `npm test -w server`, and check that `access.test.ts` has no `todo` left. Expected: PASS.
- [ ] **Step 5: Update the docs.** Commit `Add admin notifications and grant script`.

### Task 6: Admin shell, Health and Notifications tabs

**Files:**

- Create:
  - `client/src/pages/admin/api.ts` (endpoints and query hooks);
  - `client/src/pages/admin/RequireAdmin.tsx`;
  - `client/src/pages/admin/AdminPage.tsx` and its `.test.tsx`;
  - `client/src/pages/admin/HealthPanel.tsx` and its `.test.tsx`;
  - `client/src/pages/admin/NotificationsPanel.tsx` and its `.test.tsx`.
- Modify: `client/src/app/router.tsx` (lazy `admin` and `admin/devices/:id` routes inside `Layout`), `client/src/app/AccountMenu.tsx` and its `.test.tsx`, `client/test/fixtures.ts` (admin fixtures parsed with the shared schemas), `shared/src/i18n/locales/{uk,en,ru}.ts` (`app.admin.*`)

**Interfaces:**

- Consumes: the schemas from `@elec/shared/api` (Task 3), `useSession().api`, `pollMs`, `useTabParam`, and `Tabs`, `Card`, `Badge`, `Skeleton` and `Moment` from existing components.
- Produces:

  ```ts
  // client/src/pages/admin/api.ts — query keys under ['admin', …]
  export function useAdminHealth(): UseQueryResult<AdminHealth>;
  export function useAdminNotifications(): UseQueryResult<AdminNotifications>;
  export function useAdminSummary(): UseQueryResult<AdminDevicesSummary>;
  export function useAdminDevices(query: Omit<AdminDevicesQuery, 'cursor'>): UseInfiniteQueryResult<…>;
  export function useAdminDevice(id: string): UseQueryResult<AdminDeviceDetail>;
  export const adminTabs = ['health', 'devices', 'notifications'] as const;

  // RequireAdmin: renders children when me.is_admin, else <NotFound />
  // router: { path: 'admin', lazy: () => import('@/pages/admin/AdminPage').then((m) => ({ Component: m.AdminPage })) }
  //         { path: 'admin/devices/:id', lazy: … AdminDevicePage (Task 7) }
  ```

- [ ] **Step 1: Write failing tests.**
  - `AdminPage.test.tsx`:
    - as a non-admin, `/admin` shows the Not found heading and MSW records no `/api/admin/*` request;
    - as an admin, `/admin` shows the Health tab, and `?tab=notifications` shows the Notifications panel.
  - `AccountMenu.test.tsx`: the "Admin" item links to `/admin` only when `is_admin: true`.
  - `HealthPanel.test.tsx`: the fixture with `delivery: STALE` shows a "Degraded" status and a "Stale" badge on that worker row. Error tiles show `0` and `4`. `last_error_at: null` shows `—`.
  - `NotificationsPanel.test.tsx`: the queue shows Telegram `3 / 1 / 3`. The failure row shows the event label, `last_error` and a link to `/admin/devices/<id>`. An empty failure list shows `app.admin.notifications.noFailures`.
- [ ] **Step 2: Run** `npm test -w client -- admin AccountMenu`. Expected: FAIL.
- [ ] **Step 3: Implement** with only `components/ui` controls: pill `TabsList` and `data-motion` per Global Constraints. Badges use the existing status tokens: `OK` → success, `STALE` → warning, `MISSING` → destructive. Add every `app.admin.*` key in all three locales.
- [ ] **Step 4: Run** `npm test -w client`, including `motion.test.tsx`, `consistency.test.ts` and the shared parity test. Expected: PASS.
- [ ] **Step 5: Commit** `Add admin page with health and notifications`.

### Task 7: Admin Devices tab and device page

**Files:**

- Create: `client/src/pages/admin/DevicesPanel.tsx` and its `.test.tsx`, `client/src/pages/admin/AdminDevicePage.tsx` and its `.test.tsx`
- Modify: `client/src/pages/admin/AdminPage.tsx`, `client/test/fixtures.ts`, `shared/src/i18n/locales/{uk,en,ru}.ts`

**Interfaces:**

- Consumes: `useAdminSummary`, `useAdminDevices` and `useAdminDevice` (Task 6), `Input`, `Select`, `Button`, `BackLink`, `OutageTags`, `Moment`.
- Produces: `DevicesPanel` reads and writes `?q=&state=&firmware=` on `/admin?tab=devices`. `AdminDevicePage` lives at `/admin/devices/:id`.

- [ ] **Step 1: Write failing tests.**
  - `DevicesPanel.test.tsx`:
    - summary chips show counts per state, and clicking "Offline" sets `state=OFFLINE` in the URL and the request;
    - typing "home" sends one request with `q=home` after 300 ms (fake timers through `vi.useFakeTimers`, advanced with `vi.advanceTimersByTime`), not one request per key;
    - the firmware `Select` lists versions from the summary, and the `null` version is not offered;
    - "Load more" appends the second page and hides when `next_cursor` is `null`;
    - no results shows `app.admin.devices.empty`;
    - a `PENDING` row shows `—` for last seen and firmware.
  - `AdminDevicePage.test.tsx`:
    - the detail shows owner email, viewers count, settings versions `3 / 3`, the newest update with outcome "Succeeded", and recent outages through `OutageTags`;
    - a `404` response shows Not found;
    - `BackLink` goes to `/admin?tab=devices`.
- [ ] **Step 2: Run** `npm test -w client -- admin`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Rows are `Link` cards: a grid on `sm+` and stacked on phones (M14 touch tier). Use `--i` stagger.
  - Debounce with a `useDebouncedValue(value, 300)` hook in `client/src/pages/admin/`.
  - If a needed control is missing (for example a key/value list), add it to `components/ui` first.
- [ ] **Step 4: Run** `npm test -w client`. Expected: PASS.
- [ ] **Step 5: Check the lazy chunk.** Run `npm run build -w client && ! grep -l "/api/admin/" client/dist/assets/index-*.js`. Expected: the build passes and grep finds no file.
- [ ] **Step 6: Commit** `Add admin device search and device page`.

### Finish

- [ ] From the repo root, run `npm run lint`, `npm run fmt:check`, `npm run typecheck`, `npm run build` and the full `npm test`. All pass.
- [ ] Tick the M10 deliverables in ROADMAP and leave the status 🟡 until the manual checks are done.

## Verify by hand (after all tasks)

1. On staging, run `npm run admin:grant -w server -- <your email>` with the staging `DATABASE_URL`. Sign in and check that the account menu shows **Admin**.
2. On `/admin`, Health shows this API instance, a small DB latency, `main` and `delivery` as OK, and error counts. Stop the worker on EC2: within about 30 s, Health shows Degraded with both workers Stale. Start it again.
3. Devices: the counts match the devices you know. Search by name, by your email prefix, by a device ID, and with `%`. Filter by state and firmware. Open a device and check the owner, settings versions, updates and outages.
4. Notifications: the queue shows both channel types. Point a webhook channel at a URL that returns 500, cut power to a device, and check that the failure appears with its error.
5. As a normal account, opening `/admin` and `/admin/devices/<id>` shows Not found, and the network tab shows no `/api/admin` requests. `curl` an admin endpoint with that account's token and get `403`.
6. On a phone width, all three tabs and the device page fit without horizontal scroll.
7. Google sign-in still returns to the client app on staging after the `app` parameter is removed.
