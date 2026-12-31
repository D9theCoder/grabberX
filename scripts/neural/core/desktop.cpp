// The PC's side, called by `src/engine.rs`: frames are 8-bit YUV 4:2:0 in the processor's memory.
#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>

#include "command.h"
#include "guarded.h"
#include "network.h"
#include "shaders.h"

namespace neural {

namespace {

struct Taken {
    ncnn::VkMat frame, picture, features;
};

/// What turns brightness and colour difference into RGB.
struct Colour {
    float rv, gu, gv, bu;
};

ncnn::vk_constant_type whole(int value) {
    ncnn::vk_constant_type constant;
    constant.i = value;
    return constant;
}

ncnn::vk_constant_type real(float value) {
    ncnn::vk_constant_type constant;
    constant.f = value;
    return constant;
}

ncnn::Mat area(int width, int height) {
    // Never read: only its sides count, as what a program is run over.
    ncnn::Mat sides;
    sides.w = width;
    sides.h = height;
    sides.c = 1;
    return sides;
}

class Desktop {
public:
    Desktop(int gpu, const char* graph, const unsigned char* weights, const char* cache, Size frame, int shorter, Colour colour)
        : network_(gpu, graph, weights, cache), frame_(frame), small_(network_size(frame, shorter)), colour_(colour),
          words_((frame.width * frame.height + 2 * (frame.width / 2) * (frame.height / 2) + 3) / 4),
          shrink_(network_.program(SHRINK_YUV, 8, 8)), moment_(network_.program(MOMENT, 8, 8)), blend_(network_.program(BLEND_YUV, 64, 1)) {
        given_.create(words_, 4u, 1, network_.options.staging_vkallocator);
        if (given_.empty()) throw Failure{"there is no memory for a frame"};
        network_.remember();
    }

    void push(const unsigned char* yuv) {
        std::swap(taken_[0], taken_[1]);
        Taken& now = taken_[1];
        const ncnn::Option& options = network_.options;
        std::memcpy(given_.mapped_ptr(), yuv, bytes());
        given_.allocator->flush(given_.data);
        ncnn::VkCompute command(network_.device);
        now.frame.release();
        command.record_clone(given_, now.frame, options);
        look(now, command);
        finish(command);
    }

    /// Looks for motion at another size from now on, in the frames already here too.
    void resize(int shorter) {
        const Size size = network_size(frame_, shorter);
        if (size == small_) return;
        small_ = size;
        ncnn::VkCompute command(network_.device);
        for (Taken& taken : taken_)
            if (!taken.frame.empty()) look(taken, command);
        finish(command);
    }

    void draw(float t, unsigned char* yuv) {
        const ncnn::Option& options = network_.options;
        ncnn::VkCompute command(network_.device);
        ncnn::VkMat moment, made;
        moment.create(small_.width, small_.height, 1, network_.element, 1, options.blob_vkallocator);
        made.create(words_, 4u, 1, options.blob_vkallocator);
        if (moment.empty() || made.empty()) throw Failure{"the card has no memory for a frame"};
        command.record_pipeline(moment_.get(), {moment}, std::vector<ncnn::VkImageMat>{}, {whole(small_.width), whole(small_.height), real(t)}, area(small_.width, small_.height));
        const ncnn::VkMat pictures[2] = {taken_[0].picture, taken_[1].picture}, features[2] = {taken_[0].features, taken_[1].features};
        const Motion found = network_.motion(pictures, features, moment, command);
        // Rows of a width every card can run over at once.
        const int row = 4096;
        command.record_pipeline(blend_.get(), {taken_[0].frame, taken_[1].frame, found.flow, found.mask, made}, std::vector<ncnn::VkImageMat>{},
            {whole(frame_.width), whole(frame_.height), whole(small_.width), whole(small_.height), whole(static_cast<int>(found.flow.cstep)), whole(row)},
            area(row, (words_ + row - 1) / row));
        ncnn::Mat fetched;
        command.record_clone(made, fetched, options);
        finish(command);
        std::memcpy(yuv, fetched.data, bytes());
    }

    Size small() const { return small_; }
    const char* card() const { return network_.device->info.device_name(); }

private:
    size_t bytes() const { return static_cast<size_t>(frame_.width) * frame_.height + 2 * static_cast<size_t>(frame_.width / 2) * (frame_.height / 2); }

    /// Makes the small picture of a frame and finds its features.
    void look(Taken& taken, ncnn::VkCompute& command) {
        taken.picture = ncnn::VkMat();
        taken.picture.create(small_.width, small_.height, 3, network_.element, 1, network_.options.blob_vkallocator);
        if (taken.picture.empty()) throw Failure{"the card has no memory for a frame"};
        command.record_pipeline(shrink_.get(), {taken.frame, taken.picture}, std::vector<ncnn::VkImageMat>{},
            {whole(frame_.width), whole(frame_.height), whole(small_.width), whole(small_.height), whole(static_cast<int>(taken.picture.cstep)),
             real(colour_.rv), real(colour_.gu), real(colour_.gv), real(colour_.bu)},
            area(small_.width, small_.height));
        taken.features = network_.features(taken.picture, command);
    }

    static void finish(ncnn::VkCompute& command) {
        if (command.submit_and_wait() != 0) throw Failure{"the graphics card stopped answering"};
    }

    Network network_;
    const Size frame_;
    Size small_;
    const Colour colour_;
    const int words_;
    Program shrink_, moment_, blend_;
    ncnn::VkMat given_;
    Taken taken_[2];
};

}  // namespace

}  // namespace neural

extern "C" {

using neural::Desktop;

void* neural_open(int gpu, const char* graph, const unsigned char* weights, const char* cache, int width, int height, int shorter, const float* colour, char* error, int room) {
    void* made = nullptr;
    neural::guarded(error, room, [&] { made = new Desktop(gpu, graph, weights, cache, {width, height}, shorter, {colour[0], colour[1], colour[2], colour[3]}); });
    return made;
}

bool neural_push(void* engine, const unsigned char* yuv, char* error, int room) {
    return neural::guarded(error, room, [&] { static_cast<Desktop*>(engine)->push(yuv); });
}

bool neural_draw(void* engine, float t, unsigned char* yuv, char* error, int room) {
    return neural::guarded(error, room, [&] { static_cast<Desktop*>(engine)->draw(t, yuv); });
}

bool neural_resize(void* engine, int shorter, char* error, int room) {
    return neural::guarded(error, room, [&] { static_cast<Desktop*>(engine)->resize(shorter); });
}

void neural_about(void* engine, int* width, int* height, char* card, int room) {
    const auto* desktop = static_cast<const Desktop*>(engine);
    *width = desktop->small().width;
    *height = desktop->small().height;
    std::snprintf(card, static_cast<size_t>(room), "%s", desktop->card());
}

void neural_close(void* engine) { delete static_cast<Desktop*>(engine); }

}
