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

#include <cstdint>
#include <fstream>
#include <iostream>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include <spirv/unified1/spirv.hpp>

#include "dxbc/dxbc_container.h"
#include "dxbc/dxbc_converter.h"
#include "ir/ir_builder.h"
#include "ir/ir_legalize.h"
#include "spirv/spirv_builder.h"
#include "spirv/spirv_mapping.h"
#include "util/util_byte_stream.h"

using namespace dxbc_spv;

namespace {

class ByRegister : public spirv::ResourceMapping {
public:
  spirv::DescriptorBinding mapDescriptor(ir::ScalarType type, uint32_t, uint32_t regIndex) override {
    uint32_t base = type == ir::ScalarType::eSampler ? 16u
      : type == ir::ScalarType::eSrv ? 32u
      : type == ir::ScalarType::eUav ? 48u
      : 0u;
    spirv::DescriptorBinding binding;
    binding.set = 0u;
    binding.binding = base + regIndex;
    return binding;
  }

  uint32_t mapPushData(ir::ShaderStageMask) override {
    return 0u;
  }
};

// dxbc-spirv gives the thread group size by reference to constants. Adreno reads that as one row high and draws only the
// top of a picture, so the numbers are written into the mode itself. Both forms are the same number of words.
void writeOutGroupSize(std::vector<uint32_t>& words) {
  std::unordered_map<uint32_t, uint32_t> constants;
  for (size_t at = 5u; at < words.size() && (words[at] >> 16u); at += words[at] >> 16u) {
    if ((words[at] & 0xffffu) == spv::OpConstant && (words[at] >> 16u) == 4u)
      constants[words[at + 2u]] = words[at + 3u];
  }
  for (size_t at = 5u; at < words.size() && (words[at] >> 16u); at += words[at] >> 16u) {
    if ((words[at] & 0xffffu) == spv::OpExecutionModeId && words[at + 2u] == spv::ExecutionModeLocalSizeId) {
      words[at] = (6u << 16u) | spv::OpExecutionMode;
      words[at + 2u] = spv::ExecutionModeLocalSize;
      for (size_t i = 3u; i < 6u; i++)
        words[at + i] = constants.at(words[at + i]);
    }
  }
}

bool translate(const char* from, const char* to, bool flushOnly) {
  std::ifstream input(from, std::ios::binary);
  std::vector<char> data((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());

  dxbc::Container container(util::ByteReader(data.data(), data.size()));
  if (!container)
    return false;

  dxbc::Converter::Options options = { };
  options.includeDebugNames = false;
  options.name = "cs";

  dxbc::Converter converter(std::move(container), options);
  ir::Builder builder;
  if (!converter.convertShader(builder))
    return false;

  ir::CompileOptions compile = { };
  compile.bufferOptions.useTypedForSparseFeedback = true;
  compile.bufferIndexing.allowDynamicIndexing = true;
  compile.cseOptions.relocateDescriptorLoad = true;
  compile.cseOptions.resolveOverlappingLoads = true;
  compile.descriptorIndexing.optimizeDescriptorIndexing = true;
  ir::legalizeIr(builder, compile);

  ByRegister mapping;
  spirv::SpirvBuilder::Options spirv = { };
  spirv.includeDebugNames = false;
  spirv.floatControls2 = false;
  spirv.supportedRoundModesF16 = spirv.supportedRoundModesF32 = spirv.supportedRoundModesF64 =
    ir::RoundMode::eNearestEven | ir::RoundMode::eZero;
  spirv.supportedDenormModesF16 = spirv.supportedDenormModesF32 = spirv.supportedDenormModesF64 = ir::DenormMode::eFlush;
  if (!flushOnly) {
    spirv.supportedDenormModesF16 = spirv.supportedDenormModesF32 = spirv.supportedDenormModesF64 =
      ir::DenormMode::eFlush | ir::DenormMode::ePreserve;
  }

  spirv::SpirvBuilder lowering(builder, mapping, spirv);
  lowering.buildSpirvBinary();
  size_t size = 0u;
  lowering.getSpirvBinary(size, nullptr);
  std::vector<uint32_t> code(size / sizeof(uint32_t));
  lowering.getSpirvBinary(size, code.data());
  writeOutGroupSize(code);

  std::ofstream output(to, std::ios::binary | std::ios::trunc);
  output.write(reinterpret_cast<const char*>(code.data()), std::streamsize(size));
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
