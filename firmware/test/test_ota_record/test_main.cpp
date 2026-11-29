#include <unity.h>

#include "ota_record.h"

namespace {
OtaRecord record(OtaStage stage, UpdateOutcome outcome = UpdateOutcome::Succeeded) {
  return OtaRecord{stage, "attempt-1", "1.2.0", outcome};
}
}  // namespace

void test_no_record_does_nothing() {
  OtaResume resume = resumeAfterBoot(record(OtaStage::None), "1.1.0", false);
  TEST_ASSERT_EQUAL(OtaBootAction::None, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::None, resume.record.stage);
}

void test_resume_mid_download_reports_failed() {
  for (OtaStage stage : {OtaStage::Starting, OtaStage::Installing}) {
    OtaResume resume = resumeAfterBoot(record(stage), "1.1.0", false);
    TEST_ASSERT_EQUAL(OtaBootAction::Report, resume.action);
    TEST_ASSERT_EQUAL(OtaStage::Result, resume.record.stage);
    TEST_ASSERT_EQUAL(UpdateOutcome::Failed, resume.record.outcome);
    TEST_ASSERT_EQUAL_STRING("attempt-1", resume.record.attemptId.c_str());
    TEST_ASSERT_EQUAL_STRING("1.2.0", resume.record.targetVersion.c_str());
  }
}

void test_rebooted_into_target_pending_self_checks() {
  OtaResume resume = resumeAfterBoot(record(OtaStage::Rebooting), "1.2.0", true);
  TEST_ASSERT_EQUAL(OtaBootAction::SelfCheck, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::Rebooting, resume.record.stage);
  TEST_ASSERT_EQUAL(UpdateOutcome::Succeeded, resume.record.outcome);
  TEST_ASSERT_EQUAL_STRING("attempt-1", resume.record.attemptId.c_str());
}

void test_new_image_before_rebooting_stage_self_checks() {
  for (OtaStage stage : {OtaStage::Starting, OtaStage::Installing}) {
    OtaResume resume = resumeAfterBoot(record(stage), "1.2.0", true);
    TEST_ASSERT_EQUAL(OtaBootAction::SelfCheck, resume.action);
    TEST_ASSERT_EQUAL(OtaStage::Rebooting, resume.record.stage);
    TEST_ASSERT_EQUAL(UpdateOutcome::Succeeded, resume.record.outcome);
    TEST_ASSERT_EQUAL_STRING("attempt-1", resume.record.attemptId.c_str());
  }
}

void test_rebooted_into_old_while_pending_reports_rolled_back() {
  OtaResume resume = resumeAfterBoot(record(OtaStage::Rebooting), "1.1.0", true);
  TEST_ASSERT_EQUAL(OtaBootAction::Report, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::Result, resume.record.stage);
  TEST_ASSERT_EQUAL(UpdateOutcome::RolledBack, resume.record.outcome);
}

void test_rebooted_into_target_not_pending_reports_succeeded() {
  OtaResume resume = resumeAfterBoot(record(OtaStage::Rebooting), "1.2.0", false);
  TEST_ASSERT_EQUAL(OtaBootAction::Report, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::Result, resume.record.stage);
  TEST_ASSERT_EQUAL(UpdateOutcome::Succeeded, resume.record.outcome);
}

void test_rebooted_into_old_reports_rolled_back() {
  OtaResume resume = resumeAfterBoot(record(OtaStage::Rebooting), "1.1.0", false);
  TEST_ASSERT_EQUAL(OtaBootAction::Report, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::Result, resume.record.stage);
  TEST_ASSERT_EQUAL(UpdateOutcome::RolledBack, resume.record.outcome);
  TEST_ASSERT_EQUAL_STRING("1.2.0", resume.record.targetVersion.c_str());
}

void test_result_is_resent() {
  OtaResume resume =
      resumeAfterBoot(record(OtaStage::Result, UpdateOutcome::RolledBack), "1.1.0", false);
  TEST_ASSERT_EQUAL(OtaBootAction::Report, resume.action);
  TEST_ASSERT_EQUAL(OtaStage::Result, resume.record.stage);
  TEST_ASSERT_EQUAL(UpdateOutcome::RolledBack, resume.record.outcome);
  TEST_ASSERT_EQUAL_STRING("attempt-1", resume.record.attemptId.c_str());
}

void test_start_conflict_clears_record() {
  TEST_ASSERT_EQUAL(ReportAck::Done, startAckFor(409));
  TEST_ASSERT_EQUAL(ReportAck::Done, startAckFor(410));
  TEST_ASSERT_EQUAL(ReportAck::Done, startAckFor(200));
  TEST_ASSERT_EQUAL(ReportAck::Retry, startAckFor(429));
  TEST_ASSERT_EQUAL(ReportAck::Retry, startAckFor(503));
  TEST_ASSERT_EQUAL(ReportAck::Retry, startAckFor(-1));
}

void test_report_ack() {
  TEST_ASSERT_EQUAL(ReportAck::Done, reportAckFor(204));
  TEST_ASSERT_EQUAL(ReportAck::Done, reportAckFor(404));
  TEST_ASSERT_EQUAL(ReportAck::Retry, reportAckFor(429));
  TEST_ASSERT_EQUAL(ReportAck::Retry, reportAckFor(503));
  TEST_ASSERT_EQUAL(ReportAck::Retry, reportAckFor(-1));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_no_record_does_nothing);
  RUN_TEST(test_resume_mid_download_reports_failed);
  RUN_TEST(test_rebooted_into_target_pending_self_checks);
  RUN_TEST(test_new_image_before_rebooting_stage_self_checks);
  RUN_TEST(test_rebooted_into_old_while_pending_reports_rolled_back);
  RUN_TEST(test_rebooted_into_target_not_pending_reports_succeeded);
  RUN_TEST(test_rebooted_into_old_reports_rolled_back);
  RUN_TEST(test_result_is_resent);
  RUN_TEST(test_start_conflict_clears_record);
  RUN_TEST(test_report_ack);
  return UNITY_END();
}
