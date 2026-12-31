#include "constant.h"

#include "command.h"
#include "modelbin.h"
#include "paramdict.h"

namespace neural {

Constant::Constant() {
    one_blob_only = false;
    support_inplace = false;
    support_vulkan = true;
    support_vulkan_packing = true;
}

int Constant::load_param(const ncnn::ParamDict& given) {
    w_ = given.get(0, 0);
    h_ = given.get(1, 0);
    c_ = given.get(2, 0);
    kind_ = given.get(21, 1);
    // The network has none with more sides.
    return given.get(11, 0) == 0 && w_ > 0 ? 0 : -1;
}

int Constant::load_model(const ncnn::ModelBin& weights) {
    numbers_ = c_ ? weights.load(w_, h_, c_, kind_) : h_ ? weights.load(w_, h_, kind_) : weights.load(w_, kind_);
    return numbers_.empty() ? -100 : 0;
}

int Constant::upload_model(ncnn::VkTransfer& command, const ncnn::Option& opt) {
    const int outer = c_ ? c_ : h_ ? h_ : w_;
    ncnn::Mat packed;
    ncnn::convert_packing(numbers_, packed, outer % 4 == 0 ? 4 : 1, opt);
    command.record_upload(packed, kept_, opt, false);
    numbers_.release();
    return 0;
}

int Constant::forward(const std::vector<ncnn::VkMat>&, std::vector<ncnn::VkMat>& top, ncnn::VkCompute&, const ncnn::Option&) const {
    top[0] = kept_;
    return 0;
}

}  // namespace neural
