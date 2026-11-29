#include "ota.h"

#include <Arduino.h>
#include <HTTPClient.h>
#include <esp_ota_ops.h>
#include <esp_task_wdt.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>

#include <algorithm>
#include <cstring>
#include <memory>
#include <new>

#include "api.h"
#include "clock.h"
#include "led.h"
#include "net.h"

extern const char otaKeyPem[] asm("_binary_keys_ota_signing_pub_pem_start");

namespace ota {
namespace {
constexpr size_t kChunkBytes = 4096;
constexpr int kMaxResumes = 3;
constexpr uint64_t kStallMs = 15000;
constexpr uint32_t kResumeDelayMs = 2000;
constexpr uint64_t kInstallBudgetMs = 8ULL * 60 * 1000;

enum class Fetch { Done, Retry, Fatal, FlashError };

struct Download {
  const PendingUpdate& update;
  esp_ota_handle_t handle;
  mbedtls_sha256_context& sha;
  uint8_t* buffer;
  uint64_t deadlineMs;
  uint32_t written = 0;
  uint32_t nextQuarter = 1;
};

uint32_t kb(uint32_t bytes) { return bytes / 1024; }

void showUpdating(uint64_t nowMs) {
  led::show(ledPatternFor({false, net::wifiUp(), false, true}), nowMs);
}

void tick() {
  esp_task_wdt_reset();
  showUpdating(devclock::nowMs());
}

size_t fill(NetworkClient& stream, uint8_t* buffer, size_t want, uint64_t deadlineMs) {
  size_t got = 0;
  uint64_t lastDataMs = devclock::nowMs();
  while (got < want) {
    uint64_t nowMs = devclock::nowMs();
    showUpdating(nowMs);
    int available = stream.available();
    if (available > 0) {
      int read = stream.read(buffer + got, std::min<size_t>(available, want - got));
      if (read > 0) {
        got += read;
        lastDataMs = nowMs;
        esp_task_wdt_reset();
        continue;
      }
    } else if (!stream.connected()) {
      break;
    }
    if (nowMs - lastDataMs >= kStallMs || nowMs >= deadlineMs) break;
    delay(2);
  }
  return got;
}

void logProgress(Download& download) {
  uint32_t size = download.update.size;
  while (download.nextQuarter <= 4 &&
         uint64_t{download.written} * 4 >= uint64_t{size} * download.nextQuarter) {
    Serial.printf("update download %u/%u KB\n", static_cast<unsigned>(kb(download.written)),
                  static_cast<unsigned>(kb(size)));
    download.nextQuarter++;
  }
}

bool rangeMatches(HTTPClient& http, uint32_t start, uint32_t size) {
  String expected = String("bytes ") + start + "-" + (size - 1) + "/" + size;
  return http.header("Content-Range") == expected;
}

Fetch fetch(Download& download, const std::string& token) {
  const PendingUpdate& update = download.update;
  uint32_t start = download.written;
  HTTPClient http;
  tick();
  int status = api::openStream(http, update.url, token, start);
  tick();

  if (status <= 0 || status >= 500) {
    Serial.printf("update download -> %d\n", status);
    http.end();
    return Fetch::Retry;
  }
  int expectedStatus = start == 0 ? 200 : 206;
  bool rangeOk = start == 0 || rangeMatches(http, start, update.size);
  if (status != expectedStatus || !rangeOk || http.getSize() != int(update.size - start)) {
    Serial.printf("update download -> %d, size %d\n", status, http.getSize());
    http.end();
    return Fetch::Fatal;
  }

  NetworkClient* stream = http.getStreamPtr();
  Fetch result = Fetch::Done;
  while (stream != nullptr && download.written < update.size) {
    size_t want = std::min<size_t>(kChunkBytes, update.size - download.written);
    size_t got = fill(*stream, download.buffer, want, download.deadlineMs);
    if (got > 0) {
      esp_err_t err = esp_ota_write(download.handle, download.buffer, got);
      if (err != ESP_OK) {
        Serial.printf("update flash failed (%s)\n", esp_err_to_name(err));
        result = Fetch::FlashError;
        break;
      }
      mbedtls_sha256_update(&download.sha, download.buffer, got);
      download.written += got;
      logProgress(download);
    }
    tick();
    if (got < want) {
      Serial.printf("update download stalled at %u KB\n",
                    static_cast<unsigned>(kb(download.written)));
      result = devclock::nowMs() >= download.deadlineMs ? Fetch::Fatal : Fetch::Retry;
      break;
    }
  }
  if (stream == nullptr) result = Fetch::Retry;
  http.end();
  return result;
}

Fetch downloadWithResume(Download& download, const std::string& token) {
  Fetch result = fetch(download, token);
  for (int resume = 1; resume <= kMaxResumes && result == Fetch::Retry; resume++) {
    if (devclock::nowMs() >= download.deadlineMs) return Fetch::Fatal;
    tick();
    delay(kResumeDelayMs * resume);
    Serial.printf("update download resuming at %u KB\n",
                  static_cast<unsigned>(kb(download.written)));
    result = fetch(download, token);
  }
  return result;
}

bool signatureValid(const uint8_t* hash, const std::vector<uint8_t>& signature) {
  mbedtls_pk_context pk;
  mbedtls_pk_init(&pk);
  bool valid = mbedtls_pk_parse_public_key(&pk, reinterpret_cast<const unsigned char*>(otaKeyPem),
                                           strlen(otaKeyPem) + 1) == 0 &&
               mbedtls_pk_can_do(&pk, MBEDTLS_PK_ECKEY) &&
               mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, 32, signature.data(),
                                 signature.size()) == 0;
  mbedtls_pk_free(&pk);
  return valid;
}

bool urlTrusted(const std::string& url) {
  std::string base = std::string(SERVER_URL) + "/";
  return url.compare(0, base.size(), base) == 0;
}
}  // namespace

