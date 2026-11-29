#pragma once
#include <cstdint>
#include <string>

#include "device_api.h"

enum class OtaStage : uint8_t { None = 0, Starting = 1, Installing = 2, Rebooting = 3, Result = 4 };

struct OtaRecord {
  OtaStage stage;
  std::string attemptId;
  std::string targetVersion;
  UpdateOutcome outcome;
};

enum class OtaBootAction { None, SelfCheck, Report };

struct OtaResume {
  OtaBootAction action;
  OtaRecord record;
};

OtaResume resumeAfterBoot(const OtaRecord& saved, const std::string& runningVersion,
                          bool pendingVerify);

enum class ReportAck { Done, Retry };

ReportAck reportAckFor(int httpStatus);
ReportAck startAckFor(int httpStatus);
