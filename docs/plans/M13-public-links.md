# M13 — Public status links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a device owner creates read-only links (`/s/<token>`) that show the device's power state, and optionally its history and people, to anyone without sign-in.

**Architecture:** a new `public_link` table stores a SHA-256 hash of each token, plus its level, label and optional expiry. Owner endpoints under `/api/v1/devices/:id/public-links` manage the links. Two public endpoints, `GET /api/v1/public/:token` and `GET /api/v1/public/:token/outages`, return minimal schemas, and the per-IP rate limiter guards them. In the client, the outage hooks, `PowerStrip` and `DeviceHistory` stop taking a device ID and take an `OutageSource` instead, so the public page reuses the History views unchanged. The owner manages links in a new section of the Members tab.

**Tech Stack:** unchanged. Server: Node 26, Express 5, Drizzle and Drizzle Kit, Zod with `zod-openapi`, Vitest with PGlite and supertest. Client: React 19, React Router, TanStack Query 5, `components/ui`, Vitest with Testing Library and MSW. No new dependencies.

**Spec:** [ROADMAP.md § M13](../ROADMAP.md#m13--public-status-links) · draft in [M04c § Future](M04c-ui-polish-and-channels.md#future--planning-only-no-code-in-this-milestone). Task 1 moves the draft into [PROJECT_V2.md](../PROJECT_V2.md) §6, §9 and §10, [API.md](../API.md) §1 and §4, and [DATABASE.md](../DATABASE.md) §4.

## Global Constraints

- Everything from the [M0](M00-foundation.md#global-constraints)–[M11](M11-ota.md#global-constraints) constraints still applies: ESM, strict TS, `newId()`, `clock.now()` only, the error shape, no comments, no real names (use John or Johnny), shared Zod schemas, theme and motion tokens, `components/ui` only, and MSW `onUnhandledRequest: 'error'`.
- Tokens are `randomToken()` (32 random bytes, base64url). Only `sha256(token)` is stored. The full URL appears once, in the `201` response.
- No public response ever contains: the device ID, email, phone, `user_id`, settings, telemetry, firmware, invites, `ota_attempt_id` or `network_pause_until`.
- One migration: `0012_public_link`, made with `npm run db:generate -w server -- --name public_link`. Review the SQL against D §11. It only adds objects, so the running version keeps working.
- Seed list and rate-limit tests with bulk inserts, never a helper call per row. Use `FakeClock` only, with no real timers. Keep each test under about 1 s.
- User-facing text uses `app.publicLinks.*` (owner UI) and `app.publicPage.*` (public page) keys in `uk`, `en` and `ru` (parity test).
- Client motion: the public page's sections use `data-motion="enter"` without nesting. Link rows use `style={{ '--i': index }}`. The public `PowerCard` keeps its `useStateChange` behaviour, with no new ambient motion.
- Run the full `npm test` from the repo root before calling a task done.
- Commits: run `git commit` with the message given. No AI trailer, no push.

## Design decisions

Task 1 writes these into the spec.

1. **Levels.** `public_link_level` enum `STATE` · `HISTORY` · `PEOPLE` (shared `publicLinkLevels`).
   - `STATE`: name, state, how long, last update.
   - `HISTORY`: adds the 7-day power strip and the History tab (period selector, timeline, grid, table), read-only. There is no Stats tab: the draft left it out, and stats need a timezone the caller doesn't have.
   - `PEOPLE`: adds the owner and viewers, with name and role only.
2. **The URL is shown once.** Only the hash is stored, so the owner copies the link from the create dialog. Lost it? Revoke it and create a new one. The owner list identifies each link by label, level, created date, expiry and last view.
3. **Label.** Optional, 1–64 chars (`deviceNameSchema`). When set, the public page shows the label instead of the device name. `null` shows the device name.
4. **Expiry.** Set at creation as `expires_in_days`: `null` (never) or an integer 1–365. The client offers Never · 1 day · 7 days · 30 days. The server sets `expires_at = now + days × 86 400 000 ms`. A link expires once `expires_at <= now`. `PATCH` changes only `level` and `label`. To change the expiry, the owner makes a new link.
5. **Revoke deletes the row.** There is no `revoked_at` column: a revoked link and an unknown token behave the same (`410 expired`), and nothing reads a revoked row. Deleting the device or the owner's account removes its links by cascade.
6. **Limit.** At most 10 unexpired links per device. The 11th returns `409 conflict` with no details. Expired links stay in the list (with an Expired badge) until revoked, and they don't count toward the limit.
7. **Owner only.** All four owner endpoints use `getAccessibleDevice(…, 'manage')`, so a viewer gets `403 forbidden` and a stranger `404 not_found`. `POST` also needs `requireVerified` and a per-user limit of `PUBLIC_LINK_PER_USER = { limit: 20, windowS: 3600 }`.
8. **Public endpoints.**
   - `GET /api/v1/public/:token` returns `200 PublicStatus`.
   - `GET /api/v1/public/:token/outages?from&to&limit&cursor` returns `200` with a page of `PublicOutageItem`, newest first, using the same range and cursor rules as `/devices/:id/outages`. At level `STATE` it returns `403 forbidden`.
   - An unknown, revoked or expired token, or a deleted device, returns `410 expired`.
   - Both share one limit, `PUBLIC_PER_IP = { limit: 120, windowS: 60 }`, under the name `public`. That allows several viewers behind one carrier NAT, with the page polling every 30 s.
   - Both send `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
   - Both appear in OpenAPI under a new `Public` tag with no `security`.
9. **`last_viewed_at`.** The status endpoint sets it only when it's `null` or older than 5 min (one conditional `update`), so polling doesn't write on every request. The outages endpoint never writes.
10. **`PublicStatus`** — exact keys:

    ```json
    {
      "name": "Home",
      "level": "PEOPLE",
      "state": "OFFLINE",
      "state_since": "2026-12-03T08:10:00Z",
      "last_seen_at": "2026-12-03T08:09:41Z",
      "open_outage": {
        "id": "…",
        "type": "OUTAGE",
        "started_at": "…",
        "ended_at": null,
        "duration_s": null,
        "cause": null,
        "kind": null
      },
      "people": [
        { "name": "John", "role": "OWNER" },
        { "name": "Johnny", "role": "VIEWER" }
      ]
    }
    ```

    `people` is `null` below `PEOPLE`. `PublicOutageItem` is `OutageItem` without `ota_attempt_id`. People come from `listMembers` with a caller that matches nobody, mapped to `{ name, role }`.

11. **Client page `/s/:token`.** It's public and lives under `SessionProvider`, outside `RequireAuth`, with no app header.
    - Layout: brand mark linking to `/`, language switcher, the name as `h1` with `StatusMark`, then `PowerCard`. Level `HISTORY` adds `PowerStrip` and `DeviceHistory`, and `PEOPLE` adds a people list.
    - The footer links to `/` with "Monitor your own power".
    - Times use the browser timezone (`useFormatters` already falls back to it when signed out).
    - `410` shows a "link no longer works" page. `429` shows the error with a Retry button.
    - The page renders React 19 `<meta name="robots" content="noindex">` and `<meta name="referrer" content="no-referrer">`.
    - `client/vercel.json` adds the headers `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer` for `/s/(.*)`, so the token never leaks in a `Referer`.
    - Status polls every 30 s (`pollMs.public`). Outages poll every 30 s while the range contains today.
12. **Owner UI.** A **Public links** section below the members list in the Members tab, shown only to the owner.
    - Create dialog: level as a `SegmentedControl`, label `Input`, expiry `Select`. Choosing `PEOPLE` shows a warning `Alert`: "Anyone with the link sees the names of everyone on this device. They aren't told." After creation, the dialog shows the URL with Copy.
    - Each row has level, label, expiry or Expired, last viewed, and a menu with **Edit** (level and label, same warning) and **Revoke** (`ConfirmDialog`).
    - The copy field is extracted from the existing `InviteLink` into `client/src/components/CopyLink.tsx` and used by both.

## Review Focus

1. **Contact details leak at level `PEOPLE`.** The response must not carry an email or phone even though `listMembers` loads full user rows. Test (Task 4): `JSON.stringify(body)` contains none of the owner's or viewer's emails or phones, nor the device ID, and each person has exactly the keys `name` and `role`.
2. **The token leaks through `Referer`** when someone follows the footer link. Test (Task 6): the page renders `meta[name="referrer"][content="no-referrer"]`. Test (Task 6): `vercel.json` has the `/s/(.*)` header rule (a JSON test, no browser).
3. **The level is lowered while a page is open.** After `PATCH` to `STATE`, `/outages` returns `403`, and the page drops the history. Test (Task 4): `PATCH` → outages `403`. Test (Task 6): status `level: 'STATE'` renders no History tab and makes no outages request (MSW `onUnhandledRequest: 'error'` catches it).
4. **The expiry boundary.** A link is valid 1 ms before `expires_at` and returns `410` at exactly `expires_at`. Test (Task 4) with `FakeClock`.
5. **Both public endpoints share the per-IP rule.** If only one endpoint is limited, a scraper polls the other without limit. Test (Task 4): a recording limiter sees the key `rateLimitKey('public', 'ip', …)` with `PUBLIC_PER_IP` on both endpoints. With `allow = false`, both return `429` with `Retry-After`. The middleware's counting is already covered by `rateLimit.test.ts`.

---

### Task 1: Spec and shared schemas

**Files:**

- Modify: `docs/PROJECT_V2.md` (§6 adds a "Public status links" subsection, §9 adds a **Public status** page entry, §10 adds a line on hashed link tokens), `docs/API.md` (§1 rate limit row for public status, §4 a new "Public status links" section after Sharing, with both tables and the rules from decisions 2–10), `docs/DATABASE.md` (§1 enum list, §2 overview, §4 `public_link`), `docs/plans/M04c-ui-polish-and-channels.md` (replace the draft bullet list with a link to this plan)
- Modify: `shared/src/enums.ts`, `shared/src/api/index.ts`
- Create: `shared/src/api/publicLinks.ts`, `shared/src/api/publicLinks.test.ts`

**Interfaces:**

- Produces (`shared/src/enums.ts`): `publicLinkLevels = ['STATE', 'HISTORY', 'PEOPLE'] as const`, `type PublicLinkLevel`.
- Produces (`shared/src/api/publicLinks.ts`):
  - `publicLinkSchema` (meta `PublicLink`): `{ id: uuid, level, label: string | null, expires_at: isoDate | null, last_viewed_at: isoDate | null, created_at: isoDate, url?: string }`
  - `publicLinksSchema = { items: PublicLink[] }`
  - `createPublicLinkBodySchema = z.strictObject({ level, label?: deviceNameSchema.nullable(), expires_in_days?: z.int().min(1).max(365).nullable() })`
  - `publicLinkPatchSchema = z.strictObject({ level?, label?: deviceNameSchema.nullable() })`
  - `publicLinkParamsSchema = { id: uuid, linkId: uuid }`, `publicTokenParamsSchema = { token: z.string().min(1).max(128) }`
  - `publicOutageItemSchema = outageItemSchema.omit({ ota_attempt_id: true })` (meta `PublicOutageItem`), `publicOutagesQuerySchema = z.object(rangeQueryFields).superRefine(checkRange)`, `publicOutagesPageSchema = page(publicOutageItemSchema)`
  - `publicPersonSchema = { name, role: z.enum(deviceRoles) }`
  - `publicStatusSchema` (meta `PublicStatus`) per decision 10
  - Types `PublicLink`, `PublicStatus`, `PublicOutageItem`, `PublicPerson`

- [ ] **Step 1: Write the failing tests** in `publicLinks.test.ts`:
  - `createPublicLinkBodySchema` accepts `{ level: 'STATE' }` and `{ level: 'PEOPLE', label: ' Home ', expires_in_days: 7 }` (the label is trimmed to `'Home'`).
  - It rejects `{ level: 'ALL' }`, `{ level: 'STATE', expires_in_days: 0 }`, `{ … expires_in_days: 366 }`, `{ … label: '' }` and `{ level: 'STATE', foo: 1 }`.
  - `publicLinkPatchSchema` rejects `{ expires_in_days: 7 }`.
  - The decision 10 JSON parses with `publicStatusSchema`.
  - `publicStatusSchema.parse({ …, people: [{ name: 'John', role: 'OWNER', email: 'x' }] }).people[0]` has no `email` key.
  - `publicOutageItemSchema.shape` has no `ota_attempt_id`.
- [ ] **Step 2: Run** `npm test -w shared -- publicLinks`. Expected: FAIL.
- [ ] **Step 3: Implement** the enum and schemas, and export them from `api/index.ts`.
- [ ] **Step 4: Run** `npm test -w shared && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Update the docs** listed above with decisions 1–12. In ROADMAP Q14, add `✅ M13: public-links CRUD, GET /public/:token, GET /public/:token/outages`. Remove "draft … move it into P §9 and A before starting" from the M13 Spec line and point it to the new sections.
- [ ] **Step 6: Commit** `Specify public status links`.

### Task 2: `public_link` table

**Files:**

- Modify: `server/src/db/schema/enums.ts`, `server/src/db/schema/devices.ts`, `server/src/db/schema.test.ts`
- Create: `server/drizzle/0012_public_link.sql` (generated), plus its meta snapshot
- Modify: `server/test/sharing.ts`

**Interfaces:**

- Produces: `publicLinkLevel` pgEnum, `publicLink` table (`id`, `deviceId` → `device` cascade, `tokenHash`, `level`, `label`, `expiresAt`, `lastViewedAt`, `createdAt`), `.enableRLS()`.
  - Constraints: `public_link_token_hash_key` (unique), `public_link_token_hash_check` (`octet_length(token_hash) = 32`), `public_link_label_check` (`label <> ''`).
  - Index: `public_link_device_id_idx`.
- Produces (`server/test/sharing.ts`): `seedPublicLink(db, { deviceId, level?: PublicLinkLevel = 'HISTORY', label?: string | null, expiresAt?: Date | null, createdAt?: Date }): Promise<{ id: string; token: string }>`

- [ ] **Step 1: Write the failing tests** in `schema.test.ts`, following the `device_invite` cases:
  - `public_link` is in the RLS table list.
  - A 31-byte hash violates `public_link_token_hash_check`.
  - A duplicate hash violates `public_link_token_hash_key`.
  - `label: ''` violates `public_link_label_check`.
  - Deleting the device deletes its links.
- [ ] **Step 2: Run** `npm test -w server -- schema`. Expected: FAIL.
- [ ] **Step 3: Implement** the table. Run `npm run db:generate -w server -- --name public_link`, then review the SQL: one `create type`, one `create table`, an RLS enable, one index and an FK with `on delete cascade`. Add `seedPublicLink`.
- [ ] **Step 4: Run** `npm test -w server -- schema privileges`. Expected: PASS.
- [ ] **Step 5: Commit** `Add public_link table`.

### Task 3: Owner endpoints

**Files:**

- Create: `server/src/publicLinks/links.ts`, `server/src/publicLinks/links.test.ts`
- Create: `server/src/http/publicLinks/manage.ts`, `server/src/http/publicLinks/manage.test.ts`
- Modify: `server/test/fakes.ts`, `server/src/rateLimit/limiter.ts` (`PUBLIC_LINK_PER_USER`), `server/src/http/app.ts` (mount, plus a `Sharing` tag paths entry), `server/src/http/devices/access.test.ts` (matrix rows), `server/src/http/__snapshots__/openapi.json`

**Interfaces:**

- Consumes: Task 1 schemas, Task 2 table and `seedPublicLink`.
- Produces (`server/src/publicLinks/links.ts`):
  - `MAX_PUBLIC_LINKS = 10`, `TOUCH_INTERVAL_MS = 300_000`
  - `type PublicLinkRow = typeof publicLink.$inferSelect`
  - `toPublicLink(row: PublicLinkRow): PublicLink`
  - `createPublicLink(tx: Tx, clock: Clock, input: { deviceId: string; level: PublicLinkLevel; label: string | null; expiresInDays: number | null }): Promise<{ link: PublicLinkRow; token: string }>`. It throws `HttpError(409, 'conflict', …)` when 10 unexpired links exist.
  - `isLinkExpired(row: PublicLinkRow, now: Date): boolean` (`expiresAt !== null && expiresAt <= now`)
- Produces (`server/src/http/publicLinks/manage.ts`): `publicLinksPaths`, `publicLinksRouter(deps: AppDeps): Router`
- Produces (`server/test/fakes.ts`): `class RecordingLimiter implements RateLimiter` with `hits: Array<{ key: string; rule: RateRule }>` and `allow: boolean` (default `true`; `false` answers `{ allowed: false, retryAfterS: 30 }`). Tasks 3 and 4 use it in place of the local `denyAll` copies.

- [ ] **Step 1: Write the failing tests.**
  - `links.test.ts` (PGlite, `FakeClock` at `2026-12-03T10:00:00Z`):
    - With `expiresInDays: 7`, `expiresAt` is `2026-12-10T10:00:00Z`. With `null`, it's `null`.
    - The token is 43 chars, and `sha256(token)` equals the stored hash.
    - With 10 unexpired links (one bulk insert), creating another throws 409. With 9 unexpired and 3 expired, it succeeds.
    - `isLinkExpired` is false 1 ms before `expiresAt` and true at `expiresAt`.
  - `manage.test.ts` (supertest):
    - `POST` returns `201` and the body's `url` equals `${testConfig.urls.client}/s/<token>`, where the token's hash is in the table.
    - `GET` returns no `url`, sorted oldest first, with an expired link included.
    - `PATCH { level: 'PEOPLE', label: null }` returns `200` with the new values.
    - `PATCH { expires_in_days: 1 }` returns `400`.
    - `DELETE` returns `204`, then a second `DELETE` returns `404`. A link ID from another device returns `404`.
    - An unverified owner's `POST` returns `403 not_verified`.
    - With `allow = false`, `POST` returns `429`. A recording limiter sees `PUBLIC_LINK_PER_USER` under the name `public-link`.
  - `access.test.ts`: add the rows `POST public-links`, `GET public-links`, `PATCH public-link` and `DELETE public-link`, each expecting `{ owner: 2xx, viewer: 403, stranger: 404 }` (use `setup` to seed a link for the `PATCH` and `DELETE` rows).
- [ ] **Step 2: Run** `npm test -w server -- publicLinks access`. Expected: FAIL.
- [ ] **Step 3: Implement.** `POST` and `PATCH` run in a transaction with `getAccessibleDevice(tx, …, 'manage', { lock: true })`, so two parallel creates can't both pass the limit. Routes: `/api/v1/devices/:id/public-links` and `/api/v1/devices/:id/public-links/:linkId`. Add the paths to the `Sharing` tag in `apiDocument()`.
- [ ] **Step 4: Run** `npm test -w server -- -u openapi.snapshot` and check that the diff only adds the four operations and the `PublicLink` component. Then run `npm test -w server`. Expected: PASS.
- [ ] **Step 5: Commit** `Add owner endpoints for public links`.

### Task 4: Public endpoints

**Files:**

- Create: `server/src/publicLinks/status.ts`
- Create: `server/src/http/publicLinks/public.ts`, `server/src/http/publicLinks/public.test.ts`
- Modify: `server/src/rateLimit/limiter.ts` (`PUBLIC_PER_IP`), `server/src/http/app.ts` (mount, new `Public` tag), `server/src/http/__snapshots__/openapi.json`

**Interfaces:**

- Consumes: `isLinkExpired`, `TOUCH_INTERVAL_MS` (Task 3), `findDeviceView` (`devices/queries.ts`), `listMembers` (`sharing/members.ts`), `toOutageItem` (`http/devices/views.ts`), `encodeCursor` and `parseCursor` (`http/pagination.ts`).
- Produces (`server/src/publicLinks/status.ts`):
  - `findActiveLink(db: Executor, token: string, now: Date): Promise<PublicLinkRow | null>` (null when unknown or expired)
  - `loadPublicStatus(db: Executor, link: PublicLinkRow): Promise<PublicStatus | null>` (null when the device is gone)
  - `touchLink(db: Executor, linkId: string, now: Date): Promise<void>`
- Produces (`server/src/http/publicLinks/public.ts`): `publicPaths`, `publicRouter(deps: AppDeps): Router`
- Refactor: move the outage cursor query out of `historyRouter` into `listOutagePage(db: Executor, deviceId: string, q: { from?, to?, limit, cursor?, type?, cause?, kind? }): Promise<{ items: OutageRow[]; next_cursor: string | null }>` in `server/src/devices/outages.ts`. Both routers call it, and `history.test.ts` must stay green unchanged.

- [ ] **Step 1: Write the failing tests** in `public.test.ts` (PGlite, `FakeClock` at `2026-12-03T10:00:00Z`; a paired device named `Home`, owner John with phone `+380501234567`, a viewer Johnny; outages seeded with one bulk insert, one of them carrying an `ota_attempt_id`):
  - `STATE`: the body equals the exact shape with `people: null`. The headers include `cache-control: no-store` and `x-robots-tag: noindex`.
  - A link with label `Dacha` shows `name: 'Dacha'`.
  - `PEOPLE`: `people` equals `[{ name: 'John', role: 'OWNER' }, { name: 'Johnny', role: 'VIEWER' }]`. `JSON.stringify(body)` contains no email, no phone and no device ID (Review Focus 1).
  - An open outage shows in `open_outage` without `ota_attempt_id`.
  - `/outages` at `HISTORY` returns the seeded outages newest first. `limit=1` returns a `next_cursor` that pages on. No item has `ota_attempt_id`. A bad cursor returns `400`.
  - `/outages` at `STATE` returns `403 forbidden`. After a `PATCH` to `STATE`, a `HISTORY` link also returns `403` (Review Focus 3).
  - Unknown token, deleted row, deleted device, and `clock` set exactly to `expires_at` all return `410 expired`. 1 ms earlier returns `200` (Review Focus 4).
  - `last_viewed_at` is set on the first status call, unchanged 4 min later, and updated at 5 min. An `/outages` call never changes it.
  - Rate limit: a recording limiter gets `{ key: rateLimitKey('public', 'ip', <req ip>), rule: PUBLIC_PER_IP }` from both endpoints. With `allow = false`, both return `429` with a `retry-after` header (Review Focus 5).
- [ ] **Step 2: Run** `npm test -w server -- public history`. Expected: FAIL.
- [ ] **Step 3: Implement** the `listOutagePage` refactor first and keep `history.test.ts` green. Then add `status.ts` and the router. Map items with `toOutageItem` and drop `ota_attempt_id` by parsing with `publicOutageItemSchema`, which strips unknown keys. Set both response headers in one small middleware on this router only.
- [ ] **Step 4: Run** `npm test -w server -- -u openapi.snapshot`, and check that the diff adds the `Public` tag, two operations without `security`, and the `PublicStatus` and `PublicOutageItem` components. Then run `npm test -w server`. Expected: PASS.
- [ ] **Step 5: Commit** `Serve public status and outages by token`.

### Task 5: Client outage sources

A refactor with no visible change, so the public page can feed the same components.

**Files:**

- Modify: `client/src/api/endpoints.ts`, `client/src/api/queries.ts`, `client/src/components/PowerStrip.tsx`, `client/src/pages/devices/history/DeviceHistory.tsx` and the history view components that take `OutageItem[]`, `client/src/components/device/PowerCard.tsx`, `client/src/components/device/StatusMark.tsx` (types only), `client/src/lib/powerStrip.ts` and `client/src/lib/week.ts` (types only), `client/src/components/device/DeviceHero.tsx`, `client/src/pages/devices/DevicePage.tsx`
- Test: `client/src/api/queries.test.tsx` (create), plus the existing `DeviceHistory.test.tsx`, `PowerStrip.test.tsx` and `PowerCard.test.tsx`

**Interfaces:**

- Produces (`client/src/api/endpoints.ts`):
  - `type OutageSource = { deviceId: string } | { token: string }`
  - `outagesPath(source: OutageSource): string`, which returns `/api/v1/devices/<id>/outages` or `/api/v1/public/<token>/outages`, URL-encoded
  - `getOutages(api, source, cursor?)` and `getAllOutages(api, source, range)` take a source and parse with `publicOutagesPageSchema` for a token source
- Produces (`client/src/api/queries.ts`): `sourceKey(source): string` (`device:<id>` or `public:<token>`). `queryKeys.outages` and `queryKeys.outageRange` take that key. `useOutages(source)` and `useOutageRange(source, range, live, chunks?)` take an optional `pollMs` for a token source, `pollMs.public = 30_000`.
- Produces: `type HistoryOutage = Omit<OutageItem, 'ota_attempt_id'>` (exported from `client/src/lib/week.ts`). Every history and strip function takes `HistoryOutage[]`.
- Produces: `PowerCard`, `StatusMark` and `stateStart` take `PowerView = Pick<DeviceListItem, 'name' | 'state' | 'state_since' | 'last_seen_at'> & { open_outage: HistoryOutage | null }`.
- Produces: `<PowerStrip source={…} />` and `<DeviceHistory source={…} />`.

- [ ] **Step 1: Write the failing test** `queries.test.tsx` (MSW): `useOutageRange({ token: 'abc' }, range, false)` requests `/api/v1/public/abc/outages` with `from`, `to` and `limit=100`, and returns the items. `useOutageRange({ deviceId: 'd1' }, …)` requests `/api/v1/devices/d1/outages`.
- [ ] **Step 2: Run** `npm test -w client -- queries`. Expected: FAIL.
- [ ] **Step 3: Implement** the source type and change the call sites in `DeviceHero` and `DevicePage` to `{ deviceId: device.id }`. Update the existing tests' props only.
- [ ] **Step 4: Run** `npm run typecheck && npm test -w client`. Expected: PASS with no snapshot or behaviour change.
- [ ] **Step 5: Commit** `Load outages from a device or a public link`.

### Task 6: Public status page

**Files:**

- Create: `client/src/pages/public/PublicStatusPage.tsx`, `client/src/pages/public/PublicStatusPage.test.tsx`, `client/src/pages/public/PublicPeople.tsx`, `client/src/vercelConfig.test.ts`
- Modify: `client/src/api/endpoints.ts` (`getPublicStatus`), `client/src/api/queries.ts` (`usePublicStatus`, `queryKeys.publicStatus`), `client/src/app/router.tsx` (`{ path: 's/:token', Component: PublicStatusPage }` next to `invite`), `client/vercel.json`, `shared/src/i18n/locales/{uk,en,ru}.ts`

**Interfaces:**

- Consumes: `PowerCard`, `StatusMark`, `PowerStrip` and `DeviceHistory` with `{ token }` (Task 5). `publicStatusSchema` (Task 1).
- Produces: `getPublicStatus(api, token): Promise<PublicStatus>`, `usePublicStatus(token: string)` (`refetchInterval: pollMs.public`, `retry: false` on `410`), `PublicStatusPage`.

- [ ] **Step 1: Write the failing tests.**
  - `PublicStatusPage.test.tsx` (MSW, route `/s/abc`):
    - `STATE`: shows the heading `Home`, the power card with the state, no History tab and no people. MSW has no outages handler, so any outages call fails the test (Review Focus 3).
    - `HISTORY`: the History tab and the 7-day strip render from `/api/v1/public/abc/outages`.
    - `PEOPLE`: lists `John` (Owner) and `Johnny` (Viewer).
    - `410`: shows `app.publicPage.goneTitle` and no retry. `429`: shows the error and a Retry button that refetches.
    - `document.head` has `meta[name="robots"][content="noindex"]` and `meta[name="referrer"][content="no-referrer"]` (Review Focus 2).
    - Signed out, no `/api/v1/me` request is required to render.
  - `vercelConfig.test.ts`: the parsed `client/vercel.json` has a `headers` entry with `source: '/s/(.*)'` containing `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`, and the SPA rewrite is still there.
- [ ] **Step 2: Run** `npm test -w client -- PublicStatusPage vercelConfig`. Expected: FAIL.
- [ ] **Step 3: Implement** per decision 11, using only `components/ui` controls. Sections get `data-motion="enter"` (not nested), people rows `style={{ '--i': index }}`. Add the `app.publicPage.*` keys in all three locales: `goneTitle`, `goneBody`, `people`, `roles.OWNER`, `roles.VIEWER`, `cta`, `history`.
- [ ] **Step 4: Run** `npm test -w client` (motion and consistency tests included) and `npm test -w shared` (parity). Expected: PASS.
- [ ] **Step 5: Commit** `Add public status page`.

### Task 7: Owner public links UI

**Files:**

- Create: `client/src/components/CopyLink.tsx`, `client/src/pages/devices/PublicLinks.tsx`, `client/src/pages/devices/PublicLinkDialog.tsx`, `client/src/pages/devices/PublicLinks.test.tsx`
- Modify: `client/src/pages/devices/DeviceMembers.tsx` (use `CopyLink`, render `<PublicLinks device={device} />` for the owner), `client/src/api/endpoints.ts` (`getPublicLinks`, `createPublicLink`, `updatePublicLink`, `revokePublicLink`), `client/src/api/queries.ts` (`usePublicLinks`, `queryKeys.publicLinks`), `shared/src/i18n/locales/{uk,en,ru}.ts`

**Interfaces:**

- Consumes: Task 1 schemas, Task 3 endpoints.
- Produces: `CopyLink({ url, label, hint, copiedText, failedText })`. The invite link keeps its current texts through these props.

- [ ] **Step 1: Write the failing tests** in `PublicLinks.test.tsx` (MSW):
  - A viewer sees no Public links section and no `/public-links` request.
  - The owner sees rows with the level, label, `Expired` for a past `expires_at`, and "Never opened" for a `null` `last_viewed_at`.
  - Create with `History` and `7 days` posts `{ level: 'HISTORY', label: null, expires_in_days: 7 }` and then shows the returned `url` in a read-only field with Copy.
  - Choosing `People` shows the warning `app.publicLinks.peopleWarning`. Switching back hides it.
  - Edit sends `PATCH` with only `level` and `label`.
  - Revoke asks for confirmation, sends `DELETE`, and the row disappears after refetch.
  - A `409` on create shows `app.publicLinks.limit`.
  - `DeviceMembers.test.tsx` still passes, since the phone invite link uses `CopyLink`.
- [ ] **Step 2: Run** `npm test -w client -- PublicLinks DeviceMembers`. Expected: FAIL.
- [ ] **Step 3: Implement** per decision 12, using `SegmentedControl` and `Segment`, `Select`, `Input`, `Alert`, `Dialog` (a bottom sheet on phones comes from the wrapper), `DropdownMenu` and `ConfirmDialog`. The section gets `data-motion="enter"`, and rows get `--i`. Add the `app.publicLinks.*` keys in all three locales.
- [ ] **Step 4: Run** `npm test -w client` and `npm test -w shared`. Expected: PASS.
- [ ] **Step 5: Commit** `Manage public links from the Members tab`.

### Task 8: Close out

- [ ] **Step 1:** From the repo root, run `npm run lint`, `npm run fmt:check`, `npm run typecheck`, `npm run build` and the full `npm test`. All pass.
- [ ] **Step 2:** Tick the three M13 deliverables in ROADMAP and leave M13 🟡 until the manual checks pass. Make sure the API.md, DATABASE.md and PROJECT_V2 text matches what was built.
- [ ] **Step 3: Commit** `Document M13 and tick its deliverables`.

## Verify by hand after all tasks

On staging:

1. As the owner, create one link at each level. Open each in a private window: `STATE` shows only the power card, `HISTORY` adds the strip and History, `PEOPLE` adds names and roles. No page shows an email, phone or device ID.
2. Choosing **People** shows the warning, in the create dialog and in Edit.
3. Revoke a link while its page is open. Within 30 s the page says the link no longer works.
4. Lower a `HISTORY` link to `STATE` while its page is open. History disappears on the next poll.
5. Create a link with a 1-day expiry, then set its `expires_at` in the past in the database. The page says the link no longer works, and the owner list shows **Expired**.
6. Response headers for `/s/<token>` include `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`. The API responses include `Cache-Control: no-store`.
7. The page in uk, en and ru, in dark and light themes, on a phone and on a desktop.
8. A label replaces the device name on the public page.
