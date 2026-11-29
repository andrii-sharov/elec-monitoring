#pragma once
#include <cstdint>

#include "backoff.h"
#include "random.h"

class UpdateCheckSchedule {
 public:
  explicit UpdateCheckSchedule(Random& random);
  void onContact(uint64_t nowMs);
  void onTrigger(uint64_t nowMs);
  void onResult(bool ok, uint64_t nowMs);
  bool due(uint64_t nowMs) const;

 private:
  Random& random_;
  Backoff backoff_;
  bool armed_ = false;
  bool backingOff_ = false;
  uint64_t dueAtMs_ = 0;
};
