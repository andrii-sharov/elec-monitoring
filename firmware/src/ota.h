#pragma once
#include <string>

#include "device_api.h"

enum class InstallResult { Ok, DownloadFailed, VerifyFailed, FlashFailed };

namespace ota {
InstallResult install(const PendingUpdate& update, const std::string& token);
}
