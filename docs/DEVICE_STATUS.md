# Device status (ESP32-C3 SuperMini)

How to read what the device is doing, without a computer (LEDs) or with
one (serial log).

## Setup mode

The device starts its own Wi-Fi network `ElecMonitor-XXXX` (the last 4
hex digits of its MAC address) when:

- it has no Wi-Fi details or no device token yet (first boot),
- the server rejects its token (`401`: the token was rotated or the device
  deleted), or
- the BOOT button (GPIO 9) is held for 5 s at any time. The blue LED
  stays on for 1 s, then setup mode starts.

Join the network from a phone. The setup page opens by itself (or go to
`http://192.168.4.1`). Enter the Wi-Fi name, password and the pairing code
from the app. Only 2.4 GHz Wi-Fi works.

- The device tests the Wi-Fi (up to 3 tries) and claims the code before
  saving anything. An error appears under the field it is about: Wi-Fi
  name, password or pairing code.
  A wrong password or a bad code leaves the old settings in place.
- If the device is already paired, leave the code empty to change only
  the Wi-Fi. After a rejected token the code is required.
- After success the device restarts in 3 s.
- Setup mode entered with the button or after a rejected token ends after
  10 min without a submission, and the device restarts unchanged. After a
  rejected token the restart checks in once more, so a token that is still
  rejected opens setup mode again. On first boot it waits until set up.

## LEDs

| LED  | Pin                 | State               | Meaning                                   |
| ---- | ------------------- | ------------------- | ----------------------------------------- |
| Red  | none (3.3 V)        | on                  | Board has power (not controllable)        |
| Red  | none (3.3 V)        | off                 | No power / no USB                         |
| Blue | GPIO 8 (active low) | slow blink (1 Hz)   | Setup mode                                |
| Blue | GPIO 8 (active low) | fast blink (5 Hz)   | Wi-Fi connecting                          |
| Blue | GPIO 8 (active low) | blink (2 Hz)        | Installing a firmware update. Keep power  |
| Blue | GPIO 8 (active low) | short flash         | Check-in delivered (server replied `204`) |
| Blue | GPIO 8 (active low) | solid on            | Last check-in failed                      |
| Blue | GPIO 8 (active low) | solid on for 1 s    | BOOT held 5 s, setup mode starts          |
| Blue | GPIO 8 (active low) | off between flashes | All good                                  |

## Serial log

`pio device monitor` (115200 baud), from `firmware/`. The log never shows
the device token, the Wi-Fi password, the pairing code or the update signature.

