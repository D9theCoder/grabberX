#include "gather.h"

#include <memory>
#include <string>

namespace neural {

namespace {

constexpr int BLOCKS = 4;
/// Both pictures, the features of both, and the moment.
constexpr int SEEN = 5;

/// What a block left is four planes of motion, one of the mask, and eight of notes for the next block, all of them small. This reads
/// them as if they had been made large: the motion is the sum over the blocks, the rest is the last block's alone.
const char LEFT[] = R"(
void corners(ivec2 at, int larger, out ivec4 x0x1y0y1, out vec2 part) {
    ivec2 last = ivec2(p.w, p.h) / larger - 1;
    vec2 from = clamp((vec2(at) + 0.5) / float(larger) - 0.5, vec2(0.0), vec2(last));
    ivec2 a = ivec2(from), b = min(a + 1, last);
    x0x1y0y1 = ivec4(a.x, b.x, a.y, b.y);
    part = from - vec2(a);
}
#define ENLARGED(left, step, larger, plane, c, part) \
    mix(mix(float(buffer_ld1(left, (plane) * (step) + c.z * (p.w / (larger)) + c.x)), float(buffer_ld1(left, (plane) * (step) + c.z * (p.w / (larger)) + c.y)), part.x), \
        mix(float(buffer_ld1(left, (plane) * (step) + c.w * (p.w / (larger)) + c.x)), float(buffer_ld1(left, (plane) * (step) + c.w * (p.w / (larger)) + c.y)), part.x), part.y)
#define MOTION(left, step, larger, c, part) \
    (float(larger) * vec4(ENLARGED(left, step, larger, 0, c, part), ENLARGED(left, step, larger, 1, c, part), ENLARGED(left, step, larger, 2, c, part), ENLARGED(left, step, larger, 3, c, part)))
)";

const char MOVED[] = R"(
struct Place { ivec4 c; vec2 part; };
Place place(ivec2 at, vec2 motion) {
    vec2 from = clamp(vec2(at) + motion, vec2(0.0), vec2(p.w - 1, p.h - 1));
    ivec2 a = ivec2(from), b = min(a + 1, ivec2(p.w - 1, p.h - 1));
    return Place(ivec4(a.x, b.x, a.y, b.y), from - vec2(a));
}
#define AT1(blob, plane, x, y) float(buffer_ld1(blob, (plane) * p.picture_step + (y) * p.w + (x)))
#define PICTURE1(blob, plane, from) \
    mix(mix(AT1(blob, plane, from.c.x, from.c.z), AT1(blob, plane, from.c.y, from.c.z), from.part.x), mix(AT1(blob, plane, from.c.x, from.c.w), AT1(blob, plane, from.c.y, from.c.w), from.part.x), from.part.y)
#define PICTURE(blob, from) vec3(PICTURE1(blob, 0, from), PICTURE1(blob, 1, from), PICTURE1(blob, 2, from))
#define AT4(blob, x, y) vec4(buffer_ld4(blob, (y) * p.w + (x)))
#define FEATURES(blob, from) mix(mix(AT4(blob, from.c.x, from.c.z), AT4(blob, from.c.y, from.c.z), from.part.x), mix(AT4(blob, from.c.x, from.c.w), AT4(blob, from.c.y, from.c.w), from.part.x), from.part.y)
)";

std::string number(int value) { return std::to_string(value); }

/// The buffers and sizes, then the sum of what `found` blocks left at the pixel `at` of the small picture, in `motion`.
std::string head(int found, bool last) {
    std::string text = "#version 450\n";
    int binding = 0;
    const auto buffer = [&](const char* access, const char* kind, const std::string& name) {
        text += "layout (binding = " + number(binding++) + ") " + access + " buffer " + name + "_blob { " + kind + " " + name + "[]; };\n";
    };
    if (!last) {
        buffer("readonly", "sfp", "before");
        buffer("readonly", "sfp", "after");
        buffer("readonly", "sfpvec4", "before_features");
        buffer("readonly", "sfpvec4", "after_features");
        buffer("readonly", "sfp", "moment");
    }
    for (int i = 0; i < found; i++) buffer("readonly", "sfp", "left" + number(i));
    if (last) {
        buffer("writeonly", "sfp", "flow");
        buffer("writeonly", "sfp", "mask");
    } else {
        buffer("writeonly", found ? "sfpvec4" : "sfp", "seen");
    }
    text += "layout (push_constant) uniform parameter { int w; int h; int picture_step; int made_step; int step0; int step1; int step2; int step3; } p;\n";
    text += LEFT;
    text += MOVED;
    text += "vec4 motion_at(ivec2 at) {\n    ivec4 c; vec2 part; vec4 sum = vec4(0.0);\n";
    for (int i = 0; i < found; i++) {
        const std::string larger = number(8 >> i);
        text += "    corners(at, " + larger + ", c, part); sum += MOTION(left" + number(i) + ", p.step" + number(i) + ", " + larger + ", c, part);\n";
    }
    return text + "    return sum;\n}\n";
}

