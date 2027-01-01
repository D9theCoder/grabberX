// RIFE 4.22 lite on ncnn: from two small pictures and a moment to where every pixel comes from.
#pragma once

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "gpu.h"
#include "net.h"
#include "pipeline.h"
#include "pipelinecache.h"

namespace neural {

/// What the library says went wrong, in words for a log.
struct Failure {
    std::string text;
};

/// The network's sides are whole multiples of this: it halves the picture five times.
constexpr int STEP = 32;

struct Size {
    int width = 0;
    int height = 0;
    bool operator==(const Size& other) const { return width == other.width && height == other.height; }
};

/// The size the network sees a frame at when its shorter side may be `shorter` pixels, never above the frame's own.
Size network_size(Size frame, int shorter);

struct Motion {
    /// Four planes: where to look in the frame before (x, y) and in the one after, in the small picture's pixels.
    ncnn::VkMat flow;
    /// How much of the frame before to take, before the sigmoid.
    ncnn::VkMat mask;
};

using Program = std::unique_ptr<ncnn::Pipeline>;

class Network {
public:
    /// `weights` stay the caller's until the constructor is back. `cache` is a file for the card's compiled programs, or empty.
    Network(int gpu, const char* graph, const unsigned char* weights, std::string cache);
    ~Network();

    Program program(const char* glsl, int local_x, int local_y) const;
    /// A picture's own features, looked at once however many frames are drawn from it.
    ncnn::VkMat features(const ncnn::VkMat& picture, ncnn::VkCompute& command) const;
    Motion motion(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment, ncnn::VkCompute& command) const;
    /// The same in short pieces of work, for a card that also has a screen to draw. `run` is given each piece recorded, and
    /// comes back once the card is done with it.
    Motion motion_in_pieces(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment, const std::function<void(ncnn::VkCompute&)>& run) const;
    /// Writes the compiled programs down when there are more than were read.
    void remember() const;

    ncnn::VulkanDevice* device;
    ncnn::Option options;
    size_t element;

private:
    ncnn::Extractor extractor() const;
    ncnn::Extractor looking_at(const ncnn::VkMat pictures[2], const ncnn::VkMat features[2], const ncnn::VkMat& moment) const;
    Motion found(ncnn::Extractor& looking, ncnn::VkCompute& command) const;

    ncnn::Net net_;
    std::unique_ptr<ncnn::PipelineCache> compiled_;
    std::string cache_;
};

}  // namespace neural
