#include "ota_record.h"

namespace {
OtaResume report(const OtaRecord& saved, UpdateOutcome outcome) {
  return {OtaBootAction::Report,
          {OtaStage::Result, saved.attemptId, saved.targetVersion, outcome}};
}

ReportAck ackFor(int httpStatus) {
  bool done = (httpStatus >= 200 && httpStatus < 300) ||
              (httpStatus >= 400 && httpStatus < 500 && httpStatus != 429);
  return done ? ReportAck::Done : ReportAck::Retry;
}
}  // namespace

OtaResume resumeAfterBoot(const OtaRecord& saved, const std::string& runningVersion,
                          bool pendingVerify) {
  switch (saved.stage) {
    case OtaStage::None:
      return {OtaBootAction::None, saved};
    case OtaStage::Starting:
    case OtaStage::Installing:
      if (pendingVerify && runningVersion == saved.targetVersion) {
        OtaRecord record = saved;
        record.stage = OtaStage::Rebooting;
        record.outcome = UpdateOutcome::Succeeded;
        return {OtaBootAction::SelfCheck, record};
      }
      return report(saved, UpdateOutcome::Failed);
    case OtaStage::Rebooting:
      if (runningVersion != saved.targetVersion) return report(saved, UpdateOutcome::RolledBack);
      if (pendingVerify) {
        OtaRecord record = saved;
        record.outcome = UpdateOutcome::Succeeded;
        return {OtaBootAction::SelfCheck, record};
      }
      return report(saved, UpdateOutcome::Succeeded);
    case OtaStage::Result:
      return report(saved, saved.outcome);
  }
  return {OtaBootAction::None, saved};
}

ReportAck reportAckFor(int httpStatus) { return ackFor(httpStatus); }

ReportAck startAckFor(int httpStatus) { return ackFor(httpStatus); }
