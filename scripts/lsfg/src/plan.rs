//! The order LSFG's shaders run in and what each one reads and writes, without any graphics API, so that the PC's
//! Direct3D and the phone's Vulkan run the same plan. LSFG 3.1's is in this file, LSFG 4's in `plan4.rs`.
//!
//! LSFG 3.1's shaders carry no description of this. It follows the framegen library of lsfg-vk 1.0.0 (MIT licence,
//! copyright 2025 lsfg-vk; see LICENSE.lsfg-vk.txt). Later versions of that project are under another licence: don't
//! copy them.

#[path = "plan4.rs"]
mod v4;

const LEVELS: usize = 7;
/// Three frames of history times two input slots: after this many source frames the bindings repeat.
const PERIOD: u64 = 6;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Version {
    Lsfg31,
    Lsfg4,
}

impl Version {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "3.1" => Some(Self::Lsfg31),
            "4" => Some(Self::Lsfg4),
            _ => None,
        }
    }

    #[allow(dead_code)]
    pub fn name(self) -> &'static str {
        match self {
            Self::Lsfg31 => "3.1",
            Self::Lsfg4 => "4",
        }
    }
}

/// A shader's resource id in the DLL and its `[constant buffers, samplers, inputs, outputs]`, per variant.
struct Spec(u32, [usize; 4], u32, [usize; 4]);

#[rustfmt::skip]
const SHADERS: [Spec; 26] = [
    Spec(255, [1, 1, 1, 7], 255, [1, 1, 1, 7]), // mipmaps
    Spec(267, [0, 1, 1, 2], 290, [0, 1, 1, 1]), // alpha 0..3
    Spec(268, [0, 1, 2, 2], 291, [0, 1, 1, 1]),
    Spec(269, [0, 1, 2, 4], 292, [0, 1, 1, 2]),
    Spec(270, [0, 1, 4, 4], 293, [0, 1, 2, 2]),
    Spec(275, [0, 1, 12, 2], 298, [0, 1, 6, 2]), // beta 0..4
    Spec(276, [0, 1, 2, 2], 299, [0, 1, 2, 2]),
    Spec(277, [0, 1, 2, 2], 300, [0, 1, 2, 2]),
    Spec(278, [0, 1, 2, 2], 301, [0, 1, 2, 2]),
    Spec(279, [1, 1, 2, 6], 302, [1, 1, 2, 6]),
    Spec(257, [1, 2, 9, 3], 280, [1, 2, 5, 3]), // gamma 0..4
    Spec(259, [0, 1, 3, 4], 282, [0, 1, 3, 2]),
    Spec(260, [0, 1, 4, 4], 283, [0, 1, 2, 2]),
    Spec(261, [0, 1, 4, 4], 284, [0, 1, 2, 2]),
    Spec(262, [1, 2, 6, 1], 285, [1, 2, 4, 1]),
    Spec(257, [1, 2, 9, 3], 280, [1, 2, 5, 3]), // delta 0..9
    Spec(263, [0, 1, 3, 4], 286, [0, 1, 3, 2]),
    Spec(264, [0, 1, 4, 4], 287, [0, 1, 2, 2]),
    Spec(265, [0, 1, 4, 4], 288, [0, 1, 2, 2]),
    Spec(266, [1, 2, 6, 1], 289, [1, 2, 4, 1]),
    Spec(258, [1, 2, 10, 2], 281, [1, 2, 6, 1]),
    Spec(271, [0, 1, 2, 2], 294, [0, 1, 1, 1]),
    Spec(272, [0, 1, 2, 2], 295, [0, 1, 1, 1]),
    Spec(273, [0, 1, 2, 2], 296, [0, 1, 1, 1]),
    Spec(274, [1, 2, 3, 1], 297, [1, 2, 2, 1]),
    Spec(256, [1, 2, 5, 1], 256, [1, 2, 5, 1]), // generate
];
const MIPMAPS: usize = 0;
const ALPHA: usize = 1;
const BETA: usize = 5;
const GAMMA: usize = 10;
const DELTA: usize = 15;
const GENERATE: usize = 25;

