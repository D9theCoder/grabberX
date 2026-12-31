// grabberx-lsfg-translate: turns the DirectX compute shaders of the user's own Lossless.dll into SPIR-V for Vulkan,
// with dxbc-spirv (MIT, https://github.com/doitsujin/dxbc-spirv).
//
//   grabberx-lsfg-translate [--flush-only] <in.dxbc> <out.spv> [<in.dxbc> <out.spv> ...]
//
// --flush-only is for graphics cards that cannot keep denormal numbers, which includes Adreno: without it the shaders
// ask for that and the driver may refuse them.
//
// Every descriptor goes into set 0 at its Direct3D register number plus a base for its kind, so the Vulkan side knows
// each binding without reading the shader.

#include <fstream>
#include <iostream>
#include <iterator>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <spirv/unified1/spirv.hpp>

#include "convert.h"

namespace {

// dxbc-spirv gives the thread group size by reference to constants. Adreno reads that as one row high and draws only the
// top of a picture, so the numbers are written into the mode itself. Both forms are the same number of words. A module that
// isn't whole, or whose size isn't three 32-bit whole numbers above zero, is refused: a phone would hand it to its driver.
// The phone does the same in scripts/lsfg/src/spirv.rs.
bool writeOutGroupSize(std::vector<uint32_t>& words) {
  if (words.size() < 5u || words[0] != spv::MagicNumber)
    return false;
  std::unordered_set<uint32_t> integers;
  std::unordered_map<uint32_t, uint32_t> constants;
  std::vector<size_t> modes;
  for (size_t at = 5u; at < words.size();) {
    uint32_t count = words[at] >> 16u;
    uint32_t code = words[at] & 0xffffu;
    if (!count || count > words.size() - at)
      return false;
    if (code == spv::OpTypeInt && count == 4u && words[at + 2u] == 32u) {
      integers.insert(words[at + 1u]);
    } else if (code == spv::OpConstant && count == 4u && integers.count(words[at + 1u])) {
      constants[words[at + 2u]] = words[at + 3u];
    } else if (code == spv::OpExecutionModeId && count > 2u && words[at + 2u] == spv::ExecutionModeLocalSizeId) {
      if (count != 6u)
        return false;
      modes.push_back(at);
    }
    at += count;
  }
  if (modes.empty())
    return false;
  for (size_t at : modes) {
    uint32_t size[3] = { };
    for (size_t i = 0u; i < 3u; i++) {
      auto constant = constants.find(words[at + 3u + i]);
      if (constant == constants.end() || !constant->second)
        return false;
      size[i] = constant->second;
    }
    words[at] = (6u << 16u) | spv::OpExecutionMode;
    words[at + 2u] = spv::ExecutionModeLocalSize;
    for (size_t i = 0u; i < 3u; i++)
      words[at + 3u + i] = size[i];
  }
  return true;
}

bool translate(const char* from, const char* to, bool flushOnly) {
  std::ifstream input(from, std::ios::binary);
  std::vector<char> data((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
  std::vector<uint32_t> code = lsfg::convert(data.data(), data.size(), flushOnly);
  if (!writeOutGroupSize(code))
    return false;

  std::ofstream output(to, std::ios::binary | std::ios::trunc);
  output.write(reinterpret_cast<const char*>(code.data()), std::streamsize(code.size() * sizeof(uint32_t)));
  return bool(output);
}

}

int main(int argc, char** argv) {
  bool flushOnly = argc > 1 && std::string_view(argv[1]) == "--flush-only";
  int first = flushOnly ? 2 : 1;
  if (argc - first < 2 || (argc - first) % 2 != 0) {
    std::cerr << "usage: grabberx-lsfg-translate [--flush-only] <in.dxbc> <out.spv> [...]" << std::endl;
    return 2;
  }
  for (int i = first; i + 1 < argc; i += 2) {
    if (!translate(argv[i], argv[i + 1], flushOnly)) {
      std::cerr << "cannot translate " << argv[i] << std::endl;
      return 1;
    }
  }
  return 0;
}
