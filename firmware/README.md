# Firmware

ESP32-C3 (SuperMini) firmware. PlatformIO with the pioarduino platform
(Arduino core 3.x). Install PlatformIO Core 6 first.

## Build and test

Run from `firmware/`:

```sh
pio test -e native          # unit tests for lib/core on this computer
pio run -e staging          # image for the staging server
pio run -e production       # image for the production server
```

Local builds report version `0.0.0-dev`. Release builds take the version
from the `FW_VERSION` environment variable (`MAJOR.MINOR.PATCH`).

## Flash and monitor

```sh
pio run -e staging -t upload
pio device monitor
```

The first serial line is
`boot fw <version> server <url> ota key <fingerprint>`.

## Local server

Create `platformio_override.ini` (git-ignored) to point a build at your
own API:

```ini
[env:staging]
custom_server_url = http://192.168.1.20:3000
```

OTA only works against an HTTPS server whose origin equals both the
build's `custom_server_url` and the server's `API_URL`. The device refuses
a download `url` outside its built-in server origin, and the server
accepts `http://` in `API_URL` only for `localhost`, which the board
cannot reach. A LAN `http://` server can test settings sync but not OTA,
so test OTA on staging.

## Permanent parts

The bootloader, `partitions.csv` and `keys/ota-signing.pub.pem` stay on
the board for its whole life. Changing them, or bumping the platform
version in `platformio.ini`, needs explicit sign-off in review.

Check the OTA key fingerprint against the boot line:

```sh
openssl pkey -pubin -in keys/ota-signing.pub.pem -outform DER | shasum -a 256 | cut -c1-16
```

## OTA updates

The device checks `GET /device/updates/pending` after its `BOOT` is
acknowledged, on every reconnect, when a ping answer carries
`X-Firmware-Update: pending`, and about once an hour. For an offered
release it saves an OTA record in NVS (`ota_stage`, `ota_id`, `ota_ver`,
`ota_out`), asks for the window (`start`), streams the image to the
inactive slot (resuming up to 3 times with `Range`), checks the SHA-256
and the ECDSA P-256 signature against `keys/ota-signing.pub.pem`, then
switches slots and reboots. A failure keeps the old firmware and reports
`FAILED`.

The new image starts in the bootloader's pending-verify state
(`verifyRollbackLater()` keeps the Arduino core from confirming it). It
confirms itself only when the server answers its `SUCCEEDED` result with
`2xx` within 3 min of boot. Otherwise it rolls back, and the previous
firmware reports `ROLLED_BACK` from the saved record. The download URL
must be on the build's API server, so the token is never sent elsewhere.

2.2.0 is the first firmware that installs updates. Boards on 2.0.0 or
2.1.0 need one USB flash of 2.2.0 or later.

## Signing key

The private key is the GitHub secret `FIRMWARE_SIGNING_KEY`, backed up in
a password manager. It never goes into the repo, the server or a
developer machine. Only the public key is committed.

## Release

1. Push a tag `fw-v<MAJOR.MINOR.PATCH>`, for example `fw-v2.0.0`. The
   `Firmware release` workflow builds the staging and production images,
   signs `app.bin` with `FIRMWARE_SIGNING_KEY`, checks each signature
   against `keys/ota-signing.pub.pem` and that `factory.bin` holds
   `app.bin` at `0x10000`. It attaches six assets
   (`elec-fw-<version>-<env>-{app.bin,factory.bin,app.sig}`) to a draft
   GitHub Release.
2. The same run then publishes the release to **staging**
   (`.github/workflows/firmware-publish.yml`). It runs in the GitHub
   environment `staging` and uses its secrets: `DATABASE_URL`,
   `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (and an optional `FIRMWARE_BUCKET`
   variable, default `firmware`). Re-running is safe: an existing identical
   version is left as it is, and a different image under the same version
   fails. Production publishing is added at launch (M12), as a second call
   of the same workflow behind a required reviewer.

To publish by hand instead (for example to a local server), download the
assets and run the script from the repo root with that environment's
`server/.env`:

```sh
gh release download fw-v2.0.0 -D /tmp/fw-2.0.0
npm run firmware:release -w server -- /tmp/fw-2.0.0 --version 2.0.0 --env staging --publish
```

`scripts/release.test.sh` tests the signing and verify scripts.