std::string source(int found) {
    std::string text = head(found, found == BLOCKS);
    if (found == BLOCKS) {
        return text + R"(
void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    if (at.x >= p.w || at.y >= p.h) return;
    int here = at.y * p.w + at.x;
    vec4 motion = motion_at(at);
    buffer_st1(flow, here, afp(motion.x));
    buffer_st1(flow, here + p.made_step, afp(motion.y));
    buffer_st1(flow, here + 2 * p.made_step, afp(motion.z));
    buffer_st1(flow, here + 3 * p.made_step, afp(motion.w));
    buffer_st1(mask, here, buffer_ld1(left3, 4 * p.step3 + here));
}
)";
    }
    // Made smaller, each pixel is the mean of the four in the middle of those it stands for. The last block sees every pixel.
    const int smaller = 8 >> found, points = smaller > 1 ? 2 : 1;
    text += "#define SMALLER " + number(smaller) + "\n#define POINTS " + number(points) + "\n";
    text += R"(
void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    ivec2 size = ivec2(p.w, p.h) / SMALLER;
    if (at.x >= size.x || at.y >= size.y) return;
    int here = at.y * size.x + at.x;
    vec3 first = vec3(0.0), second = vec3(0.0);
    vec4 first_features = vec4(0.0), second_features = vec4(0.0), motion = vec4(0.0), notes0 = vec4(0.0), notes1 = vec4(0.0);
    float mask = 0.0;
    for (int y = 0; y < POINTS; y++) for (int x = 0; x < POINTS; x++) {
        ivec2 pixel = at * SMALLER + (SMALLER / 2 - POINTS / 2) + ivec2(x, y);
        vec4 moved = motion_at(pixel);
        Place a = place(pixel, moved.xy), b = place(pixel, moved.zw);
        first += PICTURE(before, a);
        second += PICTURE(after, b);
        first_features += FEATURES(before_features, a);
        second_features += FEATURES(after_features, b);
        motion += moved;
)";
    if (found) {
        const std::string last = "left" + number(found - 1) + ", p.step" + number(found - 1) + ", " + number(8 >> (found - 1)) + ", ";
        const auto plane = [&](int i) { return "ENLARGED(" + last + number(i) + ", c, part)"; };
        const auto four = [&](int i) { return "vec4(" + plane(i) + ", " + plane(i + 1) + ", " + plane(i + 2) + ", " + plane(i + 3) + ")"; };
        text += "        ivec4 c; vec2 part;\n        corners(pixel, " + number(8 >> (found - 1)) + ", c, part);\n";
        text += "        mask += " + plane(4) + ";\n        notes0 += " + four(5) + ";\n        notes1 += " + four(9) + ";\n";
    }
    text += R"(    }
    const float share = 1.0 / float(POINTS * POINTS);
    first *= share; second *= share; first_features *= share; second_features *= share;
    float t = float(buffer_ld1(moment, 0));
)";
    if (found) {
        text += R"(
    buffer_st4(seen, here, afpvec4(first, second.x));
    buffer_st4(seen, here + p.made_step, afpvec4(second.yz, first_features.xy));
    buffer_st4(seen, here + 2 * p.made_step, afpvec4(first_features.zw, second_features.xy));
    buffer_st4(seen, here + 3 * p.made_step, afpvec4(second_features.zw, t, mask * share));
    buffer_st4(seen, here + 4 * p.made_step, afpvec4(notes0 * share));
    buffer_st4(seen, here + 5 * p.made_step, afpvec4(notes1 * share));
    buffer_st4(seen, here + 6 * p.made_step, afpvec4(motion * share / float(SMALLER)));
}
)";
    } else {
        text += R"(
    for (int i = 0; i < 3; i++) {
        buffer_st1(seen, here + i * p.made_step, afp(first[i]));
        buffer_st1(seen, here + (3 + i) * p.made_step, afp(second[i]));
    }
    for (int i = 0; i < 4; i++) {
        buffer_st1(seen, here + (6 + i) * p.made_step, afp(first_features[i]));
        buffer_st1(seen, here + (10 + i) * p.made_step, afp(second_features[i]));
    }
    buffer_st1(seen, here + 14 * p.made_step, afp(t));
}
)";
    }
    return text;
}

}  // namespace

