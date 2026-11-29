#include <unity.h>

#include "device_api.h"

namespace {
const std::string kSha(64, 'a');
std::string kSig = std::string(140, 'b');

std::string pending(const std::string& attemptId, const std::string& size, const std::string& sha,
                    const std::string& sig) {
  std::string json = "{";
  if (!attemptId.empty()) json += R"("attempt_id":")" + attemptId + R"(",)";
  json += R"("version":"2.1.0","url":"https://x/fw.bin","size":)" + size + R"(,"sha256":")" + sha +
          R"(","signature":")" + sig + R"("})";
  return json;
}
}  // namespace

void test_parses_settings() {
  auto s = parseSettingsResponse(R"({"version":3,"ping_interval_s":10})");
  TEST_ASSERT_TRUE(s.has_value());
  TEST_ASSERT_EQUAL_UINT32(3, s->version);
  TEST_ASSERT_EQUAL_UINT32(10, s->pingIntervalS);
}

void test_settings_interval_is_clamped() {
  auto s = parseSettingsResponse(R"({"version":3,"ping_interval_s":2})");
  TEST_ASSERT_TRUE(s.has_value());
  TEST_ASSERT_EQUAL_UINT32(20, s->pingIntervalS);
}

void test_settings_missing_field() {
  TEST_ASSERT_FALSE(parseSettingsResponse(R"({"version":3})").has_value());
  TEST_ASSERT_FALSE(parseSettingsResponse(R"({"ping_interval_s":30})").has_value());
  TEST_ASSERT_FALSE(parseSettingsResponse("nope").has_value());
  TEST_ASSERT_FALSE(parseSettingsResponse(nullptr).has_value());
}

void test_parses_pending_update() {
  auto u = parsePendingUpdate(pending("a1", "1000", kSha, kSig).c_str());
  TEST_ASSERT_TRUE(u.has_value());
  TEST_ASSERT_EQUAL_STRING("a1", u->attemptId.c_str());
  TEST_ASSERT_EQUAL_STRING("2.1.0", u->version.c_str());
  TEST_ASSERT_EQUAL_STRING("https://x/fw.bin", u->url.c_str());
  TEST_ASSERT_EQUAL_UINT32(1000, u->size);
  TEST_ASSERT_EQUAL_UINT8(0xaa, u->sha256[0]);
  TEST_ASSERT_EQUAL_UINT8(0xaa, u->sha256[31]);
  TEST_ASSERT_EQUAL_size_t(70, u->signature.size());
  TEST_ASSERT_EQUAL_UINT8(0xbb, u->signature[69]);
}

void test_pending_update_needs_url() {
  std::string base = pending("a1", "1000", kSha, kSig);
  std::string noUrl = base;
  noUrl.replace(noUrl.find(R"("url":"https://x/fw.bin",)"), 25, "");
  TEST_ASSERT_FALSE(parsePendingUpdate(noUrl.c_str()));
  std::string emptyUrl = base;
  emptyUrl.replace(emptyUrl.find("https://x/fw.bin"), 16, "");
  TEST_ASSERT_FALSE(parsePendingUpdate(emptyUrl.c_str()));
}

void test_pending_update_rejects_bad_input() {
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("a1", "1000", kSha, std::string(139, 'b')).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("a1", "1000", kSha, std::string(140, 'z')).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("a1", "1000", std::string(63, 'a'), kSig).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("a1", "0", kSha, kSig).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("a1", "1966081", kSha, kSig).c_str()));
  TEST_ASSERT_TRUE(parsePendingUpdate(pending("a1", "1966080", kSha, kSig).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(pending("", "1000", kSha, kSig).c_str()));
  TEST_ASSERT_FALSE(parsePendingUpdate(nullptr));
}

void test_start_confirmed() {
  const char* json = R"({"attempt_id":"a1","window_ends_at":"2026-01-01T00:00:00Z"})";
  TEST_ASSERT_TRUE(startConfirmed(json, "a1"));
  TEST_ASSERT_FALSE(startConfirmed(json, "a2"));
  TEST_ASSERT_FALSE(startConfirmed("{}", "a1"));
  TEST_ASSERT_FALSE(startConfirmed(nullptr, "a1"));
}

void test_parse_header_uint() {
  TEST_ASSERT_EQUAL_UINT32(12, *parseHeaderUint("12"));
  TEST_ASSERT_FALSE(parseHeaderUint("").has_value());
  TEST_ASSERT_FALSE(parseHeaderUint("x").has_value());
  TEST_ASSERT_FALSE(parseHeaderUint("12x").has_value());
  TEST_ASSERT_FALSE(parseHeaderUint("99999999999").has_value());
  TEST_ASSERT_FALSE(parseHeaderUint(nullptr).has_value());
}

void test_hex_decode() {
  uint8_t out[2];
  TEST_ASSERT_TRUE(hexDecode("0aff", out, 2));
  TEST_ASSERT_EQUAL_UINT8(0x0a, out[0]);
  TEST_ASSERT_EQUAL_UINT8(0xff, out[1]);
  TEST_ASSERT_FALSE(hexDecode("0af", out, 2));
  TEST_ASSERT_FALSE(hexDecode("0aff00", out, 2));
  TEST_ASSERT_FALSE(hexDecode("0aFF", out, 2));
  TEST_ASSERT_FALSE(hexDecode("0agg", out, 2));
}

void test_builders() {
  TEST_ASSERT_EQUAL_STRING(R"({"version":3})", buildAppliedJson(3).c_str());
  TEST_ASSERT_EQUAL_STRING(R"({"version":"2.1.0","boot_id":"b1"})",
                           buildStartJson("2.1.0", "b1").c_str());
  TEST_ASSERT_EQUAL_STRING(
      R"({"outcome":"ROLLED_BACK","running_version":"2.1.0","boot_id":"b1","reset_reason":"POWER_ON"})",
      buildResultJson(UpdateOutcome::RolledBack, "2.1.0", "b1", ResetReason::PowerOn).c_str());
  TEST_ASSERT_EQUAL_STRING(
      R"({"outcome":"SUCCEEDED","running_version":"2.2.0","boot_id":"b2","reset_reason":"SOFTWARE"})",
      buildResultJson(UpdateOutcome::Succeeded, "2.2.0", "b2", ResetReason::Software).c_str());
  TEST_ASSERT_EQUAL_STRING("SUCCEEDED", outcomeName(UpdateOutcome::Succeeded));
  TEST_ASSERT_EQUAL_STRING("FAILED", outcomeName(UpdateOutcome::Failed));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_parses_settings);
  RUN_TEST(test_settings_interval_is_clamped);
  RUN_TEST(test_settings_missing_field);
  RUN_TEST(test_parses_pending_update);
  RUN_TEST(test_pending_update_needs_url);
  RUN_TEST(test_pending_update_rejects_bad_input);
  RUN_TEST(test_start_confirmed);
  RUN_TEST(test_parse_header_uint);
  RUN_TEST(test_hex_decode);
  RUN_TEST(test_builders);
  return UNITY_END();
}