| Line                                                              | Meaning                                                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `boot fw 2.0.0 server … reason POWER_ON id b738… ota key 1a2b…`   | Boot: firmware version, server, reset reason, boot id, OTA key                                    |
| `wifi connected ip … rssi -61`                                    | Wi-Fi connected                                                                                   |
| `wifi lost reason 201`                                            | Wi-Fi dropped, with the driver reason code                                                        |
| `wifi down for 60 s, reconnecting`                                | No Wi-Fi for 60 s, forcing a reconnect                                                            |
| `time synced` / `time not synced`                                 | Clock set over SNTP, or gave up after 30 s and continues anyway                                   |
| `BOOT -> 204`                                                     | First check-in of this boot delivered                                                             |
| `BOOT -> -1, retry in 4 s`                                        | Couldn't reach the server, retrying with backoff (up to 60 s)                                     |
| `PING -> 204 (seq 42, events 2)`                                  | Ping delivered with 2 Wi-Fi diagnostic records                                                    |
| `PING -> 429, retry in 30 s`                                      | Rate limited, waiting for `Retry-After`                                                           |
| `PING -> 401, token rejected`                                     | Token rejected (rotated or device deleted). Setup mode starts                                     |
| `settings v3 applied (ping 10 s)`                                 | Server settings fetched, saved and confirmed. New ping interval is in use                         |
| `settings fetch -> 500`                                           | Fetching new settings failed or was malformed. Retried on the next delivered check-in             |
| `settings applied -> 500`                                         | Settings are in use, but the server did not get the confirmation                                  |
| `update check -> 204`                                             | No update waiting. Other statuses: failed, retried in 1 min doubling to 1 h (pings can't skip it) |
| `update 2.2.0 offered (attempt a1b2…)`                            | The server offers a firmware update                                                               |
| `update start -> 200, window until 2026-11-21T16:52:00Z`          | Update window confirmed, the install starts. Pings pause until the result                         |
| `update start -> 409`                                             | Start refused (`409` cancelled, `410` expired). Nothing installed. Next check in 1 min, up to 1 h |
| `update start -> 503`                                             | Start failed (`5xx`, `429`, network). Nothing installed. Next check in 1 min, doubling to 1 h     |
| `update download 289/1156 KB`                                     | Download progress in KB, every 25 %                                                               |
| `update download -> 404`                                          | The image could not be downloaded. `5xx` and network errors resume up to 3 times                  |
| `update download stalled at 512 KB` / `resuming at 512 KB`        | No data for 15 s, the download continues from that point (`Range`)                                |
| `update verify ok`                                                | SHA-256 and the signature match the release                                                       |
| `update verify failed (sha256\|signature)`                        | The image does not match. Nothing is installed, the result is `FAILED`                            |
| `update flash failed (ESP_ERR_…)`                                 | Writing the inactive slot failed. Nothing is installed, the result is `FAILED`                    |
| `update rebooting into 2.2.0`                                     | The new image is installed, restarting into it                                                    |
| `update result ROLLED_BACK -> 204`                                | Update result sent. Retried with backoff (2 s up to 60 s) until the server answers                |
| `update self-check ok, image confirmed`                           | The new firmware reached the server within 3 min of boot and keeps running                        |
| `update self-check confirm failed (ESP_ERR_…)`                    | Image not marked good. Retried with the result; still rolls back 3 min after boot                 |
| `update image confirm failed (ESP_ERR_…)`                         | Unconfirmed image could not be marked good. The next reset returns to the old firmware            |
| `update self-check timed out, rolling back`                       | No `2xx` for the result within 3 min of boot. The previous firmware starts and reports it         |
| `update self-check rejected, rolling back`                        | The server refused the result (`4xx`). The previous firmware starts and reports it                |
| `update rollback failed (…), keeping this image`                  | No previous firmware to return to. The new image stays and reports `SUCCEEDED`                    |
| `setup mode ElecMonitor-3F2A (button\|no config\|token rejected)` | Setup mode started and why                                                                        |
| `setup wifi retry (reason 15)`                                    | Setup Wi-Fi attempt failed, trying again (up to 3 tries, 2 for network not found)                 |
| `setup wifi -> WIFI_AUTH_FAILED (reason 15)`                      | Setup Wi-Fi test result after the retries (`WIFI_NOT_FOUND`, `WIFI_FAILED`), with the last reason |
| `setup wifi -> CLAIMING`                                          | Wi-Fi works, claiming the pairing code                                                            |
| `claim -> 404`                                                    | Pairing code claim result (`200` ok, `404` unknown, `410` expired)                                |
| `setup done, restarting`                                          | Settings saved, restarting in 3 s                                                                 |
| `setup timed out, restarting`                                     | Button setup mode ended after 10 min without a submission                                         |
| `heap free … min …`                                               | Free heap every 10 min. `min` should stay steady                                                  |
| `E (…) wifi:…`                                                    | Wi-Fi driver message, harmless if check-ins still get `204`                                       |

Negative statuses are network errors: `-1` can't connect (server down,
TLS failed), `-8` response body over 2 KB, `-11` no answer within 10 s.

Common Wi-Fi reason codes: `2` auth expired, `8` left on purpose, `15`
handshake timeout (often a wrong password), `201` network not found, `202`
auth failed, `204` handshake timeout.

`rssi` is signal strength in dBm: above -60 is good, below -80 is weak.

## Firmware updates

After an update the device reports the result before its `BOOT`. Until
that report gets an answer it sends no check-ins. A new image that crashes,
hangs or can't reach the server within 3 min returns to the previous
firmware on its own. A power cut during the download leaves the old
firmware running, and it reports `FAILED` on the next boot.
