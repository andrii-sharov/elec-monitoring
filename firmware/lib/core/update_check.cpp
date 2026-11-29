#include "update_check.h"

#include <algorithm>

namespace {
constexpr uint64_t kIntervalMs = 55ULL * 60 * 1000;
constexpr uint64_t kJitterSpanMs = 10ULL * 60 * 1000;
constexpr uint32_t kFailureBaseMs = 60000;
constexpr uint32_t kFailureCapMs = 3600000;
}  // namespace

UpdateCheckSchedule::UpdateCheckSchedule(Random& random)
    : random_(random), backoff_(kFailureBaseMs, kFailureCapMs, random) {}

void UpdateCheckSchedule::onContact(uint64_t nowMs) {
  armed_ = true;
  dueAtMs_ = nowMs;
}

void UpdateCheckSchedule::onTrigger(uint64_t nowMs) {
  armed_ = true;
  dueAtMs_ = backingOff_ ? std::max(nowMs, dueAtMs_) : nowMs;
}

void UpdateCheckSchedule::onResult(bool ok, uint64_t nowMs) {
  armed_ = true;
  backingOff_ = !ok;
  if (ok) {
    backoff_.reset();
    dueAtMs_ = nowMs + kIntervalMs + (random_.next() * kJitterSpanMs) / UINT32_MAX;
    return;
  }
  dueAtMs_ = nowMs + backoff_.nextDelayMs(std::nullopt);
}

bool UpdateCheckSchedule::due(uint64_t nowMs) const { return armed_ && nowMs >= dueAtMs_; }