InstallResult install(const PendingUpdate& update, const std::string& token) {
  if (!urlTrusted(update.url)) {
    Serial.println("update download url not on the API server");
    return InstallResult::DownloadFailed;
  }
  const esp_partition_t* target = esp_ota_get_next_update_partition(nullptr);
  if (target == nullptr || update.size > target->size) {
    Serial.println("update flash failed (no slot)");
    return InstallResult::FlashFailed;
  }
  std::unique_ptr<uint8_t[]> buffer(new (std::nothrow) uint8_t[kChunkBytes]);
  if (!buffer) {
    Serial.println("update download failed (no memory)");
    return InstallResult::DownloadFailed;
  }

  tick();
  esp_ota_handle_t handle = 0;
  esp_err_t err = esp_ota_begin(target, OTA_WITH_SEQUENTIAL_WRITES, &handle);
  if (err != ESP_OK) {
    Serial.printf("update flash failed (%s)\n", esp_err_to_name(err));
    return InstallResult::FlashFailed;
  }

  mbedtls_sha256_context sha;
  mbedtls_sha256_init(&sha);
  mbedtls_sha256_starts(&sha, 0);
  Download download{update, handle, sha, buffer.get(), devclock::nowMs() + kInstallBudgetMs};
  Fetch fetched = downloadWithResume(download, token);
  uint8_t hash[32];
  mbedtls_sha256_finish(&sha, hash);
  mbedtls_sha256_free(&sha);
  tick();

  if (fetched != Fetch::Done) {
    esp_ota_abort(handle);
    return fetched == Fetch::FlashError ? InstallResult::FlashFailed
                                        : InstallResult::DownloadFailed;
  }
  if (memcmp(hash, update.sha256.data(), sizeof(hash)) != 0) {
    Serial.println("update verify failed (sha256)");
    esp_ota_abort(handle);
    return InstallResult::VerifyFailed;
  }
  bool signatureOk = signatureValid(hash, update.signature);
  tick();
  if (!signatureOk) {
    Serial.println("update verify failed (signature)");
    esp_ota_abort(handle);
    return InstallResult::VerifyFailed;
  }
  Serial.println("update verify ok");

  err = esp_ota_end(handle);
  tick();
  if (err == ESP_OK) err = esp_ota_set_boot_partition(target);
  if (err != ESP_OK) {
    Serial.printf("update flash failed (%s)\n", esp_err_to_name(err));
    return InstallResult::FlashFailed;
  }
  return InstallResult::Ok;
}
}  // namespace ota
