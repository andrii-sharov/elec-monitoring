#include <Arduino.h>
#include <ArduinoJson.h>
#include <esp_ota_ops.h>
#include <esp_random.h>
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>

#include <optional>

#include "api.h"
#include "button.h"
#include "checkin_client.h"
#include "clock.h"
#include "device_api.h"
#include "led.h"
#include "net.h"
#include "ota.h"
#include "ota_record.h"
#include "portal.h"
#include "reset_reason.h"
#include "setup.h"
#include "store.h"
#include "update_check.h"
#include "uuid.h"

extern const char otaKeyPem[] asm("_binary_keys_ota_signing_pub_pem_start");

namespace {
constexpr uint32_t kWatchdogMs = 60000;
constexpr uint64_t kHeldLedMs = 1000;
constexpr uint64_t kHeapLogMs = 600000;
constexpr uint32_t kLoopDelayMs = 20;
constexpr uint32_t kReportBaseMs = 2000;
constexpr uint32_t kReportCapMs = 60000;
constexpr uint64_t kSelfCheckMs = 180000;

struct EspRandom : Random {
  uint32_t next() override { return esp_random(); }
};

EspRandom espRandom;
StoredConfig config;
WifiLog wifiLog;
std::optional<BootSession> session;
std::optional<CheckInScheduler> scheduler;
std::optional<CheckInClient> client;
std::optional<uint32_t> settingsWanted;
UpdateCheckSchedule updateCheck(espRandom);
Backoff reportBackoff(kReportBaseMs, kReportCapMs, espRandom);
OtaRecord otaRecord{OtaStage::None, {}, {}, UpdateOutcome::Failed};
bool selfCheck = false;
uint64_t reportAtMs = 0;
std::optional<PendingUpdate> offered;
bool setupMode = false;
uint64_t lastHeapLogMs = 0;

String otaKeyFingerprint() {
  mbedtls_pk_context pk;
  mbedtls_pk_init(&pk);
  String out = "invalid";
  if (mbedtls_pk_parse_public_key(&pk, reinterpret_cast<const unsigned char*>(otaKeyPem),
                                  strlen(otaKeyPem) + 1) == 0) {
    unsigned char der[200];
    int len = mbedtls_pk_write_pubkey_der(&pk, der, sizeof(der));
    if (len > 0) {
      unsigned char hash[32];
      mbedtls_sha256(der + sizeof(der) - len, len, hash, 0);
      char hex[17];
      for (int i = 0; i < 8; i++) snprintf(hex + i * 2, 3, "%02x", hash[i]);
      out = hex;
    }
  }
  mbedtls_pk_free(&pk);
  return out;
}

void startWatchdog() {
  esp_task_wdt_config_t wdt = {
      .timeout_ms = kWatchdogMs,
      .idle_core_mask = 0,
      .trigger_panic = true,
  };
  if (esp_task_wdt_reconfigure(&wdt) != ESP_OK) esp_task_wdt_init(&wdt);
  esp_task_wdt_add(nullptr);
}

void enterSetup(SetupReason reason, uint64_t nowMs) {
  setupMode = true;
  wifiLog.setPlanned(true);
  portal::begin(config, reason, nowMs);
}

void logCheckIn(const PreparedCheckIn& sent, const api::Response& response,
                CheckInOutcome outcome) {
  const char* type = sent.type == CheckInType::Boot ? "BOOT" : "PING";
  if (outcome == CheckInOutcome::Accepted) {
    if (sent.type == CheckInType::Boot) {
      Serial.printf("%s -> %d\n", type, response.status);
    } else {
      Serial.printf("%s -> %d (seq %u, events %u)\n", type, response.status,
                    static_cast<unsigned>(sent.seq), static_cast<unsigned>(sent.eventIds.size()));
    }
  } else if (outcome == CheckInOutcome::Unauthorized) {
    Serial.printf("%s -> %d, token rejected\n", type, response.status);
  } else {
    uint64_t waitMs = scheduler->nextAtMs() - devclock::nowMs();
    Serial.printf("%s -> %d, retry in %u s\n", type, response.status,
                  static_cast<unsigned>((waitMs + 999) / 1000));
  }
}

void armSettingsSync(const api::Response& response) {
  if (response.settingsVersion && *response.settingsVersion != config.settings.version) {
    settingsWanted = response.settingsVersion;
  } else {
    settingsWanted.reset();
  }
}

void syncSettings() {
  settingsWanted.reset();
  esp_task_wdt_reset();
  api::RawResponse fetched = api::getSettings(config.token);
  std::optional<DeviceSettings> settings;
  if (fetched.status == 200) settings = parseSettingsResponse(fetched.body.c_str());
  if (!settings) {
    Serial.printf("settings fetch -> %d\n", fetched.status);
    return;
  }
  config.settings = *settings;
  scheduler->setInterval(settings->pingIntervalS);
  store::saveSettings(*settings);
  Serial.printf("settings v%u applied (ping %u s)\n", static_cast<unsigned>(settings->version),
                static_cast<unsigned>(settings->pingIntervalS));
  esp_task_wdt_reset();
  api::RawResponse acked = api::postSettingsApplied(settings->version, config.token);
  if (acked.status != 204) Serial.printf("settings applied -> %d\n", acked.status);
}

void pollNet(uint64_t nowMs) {
  uint32_t uptimeS = static_cast<uint32_t>(nowMs / 1000);
  for (const net::Event& event : net::poll(nowMs)) {
    switch (event.kind) {
      case net::EventKind::GotIp:
        wifiLog.onGotIp(uptimeS);
        break;
      case net::EventKind::Disconnected:
        wifiLog.onDisconnected(uptimeS, event.reason);
        break;
      case net::EventKind::LinkReady:
        scheduler->onLinkReady(nowMs);
        if (scheduler->bootAcknowledged()) updateCheck.onContact(nowMs);
        break;
      case net::EventKind::LinkLost:
        scheduler->onLinkLost(nowMs);
        settingsWanted.reset();
        offered.reset();
        break;
    }
  }
}

bool runCheckIn(uint64_t nowMs) {
  std::optional<PreparedCheckIn> prepared =
      client->prepare(nowMs, net::rssi(), config.settings.version);
  if (!prepared) return false;
  bool bootWasAcknowledged = scheduler->bootAcknowledged();
  api::Response response = api::postCheckIn(prepared->json, config.token);
  uint64_t doneMs = devclock::nowMs();
  CheckInOutcome outcome =
      client->complete(*prepared, response.status, response.retryAfterS, doneMs, net::wifiUp());
  logCheckIn(*prepared, response, outcome);
  if (!bootWasAcknowledged && scheduler->bootAcknowledged()) updateCheck.onContact(doneMs);
  if (outcome == CheckInOutcome::Accepted) {
    led::flash(doneMs);
    armSettingsSync(response);
    if (response.firmwarePending) updateCheck.onTrigger(doneMs);
  }
  if (outcome == CheckInOutcome::Unauthorized) enterSetup(SetupReason::TokenRejected, doneMs);
  return true;
}

bool otaOutstanding() { return otaRecord.stage != OtaStage::None; }

bool confirmImage(const char* step) {
  esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
  if (err != ESP_OK) Serial.printf("update %s confirm failed (%s)\n", step, esp_err_to_name(err));
  return err == ESP_OK;
}

void resumeOta() {
  const esp_partition_t* running = esp_ota_get_running_partition();
  esp_ota_img_states_t state;
  bool pendingVerify = running != nullptr &&
                       esp_ota_get_state_partition(running, &state) == ESP_OK &&
                       state == ESP_OTA_IMG_PENDING_VERIFY;
  OtaRecord saved = store::loadOta();
  OtaResume resume = resumeAfterBoot(saved, FW_VERSION, pendingVerify);
  if (pendingVerify && resume.action != OtaBootAction::SelfCheck) confirmImage("image");
  if (resume.action == OtaBootAction::None) return;
  otaRecord = resume.record;
  selfCheck = resume.action == OtaBootAction::SelfCheck;
  if (!selfCheck && saved.stage != OtaStage::Result) store::saveOta(otaRecord);
}

void finishOta() {
  store::clearOta();
  otaRecord = {OtaStage::None, {}, {}, UpdateOutcome::Failed};
  selfCheck = false;
  reportBackoff.reset();
}

void rollBack() {
  Serial.flush();
  esp_err_t err = esp_ota_mark_app_invalid_rollback_and_reboot();
  Serial.printf("update rollback failed (%s), keeping this image\n", esp_err_to_name(err));
  confirmImage("image");
  selfCheck = false;
  otaRecord.stage = OtaStage::Result;
  store::saveOta(otaRecord);
}

void reportOta() {
  esp_task_wdt_reset();
  api::RawResponse response = api::postUpdateResult(
      otaRecord.attemptId,
      buildResultJson(otaRecord.outcome, FW_VERSION, session->bootId(), session->reason()),
      config.token);
  esp_task_wdt_reset();
  Serial.printf("update result %s -> %d\n", outcomeName(otaRecord.outcome), response.status);
  if (reportAckFor(response.status) == ReportAck::Retry) {
    reportAtMs = devclock::nowMs() + reportBackoff.nextDelayMs(response.retryAfterS);
    return;
  }
  if (selfCheck) {
    if (response.status < 200 || response.status >= 300) {
      Serial.println("update self-check rejected, rolling back");
      rollBack();
      return;
    }
    if (!confirmImage("self-check")) {
      reportAtMs = devclock::nowMs() + reportBackoff.nextDelayMs(std::nullopt);
      return;
    }
    Serial.println("update self-check ok, image confirmed");
  }
  finishOta();
}

void checkForUpdate() {
  esp_task_wdt_reset();
  api::RawResponse response = api::getPendingUpdate(config.token);
  uint64_t doneMs = devclock::nowMs();
  std::optional<PendingUpdate> update;
  if (response.status == 200) update = parsePendingUpdate(response.body.c_str());
  if (!update) {
    Serial.printf("update check -> %d%s\n", response.status,
                  response.status == 200 ? ", malformed" : "");
    updateCheck.onResult(response.status == 204, doneMs);
    return;
  }
  Serial.printf("update %s offered (attempt %s)\n", update->version.c_str(),
                update->attemptId.c_str());
  if (otaOutstanding()) {
    updateCheck.onResult(true, doneMs);
    return;
  }
  offered = std::move(update);
}

std::string windowEnds(const std::string& body) {
  JsonDocument doc;
  if (deserializeJson(doc, body)) return "?";
  const char* ends = doc["window_ends_at"];
  return ends != nullptr ? ends : "?";
}

void installOffered() {
  PendingUpdate update = std::move(*offered);
  offered.reset();
  OtaRecord record{OtaStage::Starting, update.attemptId, update.version, UpdateOutcome::Failed};
  store::saveOta(record);

  esp_task_wdt_reset();
  api::RawResponse started = api::postUpdateStart(
      update.attemptId, buildStartJson(update.version, session->bootId()), config.token);
  esp_task_wdt_reset();
  if (started.status != 200 || !startConfirmed(started.body.c_str(), update.attemptId)) {
    Serial.printf("update start -> %d\n", started.status);
    store::clearOta();
    updateCheck.onResult(false, devclock::nowMs());
    return;
  }
  updateCheck.onResult(true, devclock::nowMs());
  Serial.printf("update start -> 200, window until %s\n", windowEnds(started.body).c_str());

  record.stage = OtaStage::Installing;
  store::saveOta(record);
  wifiLog.setPlanned(true);
  led::show(ledPatternFor({false, net::wifiUp(), false, true}), devclock::nowMs());
  InstallResult result = ota::install(update, config.token);
  if (result == InstallResult::Ok) {
    record.stage = OtaStage::Rebooting;
    store::saveOta(record);
    Serial.printf("update rebooting into %s\n", update.version.c_str());
    Serial.flush();
    esp_restart();
  }

  wifiLog.setPlanned(false);
  record.stage = OtaStage::Result;
  record.outcome = UpdateOutcome::Failed;
  store::saveOta(record);
  otaRecord = record;
  reportBackoff.reset();
  reportAtMs = devclock::nowMs();
}

void logHeap(uint64_t nowMs) {
  if (nowMs - lastHeapLogMs < kHeapLogMs) return;
  lastHeapLogMs = nowMs;
  Serial.printf("heap free %u min %u\n", static_cast<unsigned>(ESP.getFreeHeap()),
                static_cast<unsigned>(ESP.getMinFreeHeap()));
}
}  // namespace

