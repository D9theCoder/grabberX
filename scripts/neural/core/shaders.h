// The small programs around the network, in ncnn's dialect of GLSL: the PC's three, then the phone's. Positions are always whole floats: a phone's
// 16-bit ones can't tell two neighbouring pixels apart past the 2048th.
#pragma once

// A frame as the network sees it: RGB from 0 to 1, each pixel the mean of what it covers in the frame.
static const char SHRINK_YUV[] = R"(
#version 450
layout (binding = 0) readonly buffer frame_blob { uint frame[]; };
layout (binding = 1) writeonly buffer small_blob { sfp small_data[]; };
layout (push_constant) uniform parameter {
    int w; int h; int sw; int sh; int cstep;
    float rv; float gu; float gv; float bu;
} p;

uint raw(int i) { return (frame[i >> 2] >> ((i & 3) * 8)) & 255u; }

float plane(int base, int w, int h, vec2 at) {
    vec2 low = floor(at);
    vec2 part = at - low;
    ivec2 a = clamp(ivec2(low), ivec2(0), ivec2(w - 1, h - 1));
    ivec2 b = clamp(ivec2(low) + 1, ivec2(0), ivec2(w - 1, h - 1));
    float top = mix(float(raw(base + a.y * w + a.x)), float(raw(base + a.y * w + b.x)), part.x);
    float bottom = mix(float(raw(base + b.y * w + a.x)), float(raw(base + b.y * w + b.x)), part.x);
    return mix(top, bottom, part.y);
}

void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    if (at.x >= p.sw || at.y >= p.sh) return;
    vec2 scale = vec2(p.w, p.h) / vec2(p.sw, p.sh);
    int cw = p.w / 2, ch = p.h / 2, luma = p.w * p.h;
    int taps = clamp(int(ceil(max(scale.x, scale.y))), 1, 8);
    vec3 sum = vec3(0.0);
    for (int j = 0; j < taps; j++)
        for (int i = 0; i < taps; i++) {
            vec2 centre = (vec2(at) + (vec2(i, j) + 0.5) / float(taps)) * scale;
            sum += vec3(plane(0, p.w, p.h, centre - 0.5), plane(luma, cw, ch, centre * 0.5 - 0.5), plane(luma + cw * ch, cw, ch, centre * 0.5 - 0.5));
        }
    vec3 yuv = sum / float(taps * taps);
    float y = (yuv.x - 16.0) / 219.0, u = (yuv.y - 128.0) / 224.0, v = (yuv.z - 128.0) / 224.0;
    vec3 rgb = clamp(vec3(y + p.rv * v, y - p.gu * u - p.gv * v, y + p.bu * u), 0.0, 1.0);
    int to = at.y * p.sw + at.x;
    buffer_st1(small_data, to, afp(rgb.r));
    buffer_st1(small_data, to + p.cstep, afp(rgb.g));
    buffer_st1(small_data, to + 2 * p.cstep, afp(rgb.b));
}
)";

// The moment to draw, as the plane the network takes it in.
static const char MOMENT[] = R"(
#version 450
layout (binding = 0) writeonly buffer moment_blob { sfp moment[]; };
layout (push_constant) uniform parameter { int w; int h; float t; } p;

void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    if (at.x >= p.w || at.y >= p.h) return;
    buffer_st1(moment, at.y * p.w + at.x, afp(p.t));
}
)";

// The network's motion and mask, laid over the whole frames. The planes are moved as they are, so what doesn't move comes
// out byte for byte as it went in. Four pixels at once, to write whole words.
static const char BLEND_YUV[] = R"(
#version 450
layout (binding = 0) readonly buffer before_blob { uint before[]; };
layout (binding = 1) readonly buffer after_blob { uint after[]; };
layout (binding = 2) readonly buffer flow_blob { sfp flow[]; };
layout (binding = 3) readonly buffer mask_blob { sfp mask[]; };
layout (binding = 4) writeonly buffer made_blob { uint made[]; };
layout (push_constant) uniform parameter { int w; int h; int sw; int sh; int cstep; int row; } p;

uint raw_before(int i) { return (before[i >> 2] >> ((i & 3) * 8)) & 255u; }
uint raw_after(int i) { return (after[i >> 2] >> ((i & 3) * 8)) & 255u; }

// Catmull-Rom. Two-tap filtering would blur every frame made beside the sharp ones it stands between.
vec4 weights(float t) {
    return vec4(((-0.5 * t + 1.0) * t - 0.5) * t, (1.5 * t - 2.5) * t * t + 1.0, ((-1.5 * t + 2.0) * t + 0.5) * t, (0.5 * t - 0.5) * t * t);
}

