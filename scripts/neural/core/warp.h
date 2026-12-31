// The one layer of the network ncnn doesn't have: moves a picture by a flow.
#pragma once

#include "layer.h"
#include "pipeline.h"

namespace neural {

class Warp : public ncnn::Layer {
public:
    Warp();
    int create_pipeline(const ncnn::Option& opt) override;
    int destroy_pipeline(const ncnn::Option& opt) override;
    using ncnn::Layer::forward;
    int forward(const std::vector<ncnn::VkMat>& bottom, std::vector<ncnn::VkMat>& top, ncnn::VkCompute& command, const ncnn::Option& opt) const override;

    static ncnn::Layer* make(void*) { return new Warp; }

private:
    ncnn::Pipeline* one_ = nullptr;
    ncnn::Pipeline* four_ = nullptr;
};

}  // namespace neural
