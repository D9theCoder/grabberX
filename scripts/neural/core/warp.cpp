#include "warp.h"

#include <string>

namespace neural {

namespace {

const char SOURCE[] = R"(
#version 450
layout (binding = 0) readonly buffer picture_blob { VALUE_STORED picture[]; };
layout (binding = 1) readonly buffer flow_blob { sfp flow[]; };
layout (binding = 2) writeonly buffer moved_blob { VALUE_STORED moved[]; };
layout (push_constant) uniform parameter { int w; int h; int c; int cstep; int flow_cstep; } p;

void main() {
    ivec3 at = ivec3(gl_GlobalInvocationID);
    if (at.x >= p.w || at.y >= p.h || at.z >= p.c) return;
    int here = at.y * p.w + at.x;
    vec2 from = clamp(vec2(at.xy) + vec2(buffer_ld1(flow, here), buffer_ld1(flow, here + p.flow_cstep)), vec2(0.0), vec2(p.w - 1, p.h - 1));
    ivec2 a = ivec2(from), b = min(a + 1, ivec2(p.w - 1, p.h - 1));
    vec2 part = from - vec2(a);
    int plane = at.z * p.cstep;
    VALUE top = mix(VALUE(LOAD(picture, plane + a.y * p.w + a.x)), VALUE(LOAD(picture, plane + a.y * p.w + b.x)), part.x);
    VALUE bottom = mix(VALUE(LOAD(picture, plane + b.y * p.w + a.x)), VALUE(LOAD(picture, plane + b.y * p.w + b.x)), part.x);
    STORE(moved, plane + here, VALUE_MATH(mix(top, bottom, part.y)));
}
)";

std::string with(std::string text, const std::string& name, const std::string& value) {
    for (size_t at = 0; (at = text.find(name, at)) != std::string::npos; at += value.size()) text.replace(at, name.size(), value);
    return text;
}

ncnn::Pipeline* made(const ncnn::VulkanDevice* device, const ncnn::Option& opt, bool packed) {
    std::string text = with(SOURCE, "VALUE_STORED", packed ? "sfpvec4" : "sfp");
    text = with(text, "VALUE_MATH", packed ? "afpvec4" : "afp");
    text = with(text, "VALUE", packed ? "vec4" : "float");
    text = with(text, "LOAD", packed ? "buffer_ld4" : "buffer_ld1");
    text = with(text, "STORE", packed ? "buffer_st4" : "buffer_st1");
    std::vector<uint32_t> spirv;
    if (ncnn::compile_spirv_module(text.c_str(), static_cast<int>(text.size()), opt, spirv) != 0) return nullptr;
    auto* pipeline = new ncnn::Pipeline(device);
    pipeline->set_local_size_xyz(8, 8, 1);
    if (pipeline->create(spirv.data(), spirv.size() * 4, {}) != 0) {
        delete pipeline;
        return nullptr;
    }
    return pipeline;
}

}  // namespace

Warp::Warp() {
    support_vulkan = true;
    support_vulkan_packing = true;
}

int Warp::create_pipeline(const ncnn::Option& opt) {
    one_ = made(vkdev, opt, false);
    four_ = made(vkdev, opt, true);
    return one_ && four_ ? 0 : -1;
}

int Warp::destroy_pipeline(const ncnn::Option&) {
    delete one_;
    delete four_;
    one_ = four_ = nullptr;
    return 0;
}

int Warp::forward(const std::vector<ncnn::VkMat>& bottom, std::vector<ncnn::VkMat>& top, ncnn::VkCompute& command, const ncnn::Option& opt) const {
    ncnn::VkMat picture = bottom[0], flow;
    vkdev->convert_packing(bottom[1], flow, 1, command, opt);
    if (picture.elempack != 1 && picture.elempack != 4) {
        ncnn::VkMat four;
        vkdev->convert_packing(picture, four, 4, command, opt);
        picture = four;
    }
    top[0].create(picture.w, picture.h, picture.c, picture.elemsize, picture.elempack, opt.blob_vkallocator);
    if (top[0].empty() || flow.empty()) return -100;
    std::vector<ncnn::vk_constant_type> constants(5);
    constants[0].i = picture.w;
    constants[1].i = picture.h;
    constants[2].i = picture.c;
    constants[3].i = static_cast<int>(picture.cstep);
    constants[4].i = static_cast<int>(flow.cstep);
    command.record_pipeline(picture.elempack == 4 ? four_ : one_, {picture, flow, top[0]}, constants, top[0]);
    return 0;
}

}  // namespace neural