#[derive(Clone, Copy)]
pub struct Quality {
    pub version: Version,
    /// The size motion is searched at, as a share of the video's.
    pub flow_scale: f32,
    /// LSFG 3.1's lighter shaders. LSFG 4 has none.
    pub performance: bool,
    /// Lossless Scaling's HDR support: tells the shaders the colours are not ordinary ones.
    pub hdr: bool,
    /// Tell LSFG 3.1's coarsest level it has no earlier estimate. lsfg-vk 1.0.0 never does.
    pub first_iteration: bool,
}

/// The resource id and binding counts of each shader, in the order [`Step::shader`] counts them.
pub fn shaders(version: Version, performance: bool) -> Vec<(u32, [usize; 4])> {
    match version {
        Version::Lsfg31 => SHADERS.iter().map(|spec| if performance { (spec.2, spec.3) } else { (spec.0, spec.1) }).collect(),
        Version::Lsfg4 => v4::SHADERS.to_vec(),
    }
}

/// The resource ids of every shader `version` may run, each once.
#[allow(dead_code)]
pub fn shader_ids(version: Version) -> Vec<u32> {
    let mut ids: Vec<u32> = [false, true].iter().flat_map(|&performance| shaders(version, performance)).map(|(id, _)| id).collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Rgba8,
    R8,
    Rgba16F,
    R16F,
    Rg16F,
}

#[derive(Clone, Copy)]
pub struct Texture {
    pub width: u32,
    pub height: u32,
    pub format: Format,
}

#[derive(Clone, Copy)]
pub enum Sampler {
    /// Outside the picture reads as black.
    Black,
    /// Outside the picture reads as white.
    White,
    Clamp,
}

/// Which of the constant buffers a step reads.
#[derive(Clone, Copy)]
pub enum Buffer {
    Still,
    Middle,
    Plain,
    FirstGamma,
    FirstDelta,
}

/// What the shaders read from their one constant buffer, as either version lays it out.
pub type Constants = [u32; 12];

/// LSFG 3.1's layout. LSFG 4's is written out in [`Quality::constants`].
#[derive(Clone, Copy, Default)]
struct Constants31 {
    input_offset: [u32; 2],
    first_iteration: u32,
    first_iteration_s: u32,
    advanced_colour_kind: u32,
    hdr: u32,
    resolution_inverse_scale: f32,
    /// Where the frame drawn lies between the two sources, 0 to 1.
    timestamp: f32,
    ui_threshold: f32,
}

impl From<Constants31> for Constants {
    fn from(from: Constants31) -> Self {
        [
            from.input_offset[0],
            from.input_offset[1],
            from.first_iteration,
            from.first_iteration_s,
            from.advanced_colour_kind,
            from.hdr,
            from.resolution_inverse_scale.to_bits(),
            from.timestamp.to_bits(),
            from.ui_threshold.to_bits(),
            0,
            0,
            0,
        ]
    }
}

impl Quality {
    /// What `buffer` holds while drawing the frame `t` of the way from one source frame to the next.
    pub fn constants(self, buffer: Buffer, t: f32) -> Constants {
        let (advanced_colour_kind, hdr) = if self.hdr { (2, 1) } else { (0, 0) };
        let inverse = 1.0 / self.flow_scale;
        if self.version == Version::Lsfg4 {
            return [0, 0, advanced_colour_kind, hdr, inverse.to_bits(), t.to_bits(), 0, 0, 0, 0, 0, 0];
        }
        let base = Constants31 { advanced_colour_kind, hdr, resolution_inverse_scale: inverse, ui_threshold: 0.5, ..Default::default() };
        let first = u32::from(self.first_iteration);
        let chosen = match buffer {
            Buffer::Still => base,
            Buffer::Middle => Constants31 { timestamp: 0.5, ..base },
            Buffer::Plain => Constants31 { timestamp: t, ..base },
            Buffer::FirstGamma => Constants31 { timestamp: t, first_iteration: first, ..base },
            Buffer::FirstDelta => Constants31 { timestamp: t, first_iteration_s: first, ..base },
        };
        chosen.into()
    }
}

