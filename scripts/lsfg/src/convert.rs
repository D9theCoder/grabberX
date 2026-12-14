//! ffmpeg hands over and takes back YUV 4:2:0 planes; the frame generator works in RGBA.

use windows::Win32::Graphics::Direct3D11::{ID3D11ComputeShader, ID3D11Texture2D};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_R8_UNORM;
use windows::core::s;

use crate::gpu::{Edge, Gpu, Pass, Result, Tex};

const HEADER: &str = "
cbuffer Constants : register(b0) {
    float3 weights;
    float unused;
    uint2 size;
    uint2 chroma;
};
SamplerState linear_clamp : register(s0);
";

const TO_RGB: &str = "
Texture2D<float> plane_y : register(t0);
Texture2D<float> plane_u : register(t1);
Texture2D<float> plane_v : register(t2);
RWTexture2D<unorm float4> picture : register(u0);

[numthreads(8, 8, 1)]
void main(uint3 id : SV_DispatchThreadID) {
    if (any(id.xy >= size)) return;
    float y = (plane_y[id.xy] * 255.0 - 16.0) / 219.0;
    // H.264 sites chroma level with the left pixel of each pair and between the two rows.
    float2 at = (float2(id.xy) * 0.5 + float2(0.5, 0.25)) / float2(chroma);
    float cb = (plane_u.SampleLevel(linear_clamp, at, 0) * 255.0 - 128.0) / 224.0;
    float cr = (plane_v.SampleLevel(linear_clamp, at, 0) * 255.0 - 128.0) / 224.0;
    float r = y + 2.0 * (1.0 - weights.x) * cr;
    float b = y + 2.0 * (1.0 - weights.z) * cb;
    float g = (y - weights.x * r - weights.z * b) / weights.y;
    picture[id.xy] = float4(saturate(float3(r, g, b)), 1.0);
}
";

const TO_LUMA: &str = "
Texture2D<float4> picture : register(t0);
RWTexture2D<unorm float> plane_y : register(u0);

[numthreads(8, 8, 1)]
void main(uint3 id : SV_DispatchThreadID) {
    if (any(id.xy >= size)) return;
    plane_y[id.xy] = (16.0 + 219.0 * dot(weights, picture[id.xy].rgb)) / 255.0;
}
";

const TO_CHROMA: &str = "
Texture2D<float4> picture : register(t0);
RWTexture2D<unorm float> plane_u : register(u0);
RWTexture2D<unorm float> plane_v : register(u1);

float3 at(int x, int y) {
    return picture[clamp(int2(x, y), int2(0, 0), int2(size) - 1)].rgb;
}

[numthreads(8, 8, 1)]
void main(uint3 id : SV_DispatchThreadID) {
    if (any(id.xy >= chroma)) return;
    int2 p = int2(id.xy) * 2;
    float3 rgb = 0;
    for (int row = 0; row < 2; row++) {
        rgb += at(p.x - 1, p.y + row) + 2.0 * at(p.x, p.y + row) + at(p.x + 1, p.y + row);
    }
    rgb /= 8.0;
    float y = dot(weights, rgb);
    plane_u[id.xy] = (128.0 + 224.0 * (rgb.b - y) / (2.0 * (1.0 - weights.z))) / 255.0;
    plane_v[id.xy] = (128.0 + 224.0 * (rgb.r - y) / (2.0 * (1.0 - weights.x))) / 255.0;
}
";

#[repr(C)]
#[derive(Clone, Copy)]
struct Constants {
    weights: [f32; 3],
    unused: f32,
    size: [u32; 2],
    chroma: [u32; 2],
}

/// Video matrix coefficients, `[Kr, Kg, Kb]`.
pub fn weights(matrix: &str) -> Option<[f32; 3]> {
    match matrix {
        "bt709" => Some([0.2126, 0.7152, 0.0722]),
        "smpte170m" => Some([0.299, 0.587, 0.114]),
        _ => None,
    }
}

pub struct Converter {
    planes: [Tex; 3],
    constants: windows::Win32::Graphics::Direct3D11::ID3D11Buffer,
    sampler: windows::Win32::Graphics::Direct3D11::ID3D11SamplerState,
    to_rgb: ID3D11ComputeShader,
    to_luma: ID3D11ComputeShader,
    to_chroma: ID3D11ComputeShader,
    width: u32,
    height: u32,
}

