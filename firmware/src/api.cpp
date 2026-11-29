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

constexpr size_t kMaxBodyBytes = 2048;

NetworkClientSecure secureClient;
NetworkClient plainClient;

class CappedSink : public Stream {
 public:
  explicit CappedSink(std::string& out) : out_(out) {}
  size_t write(uint8_t byte) override { return write(&byte, 1); }
  size_t write(const uint8_t* data, size_t size) override {
    if (out_.size() + size > kMaxBodyBytes) {
      overflowed_ = true;
      setWriteError();
      return 0;
    }
    out_.append(reinterpret_cast<const char*>(data), size);
    return size;
  }
  int available() override { return 0; }
  int read() override { return -1; }
  int peek() override { return -1; }
  bool overflowed() const { return overflowed_; }

 private:
  std::string& out_;
  bool overflowed_ = false;
};

struct Collected {
  RawResponse raw;
  std::optional<uint32_t> settingsVersion;
  bool firmwarePending;
};

bool begin(HTTPClient& http, const String& url) {
  http.setReuse(false);
  http.setConnectTimeout(kTimeoutMs);
  http.setTimeout(kTimeoutMs);
  if (url.startsWith("https://")) {
    secureClient.setCACert(isrgRootsPem);
    secureClient.setHandshakeTimeout(kHandshakeTimeoutS);
    return http.begin(secureClient, url);
  }
  return http.begin(plainClient, url);
}

void authorize(HTTPClient& http, const std::string& token) {
  if (!token.empty()) http.addHeader("Authorization", String("Bearer ") + token.c_str());
}

int readBody(HTTPClient& http, std::string& body) {
  int size = http.getSize();
  if (size > static_cast<int>(kMaxBodyBytes)) return HTTPC_ERROR_TOO_LESS_RAM;
  CappedSink sink(body);
  int written = http.writeToStream(&sink);
  if (sink.overflowed()) return HTTPC_ERROR_TOO_LESS_RAM;
  if (written < 0) return written;
  return 0;
}

Collected send(const char* method, const std::string& path, const std::string* json,
               const std::string& token) {
  HTTPClient http;
  if (!begin(http, String(SERVER_URL) + path.c_str())) {
    return {{-1, std::nullopt, {}}, std::nullopt, false};
  }

  const char* headers[] = {"Retry-After", "X-Settings-Version", "X-Firmware-Update"};
  http.collectHeaders(headers, 3);
  if (json != nullptr) http.addHeader("Content-Type", "application/json");
  authorize(http, token);

  int status = json != nullptr
                   ? http.sendRequest(method, reinterpret_cast<uint8_t*>(const_cast<char*>(json->data())),
                                      json->size())
                   : http.sendRequest(method);
  Collected out{{status, parseRetryAfter(http.header("Retry-After").c_str()), {}},
                parseHeaderUint(http.header("X-Settings-Version").c_str()),
                http.header("X-Firmware-Update") == "pending"};
  if (status == 200) {
    int error = readBody(http, out.raw.body);
    if (error < 0) {
      out.raw.status = error;
      out.raw.body.clear();
    }
  }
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

int openStream(HTTPClient& http, const std::string& url, const std::string& token,
               uint32_t rangeStart) {
  if (!begin(http, url.c_str())) return HTTPC_ERROR_CONNECTION_REFUSED;
  const char* headers[] = {"Content-Range"};
  http.collectHeaders(headers, 1);
  authorize(http, token);
  if (rangeStart > 0) http.addHeader("Range", String("bytes=") + rangeStart + "-");
  return http.GET();
}

RawResponse postUpdateResult(const std::string& attemptId, const std::string& json,
                             const std::string& token) {
  return post("/api/v1/device/updates/" + attemptId + "/result", json, token);
}
}  // namespace api
