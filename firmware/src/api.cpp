#include "api.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>

#include "backoff.h"
#include "device_api.h"

extern const char isrgRootsPem[] asm("_binary_certs_isrg_roots_pem_start");

namespace api {
namespace {
constexpr int32_t kTimeoutMs = 10000;
constexpr unsigned long kHandshakeTimeoutS = 10;

NetworkClientSecure secureClient;
NetworkClient plainClient;

struct Collected {
  RawResponse raw;
  std::optional<uint32_t> settingsVersion;
  bool firmwarePending;
};

Collected send(const char* method, const std::string& path, const std::string* json,
               const std::string& token) {
  String url = String(SERVER_URL) + path.c_str();
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(kTimeoutMs);
  http.setTimeout(kTimeoutMs);

  bool started;
  if (url.startsWith("https://")) {
    secureClient.setCACert(isrgRootsPem);
    secureClient.setHandshakeTimeout(kHandshakeTimeoutS);
    started = http.begin(secureClient, url);
  } else {
    started = http.begin(plainClient, url);
  }
  if (!started) return {{-1, std::nullopt, {}}, std::nullopt, false};

  const char* headers[] = {"Retry-After", "X-Settings-Version", "X-Firmware-Update"};
  http.collectHeaders(headers, 3);
  if (json != nullptr) http.addHeader("Content-Type", "application/json");
  if (!token.empty()) http.addHeader("Authorization", String("Bearer ") + token.c_str());

  int status = json != nullptr
                   ? http.sendRequest(method, reinterpret_cast<uint8_t*>(const_cast<char*>(json->data())),
                                      json->size())
                   : http.sendRequest(method);
  Collected out{{status, parseRetryAfter(http.header("Retry-After").c_str()), {}},
                parseHeaderUint(http.header("X-Settings-Version").c_str()),
                http.header("X-Firmware-Update") == "pending"};
  if (status == 200) out.raw.body = http.getString().c_str();
  http.end();
  return out;
}

RawResponse post(const std::string& path, const std::string& json, const std::string& token) {
  return send("POST", path, &json, token).raw;
}

RawResponse get(const std::string& path, const std::string& token) {
  return send("GET", path, nullptr, token).raw;
}
}  // namespace

Response postCheckIn(const std::string& json, const std::string& token) {
  Collected collected = send("POST", "/api/v1/device/ping", &json, token);
  return {collected.raw.status, collected.raw.retryAfterS, collected.settingsVersion,
          collected.firmwarePending};
}

ClaimResponse claim(const std::string& pairingCode) {
  JsonDocument doc;
  doc["pairing_code"] = pairingCode;
  doc["fw"] = FW_VERSION;
  std::string body;
  serializeJson(doc, body);
  RawResponse raw = post("/api/v1/device/claim", body, "");
  return {raw.status, raw.status == 200 ? parseClaimResponse(raw.body.c_str()) : std::nullopt};
}

RawResponse getSettings(const std::string& token) { return get("/api/v1/device/settings", token); }

RawResponse postSettingsApplied(uint32_t version, const std::string& token) {
  return post("/api/v1/device/settings/applied", buildAppliedJson(version), token);
}

RawResponse getPendingUpdate(const std::string& token) {
  return get("/api/v1/device/updates/pending", token);
}

RawResponse postUpdateStart(const std::string& attemptId, const std::string& json,
                            const std::string& token) {
  return post("/api/v1/device/updates/" + attemptId + "/start", json, token);
}

RawResponse postUpdateResult(const std::string& attemptId, const std::string& json,
                             const std::string& token) {
  return post("/api/v1/device/updates/" + attemptId + "/result", json, token);
}
}  // namespace api
