// What scripts/lsfg/src/translator.rs calls: change both together. Nothing here writes to a file or a log, because all of
// it comes from the user's own Lossless.dll.

#include <cstdlib>
#include <cstring>

#include "convert.h"
#include "util/util_log.h"

namespace {

// Without a logger dxbc-spirv's messages, which can quote a shader, go to stderr.
class Silent : public dxbc_spv::util::Logger {
public:
  void message(dxbc_spv::util::LogLevel, const char*) override { }

  dxbc_spv::util::LogLevel getMinimumSeverity() override {
    return dxbc_spv::util::LogLevel::eError;
  }
};

}

// The SPIR-V, `*count` words long and given back to `lsfg_free`, or null.
extern "C" uint32_t* lsfg_translate(const uint8_t* data, size_t size, size_t* count) {
  // An exception must not reach Rust.
  try {
    Silent logger;
    std::vector<uint32_t> code = lsfg::convert(data, size, true);
    if (code.empty())
      return nullptr;
    auto* words = static_cast<uint32_t*>(std::malloc(code.size() * sizeof(uint32_t)));
    if (!words)
      return nullptr;
    std::memcpy(words, code.data(), code.size() * sizeof(uint32_t));
    *count = code.size();
    return words;
  } catch (...) {
    return nullptr;
  }
}

extern "C" void lsfg_free(uint32_t* words) {
  std::free(words);
}