/// One dispatch. Textures are named by their place in [`Plan::textures`]; `None` reads as nothing.
pub struct Step {
    pub shader: usize,
    pub buffer: Option<Buffer>,
    pub samplers: &'static [Sampler],
    pub inputs: Vec<Option<usize>>,
    pub outputs: Vec<usize>,
    pub groups: (u32, u32),
}

pub struct Plan {
    pub textures: Vec<Texture>,
    /// The two newest source frames, RGBA.
    pub inputs: [usize; 2],
    pub output: usize,
    /// What to run for source frame `n`, at `n % period`.
    pub source: Vec<Vec<Step>>,
    /// What to run for a frame drawn after source frame `n`, at `n % period`.
    pub between: Vec<Vec<Step>>,
    /// How often the first frame goes in, standing in for the ones before it that the network also looks at.
    pub first_pushes: usize,
    /// Textures that carry something from frame to frame. They are black again once a first frame is in.
    pub state: Vec<usize>,
}

struct Textures(Vec<Texture>);

impl Textures {
    fn one(&mut self, width: u32, height: u32, format: Format) -> usize {
        self.0.push(Texture { width: width.max(1), height: height.max(1), format });
        self.0.len() - 1
    }

    fn many(&mut self, count: usize, width: u32, height: u32) -> Vec<usize> {
        (0..count).map(|_| self.one(width, height, Format::Rgba8)).collect()
    }

    fn groups(&self, texture: usize, tile: u32) -> (u32, u32) {
        let texture = self.0[texture];
        (texture.width.div_ceil(tile), texture.height.div_ceil(tile))
    }

    fn half(&self, texture: usize) -> (u32, u32) {
        self.groups(texture, 2)
    }
}

struct Alpha {
    temps: [Vec<usize>; 3],
    /// The last three source frames' features.
    out: [Vec<usize>; 3],
}

/// The textures of one gamma or delta level.
struct Level {
    first: Vec<usize>,
    second: Vec<usize>,
    out1: usize,
    out2: Option<usize>,
}

fn some(textures: &[usize]) -> Vec<Option<usize>> {
    textures.iter().copied().map(Some).collect()
}

fn with(mut list: Vec<Option<usize>>, extra: &[Option<usize>]) -> Vec<Option<usize>> {
    list.extend_from_slice(extra);
    list
}

const BLACK: &[Sampler] = &[Sampler::Black];
const WHITE: &[Sampler] = &[Sampler::White];
const BLACK_CLAMP: &[Sampler] = &[Sampler::Black, Sampler::Clamp];
const WHITE_CLAMP: &[Sampler] = &[Sampler::White, Sampler::Clamp];

fn step(shader: usize, buffer: Option<Buffer>, samplers: &'static [Sampler], inputs: Vec<Option<usize>>, outputs: &[usize], groups: (u32, u32)) -> Step {
    Step { shader, buffer, samplers, inputs, outputs: outputs.to_vec(), groups }
}

impl Plan {
    pub fn new(width: u32, height: u32, quality: Quality) -> Self {
        match quality.version {
            Version::Lsfg31 => Self::lsfg31(width, height, quality),
            Version::Lsfg4 => v4::plan(width, height, quality.flow_scale),
        }
    }

    /// After this many source frames the bindings repeat.
    pub fn period(&self) -> u64 {
        self.source.len() as u64
    }

