#include "device_api.h"

#include <ArduinoJson.h>

#include <cstring>

namespace {
constexpr uint32_t kMaxImageSize = 0x1E0000;
constexpr size_t kMinSignatureBytes = 8;
constexpr size_t kMaxSignatureBytes = 72;

int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

bool decodeVector(const char* hex, std::vector<uint8_t>& out) {
  if (hex == nullptr) return false;
  size_t length = strlen(hex);
  if (length % 2 != 0) return false;
  size_t bytes = length / 2;
  if (bytes < kMinSignatureBytes || bytes > kMaxSignatureBytes) return false;
  out.resize(bytes);
  return hexDecode(hex, out.data(), bytes);
}

std::string serialize(const JsonDocument& doc) {
  std::string out;
  serializeJson(doc, out);
  return out;
}
}  // namespace

std::optional<DeviceSettings> parseSettingsResponse(const char* json) {
  if (json == nullptr) return std::nullopt;
  JsonDocument doc;
  if (deserializeJson(doc, json)) return std::nullopt;
  if (!doc["version"].is<uint32_t>() || !doc["ping_interval_s"].is<uint32_t>()) {
    return std::nullopt;
  }
  return clampSettings({doc["version"], doc["ping_interval_s"]});
}

std::optional<PendingUpdate> parsePendingUpdate(const char* json) {
  if (json == nullptr) return std::nullopt;
  JsonDocument doc;
  if (deserializeJson(doc, json)) return std::nullopt;

  const char* attemptId = doc["attempt_id"];
  const char* version = doc["version"];
  const char* url = doc["url"];
  const char* sha = doc["sha256"];
  const char* signature = doc["signature"];
  if (attemptId == nullptr || *attemptId == '\0') return std::nullopt;
  if (version == nullptr || *version == '\0') return std::nullopt;
  if (url == nullptr || *url == '\0') return std::nullopt;
  if (!doc["size"].is<uint32_t>()) return std::nullopt;
  uint32_t size = doc["size"];
  if (size == 0 || size > kMaxImageSize) return std::nullopt;

  PendingUpdate update{attemptId, version, url, size, {}, {}};
  if (sha == nullptr || strlen(sha) != 64 || !hexDecode(sha, update.sha256.data(), 32)) {
    return std::nullopt;
  }
  if (!decodeVector(signature, update.signature)) return std::nullopt;
  return update;
}

bool startConfirmed(const char* json, const std::string& attemptId) {
  if (json == nullptr) return false;
  JsonDocument doc;
  if (deserializeJson(doc, json)) return false;
  const char* id = doc["attempt_id"];
  return id != nullptr && attemptId == id;
}

std::optional<uint32_t> parseHeaderUint(const char* header) {
  if (header == nullptr || *header == '\0') return std::nullopt;
  uint64_t value = 0;
  for (const char* p = header; *p; p++) {
    if (*p < '0' || *p > '9') return std::nullopt;
    value = value * 10 + static_cast<uint64_t>(*p - '0');
    if (value > UINT32_MAX) return std::nullopt;
  }
  return static_cast<uint32_t>(value);
}

bool hexDecode(const char* hex, uint8_t* out, size_t len) {
  if (hex == nullptr || strlen(hex) != len * 2) return false;
  for (size_t i = 0; i < len; i++) {
    int high = hexValue(hex[i * 2]);
    int low = hexValue(hex[i * 2 + 1]);
    if (high < 0 || low < 0) return false;
    out[i] = static_cast<uint8_t>(high << 4 | low);
  }
  return true;
}

std::string buildAppliedJson(uint32_t version) {
  JsonDocument doc;
  doc["version"] = version;
  return serialize(doc);
}

std::string buildStartJson(const std::string& version, const std::string& bootId) {
  JsonDocument doc;
  doc["version"] = version;
  doc["boot_id"] = bootId;
  return serialize(doc);
}

std::string buildResultJson(UpdateOutcome outcome, const std::string& runningVersion,
                            const std::string& bootId, ResetReason resetReason) {
  JsonDocument doc;
  doc["outcome"] = outcomeName(outcome);
  doc["running_version"] = runningVersion;
  doc["boot_id"] = bootId;
  doc["reset_reason"] = resetReasonName(resetReason);
  return serialize(doc);
}

const char* outcomeName(UpdateOutcome outcome) {
  switch (outcome) {
    case UpdateOutcome::Succeeded:
      return "SUCCEEDED";
    case UpdateOutcome::Failed:
      return "FAILED";
    case UpdateOutcome::RolledBack:
      return "ROLLED_BACK";
  }
  return "FAILED";
}