extern "C" bool verifyRollbackLater() { return true; }

void setup() {
  Serial.begin(115200);
  led::begin();
  button::begin();
  startWatchdog();

  config = store::load();
  ResetReason reason = mapResetReason(esp_reset_reason());
  if (setupRequired(!config.ssid.empty(), !config.token.empty())) {
    Serial.printf("boot fw %s server %s reason %s ota key %s\n", FW_VERSION, SERVER_URL,
                  resetReasonName(reason), otaKeyFingerprint().c_str());
    enterSetup(SetupReason::NoConfig, devclock::nowMs());
    return;
  }

  net::beginStation(config.ssid, config.password);
  session.emplace(uuidV4(espRandom), reason, FW_VERSION);
  scheduler.emplace(config.settings.pingIntervalS, espRandom);
  client.emplace(*session, *scheduler, wifiLog);
  resumeOta();
  Serial.printf("boot fw %s server %s reason %s id %s ota key %s\n", FW_VERSION, SERVER_URL,
                resetReasonName(reason), session->bootId().c_str(), otaKeyFingerprint().c_str());
}

void loop() {
  esp_task_wdt_reset();
  uint64_t nowMs = devclock::nowMs();
  logHeap(nowMs);

  if (setupMode) {
    portal::loop(nowMs);
    delay(kLoopDelayMs);
    return;
  }

  if (button::heldLongEnough(nowMs)) {
    led::show(LedPattern::Held, nowMs);
    delay(kHeldLedMs);
    enterSetup(SetupReason::Button, devclock::nowMs());
    return;
  }

  pollNet(nowMs);
  if (selfCheck && nowMs >= kSelfCheckMs) {
    Serial.println("update self-check timed out, rolling back");
    rollBack();
  }

  bool linkReady = net::linkReady();
  if (otaOutstanding()) {
    if (linkReady && nowMs >= reportAtMs) reportOta();
  } else if (offered && linkReady) {
    installOffered();
  } else {
    bool requested = runCheckIn(nowMs);
    if (setupMode) return;
    if (!requested && linkReady && settingsWanted) {
      syncSettings();
    } else if (!requested && linkReady && scheduler->bootAcknowledged() &&
               updateCheck.due(nowMs)) {
      checkForUpdate();
    }
  }
  led::show(ledPatternFor({false, net::wifiUp(), scheduler->lastFailed(), false}), nowMs);
  delay(kLoopDelayMs);
}
