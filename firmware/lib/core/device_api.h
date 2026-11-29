#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "reset_reason.h"
#include "settings.h"

enum class UpdateOutcome : uint8_t { Succeeded = 1, Failed = 2, RolledBack = 3 };

struct PendingUpdate {
  std::string attemptId;
  std::string version;
  std::string url;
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
                            const std::string& bootId, ResetReason resetReason);
const char* outcomeName(UpdateOutcome outcome);
