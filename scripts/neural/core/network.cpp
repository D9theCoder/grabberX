#include "network.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <filesystem>

#include "constant.h"
#include "gather.h"
#include "warp.h"

namespace neural {

namespace {

// Names in `flownet.param`: the features of either picture, the plane that holds the moment, and what the last block
// leaves. The two warps and the mix behind them, over the small pictures, are never run: `BLEND` does them over whole ones.
const char* const PICTURES[2] = {"in0", "in1"};
const char* const FEATURES[2] = {"153", "165"};
const char* const MOMENT_PLANE = "140";
const char* const FLOW = "572";
const char* const MASK = "571";
/// Planes on the way through the network's four blocks, in order. What lies between two of them is about the same work.
constexpr int PIECES = 12;
const char* const PLACES[PIECES - 1] = {"197", "flow0", "276", "308", "flow1", "388", "420", "flow2", "500", "532", "flow3"};

/// How many of the twelve pieces go to the card at once. Each costs the time to hand it over and to hear that it is done, however
/// small it is, so with twelve always a small picture took as long as a larger one.
int pieces_together(int width, int height) {
    constexpr double IN_TWELVE = 768 * 448;
    return std::clamp(static_cast<int>(std::lround(IN_TWELVE / (width * height))), 1, PIECES / 3);
}

ncnn::VulkanDevice* opened(int gpu) {
    if (ncnn::create_gpu_instance() != 0 || ncnn::get_gpu_count() == 0) throw Failure{"there is no graphics card with Vulkan"};
    const int index = gpu >= 0 && gpu < ncnn::get_gpu_count() ? gpu : ncnn::get_default_gpu_index();
    ncnn::VulkanDevice* device = ncnn::get_gpu_device(index);
    if (!device || !device->is_valid()) throw Failure{"the graphics card can't be used"};
    return device;
}

/// Windows opens a file by its UTF-8 name only when that is spelled in its own wide characters.
#ifdef _WIN32
std::wstring native(const std::string& path) { return std::filesystem::u8path(path).wstring(); }
#else
const std::string& native(const std::string& path) { return path; }
#endif

}  // namespace

Size network_size(Size frame, int shorter) {
    const double scale = std::min(1.0, static_cast<double>(shorter) / std::min(frame.width, frame.height));
    const auto side = [&](int length) { return std::max(STEP, static_cast<int>(std::lround(length * scale / STEP)) * STEP); };
    return {side(frame.width), side(frame.height)};
}

Network::Network(int gpu, const char* graph, const unsigned char* weights, std::string cache) : device(opened(gpu)), cache_(std::move(cache)) {
    options.use_vulkan_compute = true;
    options.num_threads = 2;
    options.use_fp16_packed = device->info.support_fp16_packed();
    options.use_fp16_storage = device->info.support_fp16_storage();
#ifdef __ANDROID__
    options.use_fp16_arithmetic = options.use_fp16_storage && device->info.support_fp16_arithmetic();
#else
    // Half precision saves a PC's card no time in the sums, and costs 0.3 dB. The weights and planes are still kept in it.
    options.use_fp16_arithmetic = false;
#endif
    // The same speed here, and its programs take a third of the time a video needs to start.
    options.use_winograd_convolution = false;
    options.blob_vkallocator = device->acquire_blob_allocator();
    options.workspace_vkallocator = options.blob_vkallocator;
    options.staging_vkallocator = device->acquire_staging_allocator();
    element = options.use_fp16_storage ? 2u : 4u;

    try {
        compiled_ = std::make_unique<ncnn::PipelineCache>(device);
        if (!cache_.empty()) compiled_->load_cache(native(cache_).c_str());
        options.pipeline_cache = compiled_.get();

        net_.opt = options;
        net_.set_vulkan_device(device);
        net_.register_custom_layer("rife.Warp", Warp::make);
        net_.register_custom_layer("MemoryData", Constant::make);
        net_.register_custom_layer("rife.Gather", Gather::make);
        if (net_.load_param_mem(graph) != 0) throw Failure{"the network's graph can't be read"};
        if (net_.load_model(weights) == 0) throw Failure{"the network's weights can't be read"};
    } catch (...) {
        net_.clear();
        device->reclaim_staging_allocator(options.staging_vkallocator);
        device->reclaim_blob_allocator(options.blob_vkallocator);
        throw;
    }
}

Network::~Network() {
    net_.clear();
    device->reclaim_staging_allocator(options.staging_vkallocator);
    device->reclaim_blob_allocator(options.blob_vkallocator);
}

void Network::remember() const {
    if (!cache_.empty()) compiled_->save_cache(native(cache_).c_str());
}

Program Network::program(const char* glsl, int local_x, int local_y) const {
    std::vector<uint32_t> spirv;
    if (ncnn::compile_spirv_module(glsl, options, spirv) != 0) throw Failure{"a program for the card can't be compiled"};
    Program made = std::make_unique<ncnn::Pipeline>(device);
    made->set_local_size_xyz(local_x, local_y, 1);
    if (made->create(spirv.data(), spirv.size() * 4, {}) != 0) throw Failure{"the card refused a program"};
    return made;
}

ncnn::Extractor Network::extractor() const {
    ncnn::Extractor extractor = net_.create_extractor();
    extractor.set_blob_vkallocator(options.blob_vkallocator);
    extractor.set_workspace_vkallocator(options.workspace_vkallocator);
    extractor.set_staging_vkallocator(options.staging_vkallocator);
    return extractor;
}

ncnn::VkMat Network::features(const ncnn::VkMat& picture, ncnn::VkCompute& command) const {
    ncnn::Extractor looking = extractor();
    ncnn::VkMat found;
    looking.input(PICTURES[0], picture);
    if (looking.extract(FEATURES[0], found, command) != 0) throw Failure{"the network failed on a picture"};
    return found;
}

ncnn::Extractor Network::looking_at(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment) const {
    ncnn::Extractor looking = extractor();
    for (int i = 0; i < 2; i++) {
        looking.input(PICTURES[i], pictures[i]);
        looking.input(FEATURES[i], features[i]);
    }
    looking.input(MOMENT_PLANE, moment);
    return looking;
}

Motion Network::found(ncnn::Extractor& looking, ncnn::VkCompute& command) const {
    ncnn::VkMat flow, mask;
    if (looking.extract(FLOW, flow, command) != 0 || looking.extract(MASK, mask, command) != 0) throw Failure{"the network failed on a pair of pictures"};
    Motion made;
    device->convert_packing(flow, made.flow, 1, command, options);
    device->convert_packing(mask, made.mask, 1, command, options);
    return made;
}

Motion Network::motion(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment, ncnn::VkCompute& command) const {
    ncnn::Extractor looking = looking_at(pictures, features, moment);
    return found(looking, command);
}

Motion Network::motion_in_pieces(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment, const std::function<void(ncnn::VkCompute&)>& run) const {
    ncnn::Extractor looking = looking_at(pictures, features, moment);
    const int together = pieces_together(pictures[0].w, pictures[0].h);
    for (int piece = together; piece < PIECES; piece += together) {
        ncnn::VkCompute command(device);
        ncnn::VkMat reached;
        if (looking.extract(PLACES[piece - 1], reached, command) != 0) throw Failure{"the network failed on a pair of pictures"};
        run(command);
    }
    ncnn::VkCompute command(device);
    const Motion made = found(looking, command);
    run(command);
    return made;
}

}  // namespace neural