    fn lsfg31(width: u32, height: u32, quality: Quality) -> Self {
        let mut textures = Textures(Vec::new());
        let inputs = [textures.one(width, height, Format::Rgba8), textures.one(width, height, Format::Rgba8)];
        let output = textures.one(width, height, Format::Rgba8);
        // The same float arithmetic as the library this follows, so the sizes come out the same.
        let inverse = 1.0 / quality.flow_scale;
        let flow = ((width as f32 / inverse) as u32, (height as f32 / inverse) as u32);
        let mips: Vec<usize> = (0..LEVELS).map(|i| textures.one(flow.0 >> i, flow.1 >> i, Format::R8)).collect();

        let (features, halves) = if quality.performance { (2, 1) } else { (4, 2) };
        let alphas: Vec<Alpha> = mips
            .iter()
            .map(|&mip| {
                let half = textures.half(mip);
                let quarter = (half.0.div_ceil(2), half.1.div_ceil(2));
                Alpha {
                    temps: [textures.many(halves, half.0, half.1), textures.many(halves, half.0, half.1), textures.many(features, quarter.0, quarter.1)],
                    out: [textures.many(features, quarter.0, quarter.1), textures.many(features, quarter.0, quarter.1), textures.many(features, quarter.0, quarter.1)],
                }
            })
            .collect();

        let extent = textures.0[alphas[0].out[0][0]];
        let beta_temps = [textures.many(2, extent.width, extent.height), textures.many(2, extent.width, extent.height)];
        let beta_out: Vec<usize> = (0..6).map(|i| textures.one(extent.width >> i, extent.height >> i, Format::R8)).collect();

        let level = |textures: &mut Textures, alpha: &Alpha, second_output: bool| {
            let size = textures.0[alpha.out[0][0]];
            let (w, h) = (size.width, size.height);
            Level {
                first: textures.many(4, w, h),
                second: textures.many(4, w, h),
                out1: textures.one(w, h, Format::Rgba16F),
                out2: second_output.then(|| textures.one(w, h, Format::Rgba16F)),
            }
        };
        let gammas: Vec<Level> = (0..LEVELS).map(|i| level(&mut textures, &alphas[LEVELS - 1 - i], false)).collect();
        let deltas: Vec<Level> = (4..LEVELS).map(|i| level(&mut textures, &alphas[LEVELS - 1 - i], true)).collect();

        let mut source = Vec::new();
        let mut between = Vec::new();
        for frame in 0..PERIOD {
            let (newest, previous, oldest) = ((frame % 3) as usize, ((frame + 2) % 3) as usize, ((frame + 1) % 3) as usize);

            let mut steps = vec![step(MIPMAPS, Some(Buffer::Still), BLACK, vec![Some(inputs[(frame % 2) as usize])], &mips, (flow.0.div_ceil(64), flow.1.div_ceil(64)))];
            for (&mip, alpha) in mips.iter().zip(&alphas).rev() {
                let [first, second, third] = &alpha.temps;
                let (half, quarter) = (textures.groups(first[0], 8), textures.groups(third[0], 8));
                steps.push(step(ALPHA, None, BLACK, vec![Some(mip)], first, half));
                steps.push(step(ALPHA + 1, None, BLACK, some(first), second, half));
                steps.push(step(ALPHA + 2, None, BLACK, some(second), third, quarter));
                steps.push(step(ALPHA + 3, None, BLACK, some(third), &alpha.out[newest], quarter));
            }
            let history = [oldest, previous, newest].iter().flat_map(|&slot| some(&alphas[0].out[slot])).collect();
            let [first, second] = &beta_temps;
            let tiles = textures.groups(first[0], 8);
            steps.push(step(BETA, None, WHITE, history, first, tiles));
            steps.push(step(BETA + 1, None, BLACK, some(first), second, tiles));
            steps.push(step(BETA + 2, None, BLACK, some(second), first, tiles));
            steps.push(step(BETA + 3, None, BLACK, some(first), second, tiles));
            steps.push(step(BETA + 4, Some(Buffer::Middle), BLACK, some(second), &beta_out, textures.groups(first[0], 32)));
            source.push(steps);

            let mut steps = Vec::new();
            // The two features a level compares, previous frame first.
            let pair = |alpha: &Alpha| [previous, newest].iter().flat_map(|&slot| some(&alpha.out[slot])).collect::<Vec<_>>();
            for i in 0..LEVELS {
                let alpha = &alphas[LEVELS - 1 - i];
                let gamma = &gammas[i];
                let coarser = (i > 0).then(|| gammas[i - 1].out1);
                let flow_hint = Some(beta_out[(LEVELS - 1 - i).min(5)]);
                let tiles = textures.groups(gamma.first[0], 8);
                let buffer = if i == 0 { Buffer::FirstGamma } else { Buffer::Plain };
                let (first, second) = (&gamma.first, &gamma.second[..features]);
                steps.push(step(GAMMA, Some(buffer), WHITE_CLAMP, with(pair(alpha), &[coarser]), &first[..3], tiles));
                steps.push(step(GAMMA + 1, None, BLACK, some(&first[..3]), second, tiles));
                steps.push(step(GAMMA + 2, None, BLACK, some(second), &first[..features], tiles));
                steps.push(step(GAMMA + 3, None, BLACK, some(&first[..features]), second, tiles));
                steps.push(step(GAMMA + 4, Some(buffer), BLACK_CLAMP, with(some(second), &[coarser, flow_hint]), &[gamma.out1], tiles));

                if i < 4 {
                    continue;
                }
                let j = i - 4;
                let delta = &deltas[j];
                let buffer = if j == 0 { Buffer::FirstDelta } else { Buffer::Plain };
                let coarser = (j > 0).then(|| gammas[i - 1].out1);
                let coarser1 = (j > 0).then(|| deltas[j - 1].out1);
                let coarser2 = if j > 0 { deltas[j - 1].out2 } else { None };
                let flow_hint = Some(beta_out[LEVELS - 1 - i]);
                let (first, second) = (&delta.first, &delta.second[..features]);
                steps.push(step(DELTA, Some(buffer), WHITE_CLAMP, with(pair(alpha), &[coarser]), &first[..3], tiles));
                steps.push(step(DELTA + 1, None, BLACK, some(&first[..3]), second, tiles));
                steps.push(step(DELTA + 2, None, BLACK, some(second), &first[..features], tiles));
                steps.push(step(DELTA + 3, None, BLACK, some(&first[..features]), second, tiles));
                steps.push(step(DELTA + 4, Some(buffer), BLACK_CLAMP, with(some(second), &[coarser, flow_hint]), &[delta.out1], tiles));
                let (first, second) = (&delta.first[..halves], &delta.second[..halves]);
                steps.push(step(DELTA + 5, Some(buffer), WHITE_CLAMP, with(pair(alpha), &[coarser, coarser1]), second, tiles));
                steps.push(step(DELTA + 6, None, BLACK, some(second), first, tiles));
                steps.push(step(DELTA + 7, None, BLACK, some(first), second, tiles));
                steps.push(step(DELTA + 8, None, BLACK, some(second), first, tiles));
                steps.push(step(DELTA + 9, Some(buffer), BLACK_CLAMP, with(some(first), &[coarser2]), delta.out2.as_slice(), tiles));
            }
            let finest = &deltas[deltas.len() - 1];
            let flows = vec![Some(inputs[((frame + 1) % 2) as usize]), Some(inputs[(frame % 2) as usize]), Some(gammas[LEVELS - 1].out1), Some(finest.out1), finest.out2];
            steps.push(step(GENERATE, Some(Buffer::Plain), BLACK_CLAMP, flows, &[output], textures.groups(output, 16)));
            between.push(steps);
        }

        Self { textures: textures.0, inputs, output, source, between, first_pushes: 3, state: Vec::new() }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Every plan the settings can ask for, over the sizes a video can have.
    pub fn plans() -> impl Iterator<Item = (Quality, (u32, u32), Plan)> {
        let kinds = [(Version::Lsfg31, false), (Version::Lsfg31, true), (Version::Lsfg4, false)];
        let sizes = [(64, 64), (65, 97), (360, 640), (854, 480), (1280, 720), (1920, 1080), (1080, 1920), (3840, 2160), (7680, 64), (7680, 7680)];
        kinds.into_iter().flat_map(move |(version, performance)| {
            sizes.into_iter().flat_map(move |size| {
                [0.25, 0.35, 0.5, 0.75, 1.0].into_iter().map(move |flow_scale| {
                    let quality = Quality { version, flow_scale, performance, hdr: false, first_iteration: false };
                    (quality, size, Plan::new(size.0, size.1, quality))
                })
            })
        })
    }

    #[test]
    fn every_step_binds_what_its_shader_declares() {
        for (quality, size, plan) in plans() {
            let shaders = shaders(quality.version, quality.performance);
            for step in plan.source.iter().chain(&plan.between).flatten() {
                let (id, [buffers, samplers, inputs, outputs]) = shaders[step.shader];
                assert_eq!([buffers, inputs, outputs], [usize::from(step.buffer.is_some()), step.inputs.len(), step.outputs.len()], "shader {id} at {size:?}");
                // A step may bind a sampler its shader doesn't ask for.
                assert!(samplers <= step.samplers.len(), "shader {id}");
                assert!(step.groups.0 > 0 && step.groups.1 > 0, "shader {id} at {size:?}");
            }
        }
    }

    /// Direct3D says nothing and writes nothing when a texture is an output twice, or an input as well.
    #[test]
    fn no_step_writes_a_texture_twice_or_reads_what_it_writes() {
        for (quality, size, plan) in plans() {
            for step in plan.source.iter().chain(&plan.between).flatten() {
                for (at, output) in step.outputs.iter().enumerate() {
                    assert!(!step.outputs[..at].contains(output), "shader {} of LSFG {} at {size:?}", step.shader, quality.version.name());
                    assert!(!step.inputs.contains(&Some(*output)), "shader {} of LSFG {} at {size:?}", step.shader, quality.version.name());
                }
            }
        }
    }

    #[test]
    fn every_shader_is_used() {
        for (quality, (width, height), plan) in plans() {
            let mut used = vec![false; shaders(quality.version, quality.performance).len()];
            plan.source.iter().chain(&plan.between).flatten().for_each(|step| used[step.shader] = true);
            let unused: Vec<u32> = shaders(quality.version, quality.performance).iter().zip(&used).filter(|(_, used)| !**used).map(|((id, _), _)| *id).collect();
            // The eighth level and up, which LSFG 4 needs only for a large picture, have a mipmap shader of their own.
            let small = quality.version == Version::Lsfg4 && width.min(height) as f32 * quality.flow_scale <= 512.0;
            assert_eq!(unused, if small { vec![402] } else { vec![] }, "LSFG {} at {width}x{height}, flow {}", quality.version.name(), quality.flow_scale);
        }
    }

    /// The phone binds the player's own pictures in place of `inputs` and `output`, with one set per picture and not per
    /// turn: the steps that touch them must be the same at every turn, but for which input is the newer one.
    #[test]
    fn one_step_reads_a_new_frame_and_one_draws() {
        for (_, _, plan) in plans() {
            let shared = |steps: &[Step], newest: usize| -> Vec<_> {
                let place = |texture: usize| match plan.inputs.iter().position(|&input| input == texture) {
                    Some(input) if input == newest => usize::MAX,
                    Some(_) => usize::MAX - 1,
                    None => texture,
                };
                let touches = |step: &&Step| step.inputs.iter().flatten().chain(&step.outputs).any(|texture| plan.inputs.contains(texture) || *texture == plan.output);
                let bindings = |step: &Step| (step.shader, step.inputs.iter().map(|input| input.map(place)).collect::<Vec<_>>(), step.outputs.clone());
                steps.iter().filter(touches).map(bindings).collect()
            };
            for turn in 0..plan.source.len() {
                let (source, between) = (shared(&plan.source[turn], turn % 2), shared(&plan.between[turn], turn % 2));
                assert_eq!((source.len(), between.len()), (1, 1));
                assert!(source[0].1 == [Some(usize::MAX)] && between[0].2 == [plan.output]);
                assert_eq!(source, shared(&plan.source[0], 0));
                assert_eq!(between, shared(&plan.between[0], 0));
            }
        }
    }

    /// Only what the first and the last shader of LSFG 4 read depends on the time, so more frames cost almost nothing.
    #[test]
    fn lsfg_4_draws_each_frame_with_one_shader() {
        for (_, _, plan) in plans().filter(|(quality, ..)| quality.version == Version::Lsfg4) {
            assert!(plan.between.iter().all(|steps| steps.len() == 1));
        }
    }
}
