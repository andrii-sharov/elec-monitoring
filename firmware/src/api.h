#pragma once
#include <optional>
#include <string>

#include "device_api.h"
#include "settings.h"

namespace api {
struct Response {
  int status;
  std::optional<uint32_t> retryAfterS;
  std::optional<uint32_t> settingsVersion;
  bool firmwarePending;
};

struct RawResponse {
  int status;
  std::optional<uint32_t> retryAfterS;
  std::string body;
};

struct ClaimResponse {
  int status;
  std::optional<ClaimResult> result;
};

Response postCheckIn(const std::string& json, const std::string& token);
ClaimResponse claim(const std::string& pairingCode);
RawResponse getSettings(const std::string& token);
RawResponse postSettingsApplied(uint32_t version, const std::string& token);
RawResponse getPendingUpdate(const std::string& token);
RawResponse postUpdateStart(const std::string& attemptId, const std::string& json,
                            const std::string& token);
RawResponse postUpdateResult(const std::string& attemptId, const std::string& json,
                             const std::string& token);
}  // namespace api
