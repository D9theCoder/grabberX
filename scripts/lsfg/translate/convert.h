// DXBC to SPIR-V with dxbc-spirv, as LSFG's shaders need it. The PC's program (translate.cpp) and the phone's library
// (bridge.cpp) both use this, so a phone gets the same shaders whichever of them made them.
#pragma once

#include <cstddef>
#include <cstdint>
#include <utility>
#include <vector>

#include "dxbc/dxbc_container.h"
#include "dxbc/dxbc_converter.h"
#include "ir/ir_builder.h"
#include "ir/ir_legalize.h"
#include "spirv/spirv_builder.h"
#include "spirv/spirv_mapping.h"
#include "util/util_byte_stream.h"

namespace lsfg {

using namespace dxbc_spv;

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

// Empty if the shader can't be converted. The thread group size is still given by reference to constants.
inline std::vector<uint32_t> convert(const void* data, size_t size, bool flushOnly) {
  dxbc::Container container(util::ByteReader(data, size));
  if (!container)
    return { };

  dxbc::Converter::Options options = { };
  options.includeDebugNames = false;
  options.name = "cs";

  dxbc::Converter converter(std::move(container), options);
  ir::Builder builder;
  if (!converter.convertShader(builder))
    return { };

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
  size_t bytes = 0u;
  lowering.getSpirvBinary(bytes, nullptr);
  std::vector<uint32_t> code(bytes / sizeof(uint32_t));
  lowering.getSpirvBinary(bytes, code.data());
  return code;
}

}
