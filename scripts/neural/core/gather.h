// What a block of RIFE looks at, made in one program. The network's own graph moves both pictures and their features by the motion
// found so far, cuts and joins those in some twenty steps at full size, and then keeps only every second to eighth pixel.
#pragma once

#include "layer.h"
#include "pipeline.h"

namespace neural {

/// Before block `found_` (0 to 3) it takes both pictures, the features of both, the plane that holds the moment, and what each block
/// before left, and gives what the block reads. After the last block it takes what all four left, and gives the motion and the mask.
class Gather : public ncnn::Layer {
public:
    Gather();
    ~Gather() override;
    int load_param(const ncnn::ParamDict& given) override;
    int create_pipeline(const ncnn::Option& opt) override;
    int destroy_pipeline(const ncnn::Option& opt) override;
    using ncnn::Layer::forward;
    int forward(const std::vector<ncnn::VkMat>& bottom, std::vector<ncnn::VkMat>& top, ncnn::VkCompute& command, const ncnn::Option& opt) const override;

    static ncnn::Layer* make(void*) { return new Gather; }

private:
    /// How many blocks came before. Each left its planes at twice the size of the one before, the first at an eighth.
    int found_ = 0;
    ncnn::Pipeline* program_ = nullptr;
};

}  // namespace neural
