// The phone's side, called by `src/network.rs`: the network alone. Its frames are pictures on the card, which `src/card.rs`
// shrinks into the network's own buffers and draws from by itself, on the same Vulkan device.
#include <algorithm>
#include <array>
#include <chrono>
#include <memory>
#include <thread>
#include <utility>
#include <vector>

#include "command.h"
#include "guarded.h"
#include "network.h"
#include "shaders.h"

namespace neural {

namespace {

/// The device the network runs on, for the caller to use beside it.
struct Handles {
    VkInstance instance;
    VkPhysicalDevice physical;
    VkDevice device;
    uint32_t family;
    /// Whether the driver shares pictures with OpenGL.
    uint32_t shares;
};

/// Where one of the network's planes lies.
struct Planes {
    VkBuffer buffer;
    uint64_t offset;
    uint64_t size;
    int32_t width, height, cstep;
};

struct Seen {
    ncnn::VkMat picture, features;
};

class Pictures {
public:
    Pictures(const char* graph, const unsigned char* weights, const char* cache)
        : network(-1, graph, weights, cache), moment_(network.program(MOMENT, 8, 8)) {}

    Planes room(int slot, Size size) {
        Seen& seen = seen_.at(static_cast<size_t>(slot));
        if (seen.picture.w != size.width || seen.picture.h != size.height || seen.picture.empty()) {
            seen.picture = ncnn::VkMat();
            seen.picture.create(size.width, size.height, 3, network.element, 1, network.options.blob_vkallocator);
            if (seen.picture.empty()) throw Failure{"the card has no memory for a frame"};
        }
        // Written by the caller's own commands, which ncnn doesn't see.
        seen.picture.data->access_flags = VK_ACCESS_SHADER_WRITE_BIT;
        seen.picture.data->stage_flags = VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT;
        return planes(seen.picture);
    }

    void look(int slot) {
        Seen& seen = seen_.at(static_cast<size_t>(slot));
        ncnn::VkCompute command(network.device);
        seen.features = network.features(seen.picture, command);
        finish(command);
    }

    void find(int before, int after, float t, Planes* flow, Planes* mask) {
        const Seen &first = seen_.at(static_cast<size_t>(before)), &second = seen_.at(static_cast<size_t>(after));
        const int width = second.picture.w, height = second.picture.h;
        if (first.picture.w != width || first.picture.h != height) throw Failure{"the two frames were looked at in different sizes"};
        ncnn::VkCompute command(network.device);
        ncnn::VkMat moment;
        moment.create(width, height, 1, network.element, 1, network.options.blob_vkallocator);
        if (moment.empty()) throw Failure{"the card has no memory for a frame"};
        std::vector<ncnn::vk_constant_type> constants(3);
        constants[0].i = width;
        constants[1].i = height;
        constants[2].f = t;
        ncnn::Mat area;
        area.w = width;
        area.h = height;
        area.c = 1;
        command.record_pipeline(moment_.get(), {moment}, std::vector<ncnn::VkImageMat>{}, constants, area);
        const ncnn::VkMat pictures[2] = {first.picture, second.picture}, features[2] = {first.features, second.features};
        // Kept until the next one, for the caller to draw from.
        finish(command);
        found_ = network.motion_in_pieces(pictures, features, moment, [this](ncnn::VkCompute& piece) { finish(piece); });
        *flow = planes(found_.flow);
        *mask = planes(found_.mask);
    }

    /// How long the card was left alone since the last call.
    uint64_t rested() { return static_cast<uint64_t>(std::chrono::nanoseconds(std::exchange(rested_, {})).count()); }

    Network network;

private:
    static Planes planes(const ncnn::VkMat& mat) {
        return {mat.buffer(), mat.buffer_offset(), mat.buffer_capacity(), mat.w, mat.h, static_cast<int32_t>(mat.cstep)};
    }

