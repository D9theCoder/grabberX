//! The plan of `plan.rs`, built into Direct3D textures and dispatches.

use std::path::Path;

use windows::Win32::Graphics::Direct3D11::{ID3D11Buffer, ID3D11ComputeShader, ID3D11SamplerState};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_R8_UNORM, DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R16_FLOAT, DXGI_FORMAT_R16G16_FLOAT, DXGI_FORMAT_R16G16B16A16_FLOAT,
};

use crate::dll;
use crate::gpu::{Edge, Gpu, Pass, Result, Tex, layout_of};
use crate::plan::{Buffer, Constants, Format, Plan, Quality, Sampler, Step, shaders};

pub struct Generator {
    /// The two newest source frames, RGBA.
    inputs: [Tex; 2],
    pub output: Tex,
    source: Vec<Vec<Pass>>,
    between: Vec<Vec<Pass>>,
    /// The three buffers whose contents change with each drawn frame.
    plain: ID3D11Buffer,
    first_gamma: ID3D11Buffer,
    first_delta: ID3D11Buffer,
    /// What carries over from frame to frame, blacked out once the first frame is in.
    state: Vec<Tex>,
    first_pushes: usize,
    period: u64,
    quality: Quality,
    count: u64,
}

impl Generator {
    pub fn new(gpu: &Gpu, dll: &Path, width: u32, height: u32, quality: Quality) -> Result<Self> {
        let wanted = shaders(quality.version, quality.performance);
        let ids: Vec<u32> = wanted.iter().map(|&(id, _)| id).collect();
        let code = dll::shaders(dll, &ids)?;
        let mut built: Vec<ID3D11ComputeShader> = Vec::with_capacity(code.len());
        for (code, (id, expected)) in code.iter().zip(wanted) {
            if layout_of(code)? != expected {
                return Err(format!("this version of Lossless Scaling is not supported (shader {id} has changed)."));
            }
            built.push(gpu.shader(code)?);
        }

        let plan = Plan::new(width, height, quality);
        let textures = plan
            .textures
            .iter()
            .map(|texture| {
                let format = match texture.format {
                    Format::Rgba8 => DXGI_FORMAT_R8G8B8A8_UNORM,
                    Format::R8 => DXGI_FORMAT_R8_UNORM,
                    Format::Rgba16F => DXGI_FORMAT_R16G16B16A16_FLOAT,
                    Format::R16F => DXGI_FORMAT_R16_FLOAT,
                    Format::Rg16F => DXGI_FORMAT_R16G16_FLOAT,
                };
                gpu.texture(texture.width, texture.height, format)
            })
            .collect::<Result<Vec<Tex>>>()?;

        let black = gpu.sampler(Edge::Border(0.0))?;
        let white = gpu.sampler(Edge::Border(1.0))?;
        let clamp = gpu.sampler(Edge::Clamp)?;
        let constants = |buffer: Buffer| {
            let made = gpu.constants(size_of::<Constants>() as u32)?;
            gpu.set_constants(&made, &quality.constants(buffer, 0.5));
            Result::Ok(made)
        };
        let still = constants(Buffer::Still)?;
        let middle = constants(Buffer::Middle)?;
        let (plain, first_gamma, first_delta) = (constants(Buffer::Plain)?, constants(Buffer::FirstGamma)?, constants(Buffer::FirstDelta)?);

        let pass = |step: &Step| Pass {
            shader: built[step.shader].clone(),
            inputs: step.inputs.iter().map(|input| input.and_then(|index| textures[index].srv.clone())).collect(),
            outputs: step.outputs.iter().map(|&index| textures[index].uav.clone()).collect(),
            samplers: step
                .samplers
                .iter()
                .map(|sampler| {
                    let state: &ID3D11SamplerState = match sampler {
                        Sampler::Black => &black,
                        Sampler::White => &white,
                        Sampler::Clamp => &clamp,
                    };
                    Some(state.clone())
                })
                .collect(),
            constants: step
                .buffer
                .map(|buffer| {
                    Some(match buffer {
                        Buffer::Still => still.clone(),
                        Buffer::Middle => middle.clone(),
                        Buffer::Plain => plain.clone(),
                        Buffer::FirstGamma => first_gamma.clone(),
                        Buffer::FirstDelta => first_delta.clone(),
                    })
                })
                .into_iter()
                .collect(),
            groups: step.groups,
        };
        let source = plan.source.iter().map(|steps| steps.iter().map(&pass).collect()).collect();
        let between = plan.between.iter().map(|steps| steps.iter().map(&pass).collect()).collect();

        Ok(Self {
            inputs: [textures[plan.inputs[0]].clone(), textures[plan.inputs[1]].clone()],
            output: textures[plan.output].clone(),
            source,
            between,
            plain,
            first_gamma,
            first_delta,
            state: plan.state.iter().map(|&index| textures[index].clone()).collect(),
            first_pushes: plan.first_pushes,
            period: plan.period(),
            quality,
            count: 0,
        })
    }

    /// Where the next source frame goes before [`Generator::push`].
    pub fn next_input(&self) -> &Tex {
        &self.inputs[(self.count % 2) as usize]
    }

    /// Takes in the first frame of a video, which `load` puts where it is told.
    pub fn start(&mut self, gpu: &Gpu, load: impl Fn(&Tex)) {
        for _ in 0..self.first_pushes {
            load(self.next_input());
            self.push(gpu);
        }
        for texture in &self.state {
            gpu.clear(texture);
        }
    }

    /// Takes in the frame now in [`Generator::next_input`].
    pub fn push(&mut self, gpu: &Gpu) {
        for pass in &self.source[(self.count % self.period) as usize] {
            gpu.run(pass);
        }
        self.count += 1;
    }

    /// Draws into `output`, once a frame is in, the frame a share `t` of the way from the last but one source frame to the last.
    pub fn draw(&self, gpu: &Gpu, t: f32) {
        for (buffer, kind) in [(&self.plain, Buffer::Plain), (&self.first_gamma, Buffer::FirstGamma), (&self.first_delta, Buffer::FirstDelta)] {
            gpu.set_constants(buffer, &self.quality.constants(kind, t));
        }
        for pass in &self.between[((self.count - 1) % self.period) as usize] {
            gpu.run(pass);
        }
    }
}