Gather::Gather() {
    one_blob_only = false;
    support_inplace = false;
    support_vulkan = true;
    support_vulkan_packing = true;
}

Gather::~Gather() {
    delete program_;
    program_ = nullptr;
}

int Gather::load_param(const ncnn::ParamDict& given) {
    found_ = given.get(0, 0);
    return found_ >= 0 && found_ <= BLOCKS ? 0 : -1;
}

int Gather::create_pipeline(const ncnn::Option& opt) {
    delete program_;
    program_ = nullptr;
    const std::string text = source(found_);
    std::vector<uint32_t> spirv;
    if (ncnn::compile_spirv_module(text.c_str(), static_cast<int>(text.size()), opt, spirv) != 0) return -1;
    auto made = std::make_unique<ncnn::Pipeline>(vkdev);
    made->set_local_size_xyz(8, 8, 1);
    const int status = made->create(spirv.data(), spirv.size() * 4, {});
    if (status != 0) return status;
    program_ = made.release();
    return 0;
}

int Gather::destroy_pipeline(const ncnn::Option&) {
    delete program_;
    program_ = nullptr;
    return 0;
}

int Gather::forward(const std::vector<ncnn::VkMat>& bottom, std::vector<ncnn::VkMat>& top, ncnn::VkCompute& command, const ncnn::Option& opt) const {
    const bool last = found_ == BLOCKS;
    const int seen = last ? 0 : SEEN;
    if (static_cast<int>(bottom.size()) != seen + found_) return -1;
    std::vector<ncnn::VkMat> bound(bottom);
    // As ncnn packs them: features in fours, everything else plane by plane.
    for (int i = 0; i < static_cast<int>(bound.size()); i++) {
        const int packing = !last && (i == 2 || i == 3) ? 4 : 1;
        if (bound[i].elempack != packing) {
            ncnn::VkMat other;
            vkdev->convert_packing(bound[i], other, packing, command, opt);
            bound[i] = other;
        }
        if (bound[i].empty()) return -100;
    }
    // The last block left its planes at full size.
    const int width = bound[last ? BLOCKS - 1 : 0].w, height = bound[last ? BLOCKS - 1 : 0].h;
    const size_t one = opt.use_fp16_storage ? 2u : 4u, four = opt.use_fp16_storage || opt.use_fp16_packed ? 8u : 16u;
    if (last) {
        top[0].create(width, height, 4, one, 1, opt.blob_vkallocator);
        top[1].create(width, height, 1, one, 1, opt.blob_vkallocator);
    } else if (found_) {
        top[0].create(width / (8 >> found_), height / (8 >> found_), 7, four, 4, opt.blob_vkallocator);
    } else {
        top[0].create(width / 8, height / 8, 15, one, 1, opt.blob_vkallocator);
    }
    for (const ncnn::VkMat& made : top) {
        if (made.empty()) return -100;
        bound.push_back(made);
    }
    std::vector<ncnn::vk_constant_type> constants(8);
    constants[0].i = width;
    constants[1].i = height;
    constants[2].i = last ? 0 : static_cast<int>(bound[0].cstep);
    constants[3].i = static_cast<int>(top[0].cstep);
    for (int i = 0; i < BLOCKS; i++) constants[4 + i].i = i < found_ ? static_cast<int>(bound[seen + i].cstep) : 0;
    if (!last && bound[1].cstep != bound[0].cstep) return -1;
    ncnn::Mat area;
    area.w = top[0].w;
    area.h = top[0].h;
    area.c = 1;
    command.record_pipeline(program_, bound, std::vector<ncnn::VkImageMat>{}, constants, area);
    return 0;
}

}  // namespace neural
