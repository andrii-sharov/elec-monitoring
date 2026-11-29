#include <unity.h>

#include "../support/fake_random.h"
#include "update_check.h"

namespace {
constexpr uint64_t kMinute = 60000;
}

void test_due_at_contact() {
  FixedRandom random(0);
  UpdateCheckSchedule schedule(random);
  TEST_ASSERT_FALSE(schedule.due(1000));
  schedule.onContact(1000);
  TEST_ASSERT_TRUE(schedule.due(1000));
}

void test_not_due_before_min_jitter_after_success() {
  FixedRandom random(0);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(true, 0);
  TEST_ASSERT_FALSE(schedule.due(54 * kMinute));
  TEST_ASSERT_TRUE(schedule.due(55 * kMinute));
}

void test_due_at_max_jitter_after_success() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(true, 0);
  TEST_ASSERT_FALSE(schedule.due(65 * kMinute - 1));
  TEST_ASSERT_TRUE(schedule.due(65 * kMinute));
}

void test_failure_backs_off_one_two_four_minutes() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  uint64_t now = 0;
  for (uint64_t minutes : {1, 2, 4}) {
    schedule.onResult(false, now);
    TEST_ASSERT_FALSE(schedule.due(now + minutes * kMinute - 1));
    TEST_ASSERT_TRUE(schedule.due(now + minutes * kMinute));
    now += minutes * kMinute;
  }
}

void test_success_resets_failure_backoff() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(false, 0);
  schedule.onResult(false, 0);
  schedule.onResult(true, 0);
  schedule.onResult(false, 0);
  TEST_ASSERT_TRUE(schedule.due(kMinute));
  TEST_ASSERT_FALSE(schedule.due(kMinute - 1));
}

void test_trigger_makes_due_immediately() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(true, 0);
  TEST_ASSERT_FALSE(schedule.due(10 * kMinute));
  schedule.onTrigger(10 * kMinute);
  TEST_ASSERT_TRUE(schedule.due(10 * kMinute));
}

void test_trigger_waits_for_failure_backoff() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(false, 0);
  schedule.onTrigger(5000);
  TEST_ASSERT_FALSE(schedule.due(kMinute - 1));
  TEST_ASSERT_TRUE(schedule.due(kMinute));
  schedule.onTrigger(2 * kMinute);
  TEST_ASSERT_TRUE(schedule.due(2 * kMinute));
}

void test_trigger_after_failure_then_success_is_immediate() {
  FixedRandom random(0xffffffff);
  UpdateCheckSchedule schedule(random);
  schedule.onContact(0);
  schedule.onResult(false, 0);
  schedule.onResult(true, kMinute);
  schedule.onTrigger(kMinute + 5000);
  TEST_ASSERT_TRUE(schedule.due(kMinute + 5000));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_due_at_contact);
  RUN_TEST(test_not_due_before_min_jitter_after_success);
  RUN_TEST(test_due_at_max_jitter_after_success);
  RUN_TEST(test_failure_backs_off_one_two_four_minutes);
  RUN_TEST(test_success_resets_failure_backoff);
  RUN_TEST(test_trigger_makes_due_immediately);
  RUN_TEST(test_trigger_waits_for_failure_backoff);
  RUN_TEST(test_trigger_after_failure_then_success_is_immediate);
  return UNITY_END();
}
