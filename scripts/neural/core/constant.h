// ncnn's MemoryData, whose numbers never change. ncnn copies them for every frame, into memory it has just taken back from
// another step and without waiting for that step to have read it.
#pragma once

#include "layer.h"

namespace neural {

class Constant : public ncnn::Layer {
public:
    Constant();
    int load_param(const ncnn::ParamDict& given) override;
    int load_model(const ncnn::ModelBin& weights) override;
    int upload_model(ncnn::VkTransfer& command, const ncnn::Option& opt) override;
    using ncnn::Layer::forward;
    int forward(const std::vector<ncnn::VkMat>& bottom, std::vector<ncnn::VkMat>& top, ncnn::VkCompute& command, const ncnn::Option& opt) const override;

    static ncnn::Layer* make(void*) { return new Constant; }

private:
    int w_ = 0, h_ = 0, c_ = 0, kind_ = 1;
    ncnn::Mat numbers_;
    ncnn::VkMat kept_;
};

}  // namespace neural