#define PLANE(name, raw) \
float name(int base, int w, int h, vec2 at) { \
    vec2 low = floor(at); \
    vec4 wx = weights(at.x - low.x), wy = weights(at.y - low.y); \
    ivec4 xs = clamp(ivec4(low.x) + ivec4(-1, 0, 1, 2), 0, w - 1); \
    ivec4 ys = clamp(ivec4(low.y) + ivec4(-1, 0, 1, 2), 0, h - 1); \
    float sum = 0.0; \
    for (int j = 0; j < 4; j++) { \
        int from = base + ys[j] * w; \
        sum += wy[j] * dot(wx, vec4(raw(from + xs.x), raw(from + xs.y), raw(from + xs.z), raw(from + xs.w))); \
    } \
    return sum; \
}
PLANE(plane_before, raw_before)
PLANE(plane_after, raw_after)

void main() {
    int word = int(gl_GlobalInvocationID.y) * p.row + int(gl_GlobalInvocationID.x);
    int cw = p.w / 2, ch = p.h / 2, luma = p.w * p.h, size = luma + 2 * cw * ch;
    if (int(gl_GlobalInvocationID.x) >= p.row || word * 4 >= size) return;
    uint four = 0u;
    for (int k = 0; k < 4 && word * 4 + k < size; k++) {
        int i = word * 4 + k, base = 0, w = p.w, h = p.h;
        if (i >= luma) {
            w = cw; h = ch;
            base = i >= luma + cw * ch ? luma + cw * ch : luma;
        }
        vec2 at = vec2((i - base) % w, (i - base) / w);
        vec2 there = clamp((at + 0.5) * vec2(p.sw, p.sh) / vec2(w, h) - 0.5, vec2(0.0), vec2(p.sw - 1, p.sh - 1));
        ivec2 a = ivec2(there), b = min(a + 1, ivec2(p.sw - 1, p.sh - 1));
        vec2 part = there - vec2(a);
        ivec4 from = ivec4(a.y * p.sw + a.x, a.y * p.sw + b.x, b.y * p.sw + a.x, b.y * p.sw + b.x);
        vec4 share = vec4((1.0 - part.x) * (1.0 - part.y), part.x * (1.0 - part.y), (1.0 - part.x) * part.y, part.x * part.y);
        vec4 moved = vec4(0.0);
        float seen = 0.0;
        for (int c = 0; c < 4; c++) {
            moved += share[c] * vec4(buffer_ld1(flow, from[c]), buffer_ld1(flow, from[c] + p.cstep), buffer_ld1(flow, from[c] + 2 * p.cstep), buffer_ld1(flow, from[c] + 3 * p.cstep));
            seen += share[c] * float(buffer_ld1(mask, from[c]));
        }
        moved *= vec4(vec2(w, h) / vec2(p.sw, p.sh), vec2(w, h) / vec2(p.sw, p.sh));
        seen = 1.0 / (1.0 + exp(-seen));
        float value = mix(plane_after(base, w, h, at + moved.zw), plane_before(base, w, h, at + moved.xy), seen);
        four |= uint(clamp(value + 0.5, 0.0, 255.0)) << (k * 8);
    }
    made[word] = four;
}
)";

// The phone's three, whose frames are pictures. A sampler reads four pixels at once, which its card is fast at.

static const char SHRINK_PICTURE[] = R"(
#version 450
layout (local_size_x = 8, local_size_y = 8) in;
layout (binding = 0) uniform highp sampler2D frame;
layout (binding = 1) writeonly buffer small_blob { sfp small_data[]; };
layout (push_constant) uniform parameter { int w; int h; int sw; int sh; int cstep; } p;

void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    if (at.x >= p.sw || at.y >= p.sh) return;
    vec2 scale = vec2(p.w, p.h) / vec2(p.sw, p.sh);
    int taps = clamp(int(ceil(max(scale.x, scale.y))), 1, 4);
    vec3 sum = vec3(0.0);
    for (int j = 0; j < taps; j++)
        for (int i = 0; i < taps; i++)
            sum += textureLod(frame, (vec2(at) + (vec2(i, j) + 0.5) / float(taps)) / vec2(p.sw, p.sh), 0.0).rgb;
    vec3 rgb = sum / float(taps * taps);
    int to = at.y * p.sw + at.x;
    buffer_st1(small_data, to, afp(rgb.r));
    buffer_st1(small_data, to + p.cstep, afp(rgb.g));
    buffer_st1(small_data, to + 2 * p.cstep, afp(rgb.b));
}
)";

// The frame's brightness in a few pixels, for the processor to find cuts by.
static const char THUMB_PICTURE[] = R"(
#version 450
layout (local_size_x = 8, local_size_y = 4) in;
layout (binding = 0) uniform highp sampler2D frame;
layout (binding = 1) writeonly buffer thumb_blob { uint thumb[]; };
layout (push_constant) uniform parameter { int w; int h; } p;