    /// A phone draws its whole screen with the same card, and most can't put a piece of work aside once it runs. So after each
    /// one the card is left alone for a while, or the app would stand still for as long as the network is behind.
    void finish(ncnn::VkCompute& command) {
        const auto started = std::chrono::steady_clock::now();
        if (command.submit_and_wait() != 0) throw Failure{"the graphics card stopped answering"};
#ifdef __ANDROID__
        const auto done = std::chrono::steady_clock::now();
        std::this_thread::sleep_for((done - started) / REST);
        rested_ += std::chrono::steady_clock::now() - done;
#else
        static_cast<void>(started);
#endif
    }

    /// One part of rest for this many of work.
    static constexpr int REST = 10;

    Program moment_;
    std::array<Seen, 2> seen_;
    Motion found_;
    std::chrono::steady_clock::duration rested_{};
};

const char* const PROGRAMS[] = {SHRINK_PICTURE, THUMB_PICTURE, BLEND_PICTURE};

}  // namespace

}  // namespace neural

extern "C" {

using neural::Pictures;
using neural::Planes;

void* pictures_open(const char* graph, const unsigned char* weights, const char* cache, neural::Handles* handles, char* error, int room) {
    Pictures* made = nullptr;
    neural::guarded(error, room, [&] {
        made = new Pictures(graph, weights, cache);
        const ncnn::VulkanDevice* device = made->network.device;
        *handles = {ncnn::get_gpu_instance(), device->info.physical_device(), device->vkdevice(), device->info.compute_queue_family_index(), 0};
#ifdef __ANDROID__
        handles->shares = device->info.support_VK_ANDROID_external_memory_android_hardware_buffer() ? 1 : 0;
#endif
    });
    return made;
}

/// Room for a frame as the network sees it, `shorter` pixels on its shorter side, in place of what `slot` held.
bool pictures_room(void* engine, int slot, int width, int height, int shorter, Planes* planes, char* error, int room) {
    return neural::guarded(error, room, [&] { *planes = static_cast<Pictures*>(engine)->room(slot, neural::network_size({width, height}, shorter)); });
}

bool pictures_look(void* engine, int slot, char* error, int room) {
    return neural::guarded(error, room, [&] { static_cast<Pictures*>(engine)->look(slot); });
}

bool pictures_find(void* engine, int before, int after, float t, Planes* flow, Planes* mask, char* error, int room) {
    return neural::guarded(error, room, [&] { static_cast<Pictures*>(engine)->find(before, after, t, flow, mask); });
}

/// One of the caller's three programs for this card. Returns its length in words, and writes it when `words` has the room.
int pictures_program(void* engine, int which, uint32_t* words, int count, char* error, int room) {
    int length = 0;
    neural::guarded(error, room, [&] {
        std::vector<uint32_t> spirv;
        if (ncnn::compile_spirv_module(neural::PROGRAMS[which], static_cast<Pictures*>(engine)->network.options, spirv) != 0) throw neural::Failure{"a program for the card can't be compiled"};
        length = static_cast<int>(spirv.size());
        if (count >= length) std::copy(spirv.begin(), spirv.end(), words);
    });
    return length;
}

/// Hands the caller's commands to a queue of ncnn's, which another engine may be using.
int pictures_submit(void* engine, VkCommandBuffer command, VkFence fence) {
    const ncnn::VulkanDevice* device = static_cast<Pictures*>(engine)->network.device;
    const uint32_t family = device->info.compute_queue_family_index();
    const VkQueue queue = device->acquire_queue(family);
    if (!queue) return VK_ERROR_DEVICE_LOST;
    VkSubmitInfo submit = {};
    submit.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
    submit.commandBufferCount = 1;
    submit.pCommandBuffers = &command;
    const VkResult result = ncnn::vkQueueSubmit(queue, 1, &submit, fence);
    device->reclaim_queue(family, queue);
    return result;
}

uint64_t pictures_rested(void* engine) { return static_cast<Pictures*>(engine)->rested(); }

void pictures_remember(const void* engine) { static_cast<const Pictures*>(engine)->network.remember(); }

void pictures_close(void* engine) { delete static_cast<Pictures*>(engine); }

}
