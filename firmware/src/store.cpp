#include "store.h"

#include <Preferences.h>

namespace store {
namespace {
constexpr const char* kNamespace = "elec";
constexpr uint32_t kDefaultPingS = 20;

OtaRecord noOta() { return {OtaStage::None, {}, {}, UpdateOutcome::Failed}; }

bool validStage(uint8_t stage) { return stage <= static_cast<uint8_t>(OtaStage::Result); }

bool validOutcome(uint8_t outcome) {
  return outcome >= static_cast<uint8_t>(UpdateOutcome::Succeeded) &&
         outcome <= static_cast<uint8_t>(UpdateOutcome::RolledBack);
}
}  // namespace

StoredConfig load() {
  StoredConfig config{{}, {}, {}, {}, {0, kDefaultPingS}};
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) return config;
  config.ssid = prefs.getString("ssid", "").c_str();
  config.password = prefs.getString("pass", "").c_str();
  config.token = prefs.getString("token", "").c_str();
  config.deviceId = prefs.getString("dev_id", "").c_str();
  config.settings = clampSettings({prefs.getUInt("set_ver", 0), prefs.getUInt("ping_s", kDefaultPingS)});
  prefs.end();
  return config;
}

void saveSetup(const SetupForm& form, const std::optional<ClaimResult>& claim) {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.putString("ssid", form.ssid.c_str());
  prefs.putString("pass", form.password.c_str());
  if (claim) {
    prefs.putString("token", claim->token.c_str());
    prefs.putString("dev_id", claim->deviceId.c_str());
    prefs.putUInt("set_ver", claim->settings.version);
    prefs.putUInt("ping_s", claim->settings.pingIntervalS);
  }
  prefs.end();
}

void saveSettings(const DeviceSettings& settings) {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.putUInt("set_ver", settings.version);
  prefs.putUInt("ping_s", settings.pingIntervalS);
  prefs.end();
}

OtaRecord loadOta() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) return noOta();
  uint8_t stage = prefs.getUChar("ota_stage", 0);
  OtaRecord record = noOta();
  if (stage != 0 && validStage(stage)) {
    uint8_t outcome = prefs.getUChar("ota_out", 0);
    record = {static_cast<OtaStage>(stage), prefs.getString("ota_id", "").c_str(),
              prefs.getString("ota_ver", "").c_str(),
              validOutcome(outcome) ? static_cast<UpdateOutcome>(outcome) : UpdateOutcome::Failed};
    if (record.attemptId.empty() || record.targetVersion.empty()) record = noOta();
  }
  prefs.end();
  return record;
}

void saveOta(const OtaRecord& record) {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.putString("ota_id", record.attemptId.c_str());
  prefs.putString("ota_ver", record.targetVersion.c_str());
  prefs.putUChar("ota_out", static_cast<uint8_t>(record.outcome));
  prefs.putUChar("ota_stage", static_cast<uint8_t>(record.stage));
  prefs.end();
}

void clearOta() {
  Preferences prefs;
  prefs.begin(kNamespace, false);
  prefs.remove("ota_stage");
  prefs.remove("ota_id");
  prefs.remove("ota_ver");
  prefs.remove("ota_out");
  prefs.end();
}
}  // namespace store