void main() {
    ivec2 at = ivec2(gl_GlobalInvocationID.xy);
    if (at.x >= p.w || at.y >= p.h) return;
    vec3 rgb = textureLod(frame, (vec2(at) + 0.5) / vec2(p.w, p.h), 0.0).rgb;
    thumb[at.y * p.w + at.x] = uint(dot(rgb, vec3(0.299, 0.587, 0.114)) * 255.0 + 0.5);
}
)";

static const char BLEND_PICTURE[] = R"(
#version 450
layout (local_size_x = 8, local_size_y = 8) in;
layout (binding = 0) uniform highp sampler2D before;
layout (binding = 1) uniform highp sampler2D after;
layout (binding = 2) readonly buffer flow_blob { sfp flow[]; };
layout (binding = 3) readonly buffer mask_blob { sfp mask[]; };
layout (binding = 4, rgba8) uniform writeonly highp image2D made;
layout (push_constant) uniform parameter { int w; int h; int sw; int sh; int cstep; int mask_cstep; } p;

// Catmull-Rom in nine smoothed reads. Two-tap filtering would blur every frame made beside the sharp ones it stands between.
#define SHARP(name, picture) \
vec3 name(vec2 at) { \
    vec2 low = floor(at), t = at - low, size = vec2(p.w, p.h); \
    vec2 w0 = ((-0.5 * t + 1.0) * t - 0.5) * t, w1 = (1.5 * t - 2.5) * t * t + 1.0; \
    vec2 w2 = ((-1.5 * t + 2.0) * t + 0.5) * t, w3 = (0.5 * t - 0.5) * t * t, w12 = w1 + w2; \
    vec2 a = (low - 0.5) / size, b = (low + 0.5 + w2 / w12) / size, c = (low + 2.5) / size; \
    vec3 sum = textureLod(picture, vec2(b.x, b.y), 0.0).rgb * w12.x * w12.y; \
    sum += textureLod(picture, vec2(a.x, b.y), 0.0).rgb * w0.x * w12.y + textureLod(picture, vec2(c.x, b.y), 0.0).rgb * w3.x * w12.y; \
    sum += textureLod(picture, vec2(b.x, a.y), 0.0).rgb * w12.x * w0.y + textureLod(picture, vec2(b.x, c.y), 0.0).rgb * w12.x * w3.y; \
    sum += textureLod(picture, vec2(a.x, a.y), 0.0).rgb * w0.x * w0.y + textureLod(picture, vec2(c.x, a.y), 0.0).rgb * w3.x * w0.y; \
    sum += textureLod(picture, vec2(a.x, c.y), 0.0).rgb * w0.x * w3.y + textureLod(picture, vec2(c.x, c.y), 0.0).rgb * w3.x * w3.y; \
    return sum; \
}
SHARP(sharp_before, before)
SHARP(sharp_after, after)

void main() {
    ivec2 to = ivec2(gl_GlobalInvocationID.xy);
    if (to.x >= p.w || to.y >= p.h) return;
    vec2 at = vec2(to);
    vec2 there = clamp((at + 0.5) * vec2(p.sw, p.sh) / vec2(p.w, p.h) - 0.5, vec2(0.0), vec2(p.sw - 1, p.sh - 1));
    ivec2 a = ivec2(there), b = min(a + 1, ivec2(p.sw - 1, p.sh - 1));
    vec2 part = there - vec2(a);
    ivec4 from = ivec4(a.y * p.sw + a.x, a.y * p.sw + b.x, b.y * p.sw + a.x, b.y * p.sw + b.x);
    vec4 share = vec4((1.0 - part.x) * (1.0 - part.y), part.x * (1.0 - part.y), (1.0 - part.x) * part.y, part.x * part.y);
    vec4 moved = vec4(0.0);
    float seen = 0.0;
    for (int c = 0; c < 4; c++) {
        moved += share[c] * vec4(buffer_ld1(flow, from[c]), buffer_ld1(flow, from[c] + p.cstep), buffer_ld1(flow, from[c] + 2 * p.cstep), buffer_ld1(flow, from[c] + 3 * p.cstep));
        seen += share[c] * float(buffer_ld1(mask, from[c]));
    }
    moved *= (vec2(p.w, p.h) / vec2(p.sw, p.sh)).xyxy;
    seen = 1.0 / (1.0 + exp(-seen));
    imageStore(made, to, vec4(clamp(mix(sharp_after(at + moved.zw), sharp_before(at + moved.xy), seen), 0.0, 1.0), 1.0));
}
)";
