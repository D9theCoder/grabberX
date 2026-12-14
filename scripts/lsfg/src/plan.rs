//! The order LSFG 3.1's shaders run in and what each one reads and writes, without any graphics API, so that the PC's
//! Direct3D and the phone's Vulkan run the same plan.
//!
//! The shaders carry no description of this. It follows the framegen library of lsfg-vk 1.0.0 (MIT licence, copyright
//! 2025 lsfg-vk; see LICENSE.lsfg-vk.txt). Later versions of that project are under another licence: don't copy them.

const LEVELS: usize = 7;
/// Three frames of history times two input slots: after this many source frames the bindings repeat.
pub const PERIOD: u64 = 6;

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
    /// The size motion is searched at, as a share of the video's.
    pub flow_scale: f32,
    pub performance: bool,
    /// Lossless Scaling's HDR support: tells the shaders the colours are not ordinary ones.
    pub hdr: bool,
    /// Tell the coarsest level it has no earlier estimate. lsfg-vk 1.0.0 never does.
    pub first_iteration: bool,
}

/// The resource id and binding counts of each shader, in the order [`Step::shader`] counts them.
pub fn shaders(performance: bool) -> impl Iterator<Item = (u32, [usize; 4])> {
    SHADERS.iter().map(move |spec| if performance { (spec.2, spec.3) } else { (spec.0, spec.1) })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Rgba8,
    R8,
    Rgba16F,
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

/// What the shaders read from their one constant buffer.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Constants {
    input_offset: [u32; 2],
    first_iteration: u32,
    first_iteration_s: u32,
    advanced_colour_kind: u32,
    hdr: u32,
    resolution_inverse_scale: f32,
    /// Where the frame drawn lies between the two sources, 0 to 1.
    timestamp: f32,
    ui_threshold: f32,
    pad: [u32; 3],
}

impl Quality {
    /// What `buffer` holds while drawing the frame `t` of the way from one source frame to the next.
    pub fn constants(self, buffer: Buffer, t: f32) -> Constants {
        let (advanced_colour_kind, hdr) = if self.hdr { (2, 1) } else { (0, 0) };
        let base = Constants { advanced_colour_kind, hdr, resolution_inverse_scale: 1.0 / self.flow_scale, ui_threshold: 0.5, ..Default::default() };
        let first = u32::from(self.first_iteration);
        match buffer {
            Buffer::Still => base,
            Buffer::Middle => Constants { timestamp: 0.5, ..base },
            Buffer::Plain => Constants { timestamp: t, ..base },
            Buffer::FirstGamma => Constants { timestamp: t, first_iteration: first, ..base },
            Buffer::FirstDelta => Constants { timestamp: t, first_iteration_s: first, ..base },
        }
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
    /// What to run for source frame `n`, at `n % PERIOD`.
    pub source: Vec<Vec<Step>>,
    /// What to run for a frame drawn after source frame `n`, at `n % PERIOD`.
    pub between: Vec<Vec<Step>>,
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

            let mut steps = vec![step(
                MIPMAPS,
                Some(Buffer::Still),
                BLACK,
                vec![Some(inputs[(frame % 2) as usize])],
                &mips,
                (flow.0.div_ceil(64), flow.1.div_ceil(64)),
            )];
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
            let flows = vec![
                Some(inputs[((frame + 1) % 2) as usize]),
                Some(inputs[(frame % 2) as usize]),
                Some(gammas[LEVELS - 1].out1),
                Some(finest.out1),
                finest.out2,
            ];
            steps.push(step(GENERATE, Some(Buffer::Plain), BLACK_CLAMP, flows, &[output], textures.groups(output, 16)));
            between.push(steps);
        }

        debug_assert!(source.iter().chain(&between).flatten().all(|step| {
            let declared = shaders(quality.performance).nth(step.shader).map(|(_, layout)| layout);
            declared == Some([usize::from(step.buffer.is_some()), step.samplers.len(), step.inputs.len(), step.outputs.len()])
        }));
        Self { textures: textures.0, inputs, output, source, between }
    }
}