/// Where one generated frame waits for the processor to read it.
pub struct Staging([ID3D11Texture2D; 3]);

impl Converter {
    pub fn new(gpu: &Gpu, width: u32, height: u32, weights: [f32; 3]) -> Result<Self> {
        let chroma = [width.div_ceil(2), height.div_ceil(2)];
        let plane = |w, h| gpu.texture(w, h, DXGI_FORMAT_R8_UNORM);
        let constants = gpu.constants(size_of::<Constants>() as u32)?;
        gpu.set_constants(&constants, &Constants { weights, unused: 0.0, size: [width, height], chroma });
        let compile = |body: &str| gpu.compile(&format!("{HEADER}{body}"), s!("main"));
        Ok(Self {
            planes: [plane(width, height)?, plane(chroma[0], chroma[1])?, plane(chroma[0], chroma[1])?],
            constants,
            sampler: gpu.sampler(Edge::Clamp)?,
            to_rgb: compile(TO_RGB)?,
            to_luma: compile(TO_LUMA)?,
            to_chroma: compile(TO_CHROMA)?,
            width,
            height,
        })
    }

    /// Bytes of one YUV 4:2:0 frame.
    pub fn frame_bytes(width: u32, height: u32) -> usize {
        (width * height + 2 * width.div_ceil(2) * height.div_ceil(2)) as usize
    }

    pub fn staging(&self, gpu: &Gpu) -> Result<Staging> {
        Ok(Staging([
            gpu.staging(&self.planes[0], DXGI_FORMAT_R8_UNORM)?,
            gpu.staging(&self.planes[1], DXGI_FORMAT_R8_UNORM)?,
            gpu.staging(&self.planes[2], DXGI_FORMAT_R8_UNORM)?,
        ]))
    }

    fn pass(&self, shader: &ID3D11ComputeShader, inputs: &[&Tex], outputs: &[&Tex], groups: (u32, u32)) -> Pass {
        Pass {
            shader: shader.clone(),
            inputs: inputs.iter().map(|tex| tex.srv.clone()).collect(),
            outputs: outputs.iter().map(|tex| tex.uav.clone()).collect(),
            samplers: vec![Some(self.sampler.clone())],
            constants: vec![Some(self.constants.clone())],
            groups,
        }
    }

    /// Converts one raw frame into `picture`.
    pub fn rgb(&self, gpu: &Gpu, frame: &[u8], picture: &Tex) {
        let [y, u, v] = &self.planes;
        let luma = (self.width * self.height) as usize;
        let chroma = (u.width * u.height) as usize;
        gpu.upload(y, &frame[..luma], y.width);
        gpu.upload(u, &frame[luma..luma + chroma], u.width);
        gpu.upload(v, &frame[luma + chroma..luma + 2 * chroma], v.width);
        gpu.run(&self.pass(&self.to_rgb, &[y, u, v], &[picture], (self.width.div_ceil(8), self.height.div_ceil(8))));
    }

    /// Converts `picture` to planes and sends them on their way to `staging`.
    pub fn yuv(&self, gpu: &Gpu, picture: &Tex, staging: &Staging) {
        let [y, u, v] = &self.planes;
        gpu.run(&self.pass(&self.to_luma, &[picture], &[y], (self.width.div_ceil(8), self.height.div_ceil(8))));
        gpu.run(&self.pass(&self.to_chroma, &[picture], &[u, v], (u.width.div_ceil(8), u.height.div_ceil(8))));
        for (to, from) in staging.0.iter().zip(&self.planes) {
            gpu.copy(to, from);
        }
    }

    /// Waits for the frame in `staging` and returns its bytes.
    pub fn read(&self, gpu: &Gpu, staging: &Staging) -> Result<Vec<u8>> {
        let mut bytes = Vec::with_capacity(Self::frame_bytes(self.width, self.height));
        for (from, plane) in staging.0.iter().zip(&self.planes) {
            gpu.read(from, plane.width, plane.height, &mut bytes)?;
        }
        Ok(bytes)
    }
}
