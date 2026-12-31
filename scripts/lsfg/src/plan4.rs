//! The order LSFG 4's shaders run in and what each one reads and writes.
//!
//! Read from the shaders themselves: their named slots, the coordinates they sample at and what they add up. What they
//! don't tell was taken from how lsfg-vk 2.1.0 behaves, without its code: the most levels, which of them search for a
//! second motion, where 432 goes and which motion carries the scores (ADR-50).
//!
//! LSFG 4 does nearly all its work once per source frame, for both directions of time at once. Only the last shader
//! reads where the drawn frame lies, so every further frame between the same two is almost free. There is one set of
//! weights, so no performance mode.

use super::{Buffer, Format, Plan, Sampler, Step, Textures, some, with};

/// After this many source frames the bindings repeat: two frames of history.
const PERIOD: usize = 2;
/// The finest levels, which also search for a second motion, such as that of what lies behind.
const SECOND_FLOW_LEVELS: usize = 3;
/// Mipmaps the first shader makes. The second one makes the smaller ones.
const FIRST_MIPS: usize = 7;

/// A shader's resource id in the DLL and how many places it has for `[constant buffers, samplers, inputs, outputs]`. Three use
/// only the second place for a sampler.
#[rustfmt::skip]
pub const SHADERS: [(u32, [usize; 4]); 32] = [
    (401, [1, 2, 1, 8]), // mipmaps
    (402, [0, 2, 1, 3]),
    (403, [0, 2, 4, 2]), // carry the scores over to the other frame
    (404, [1, 2, 13, 1]), // generate
    (405, [0, 2, 9, 3]), // first motion
    (406, [0, 1, 3, 4]),
    (407, [0, 1, 4, 4]),
    (408, [0, 1, 4, 4]),
    (409, [0, 1, 4, 4]),
    (410, [0, 2, 5, 1]),
    (411, [0, 2, 9, 4]), // second motion
    (412, [0, 1, 4, 4]),
    (413, [0, 1, 4, 4]),
    (414, [0, 1, 4, 4]),
    (415, [0, 2, 5, 1]),
    (416, [0, 1, 1, 2]), // features
    (417, [0, 1, 2, 2]),
    (418, [0, 1, 4, 2]),
    (419, [0, 1, 2, 4]),
    (420, [0, 1, 6, 4]),
    (421, [0, 1, 4, 4]),
    (422, [0, 2, 10, 2]), // scores of the two motions
    (423, [0, 1, 2, 2]),
    (424, [0, 1, 2, 2]),
    (425, [0, 1, 2, 2]),
    (426, [0, 2, 4, 2]),
    (427, [0, 1, 4, 2]), // what stands still
    (428, [0, 1, 3, 2]),
    (429, [0, 1, 2, 2]),
    (430, [0, 1, 2, 2]),
    (431, [0, 1, 2, 2]),
    (432, [0, 2, 4, 4]), // resize
];
/// Both samplers of every shader. LSFG 3.1 reads black or white outside the picture; here that costs 5 dB along the
/// edges of real video, and one pair serves every shader.
const SAMPLERS: &[Sampler] = &[Sampler::Clamp, Sampler::Clamp];
/// The first shader's id: a shader's place in [`SHADERS`] is its id less this.
const FIRST: usize = 401;

/// What the shaders of one level use in turn, for one direction of time.
struct Scratch {
    quarter: [Vec<usize>; 2],
    eighth: [Vec<usize>; 2],
    spill: Vec<usize>,
}

/// What one level of the pyramid keeps, and what its shaders use in turn. Named by size: a half, a quarter and an
/// eighth of the level's own picture.
struct Level {
    half: [Vec<usize>; 2],
    /// The features at half size, which the finest level keeps for the last two frames.
    half_features: [Vec<usize>; 2],
    /// One per direction, so that the card can work on both at once.
    scratch: [Scratch; 2],
    /// The last two frames' features.
    features: [Vec<usize>; 2],
    /// Per direction: the motion, the second motion, and the two scores.
    flow: [usize; 2],
    second_flow: Option<[usize; 2]>,
    scores: [Vec<usize>; 2],
}

/// How often the picture can be halved before too little is left to compare.
fn level_count(flow: (u32, u32)) -> usize {
    let shorter = flow.0.min(flow.1).max(1) as f32;
    (shorter.log2().ceil() as i32 - 2).clamp(6, 10) as usize
}

fn halved(size: (u32, u32)) -> (u32, u32) {
    (size.0.div_ceil(2), size.1.div_ceil(2))
}

struct Steps<'a> {
    list: Vec<Step>,
    textures: &'a Textures,
}

impl Steps<'_> {
    /// One dispatch of shader `id` over the whole of `outputs[over]`, which each thread group covers `tile` of.
    fn run(&mut self, id: usize, inputs: Vec<Option<usize>>, outputs: &[usize], tile: (u32, u32)) {
        let size = self.textures.0[outputs[0]];
        self.dispatch(id, None, inputs, outputs, (size.width.div_ceil(tile.0), size.height.div_ceil(tile.1)));
    }

    fn dispatch(&mut self, id: usize, buffer: Option<Buffer>, inputs: Vec<Option<usize>>, outputs: &[usize], groups: (u32, u32)) {
        self.list.push(Step { shader: id - FIRST, buffer, samplers: SAMPLERS, inputs, outputs: outputs.to_vec(), groups });
    }
}

const SQUARE: (u32, u32) = (8, 8);
const WIDE: (u32, u32) = (8, 4);

pub fn plan(width: u32, height: u32, flow_scale: f32) -> Plan {
    let mut textures = Textures(Vec::new());
    let inputs = [textures.one(width, height, Format::Rgba8), textures.one(width, height, Format::Rgba8)];
    let output = textures.one(width, height, Format::Rgba8);
    // Where a shader writes something nobody reads: outside a texture this small, nothing is written. One per output,
    // because Direct3D drops every output of a pass that has the same texture in two, and none shared by passes that
    // could run at the same time.
    let spill = [textures.one(1, 1, Format::Rgba8), textures.one(1, 1, Format::Rgba8)];

    let inverse = 1.0 / flow_scale;
    let flow = ((width as f32 / inverse) as u32, (height as f32 / inverse) as u32);
    let levels = level_count(flow);
    let mip_size = |i: usize| (flow.0.div_ceil(1 << i), flow.1.div_ceil(1 << i));
    let mips: Vec<usize> = (0..levels).map(|i| textures.one(mip_size(i).0, mip_size(i).1, Format::Rgba8)).collect();

    let pyramid: Vec<Level> = (0..levels)
        .map(|i| {
            let half = halved(mip_size(i));
            let quarter = halved(half);
            let eighth = halved(quarter);
            let mut rgba = |count: usize, size: (u32, u32)| textures.many(count, size.0, size.1);
            let half_now = rgba(2, half);
            let half_features = if i == 0 { [half_now, rgba(2, half)] } else { [half_now.clone(), half_now] };
            let half = [rgba(2, half), rgba(2, half)];
            let mut scratch = || Scratch { quarter: [rgba(4, quarter), rgba(4, quarter)], eighth: [rgba(4, eighth), rgba(4, eighth)], spill: rgba(2, (1, 1)) };
            let scratch = [scratch(), scratch()];
            let features = [rgba(4, quarter), rgba(4, quarter)];
            let mut one = |format| textures.one(quarter.0, quarter.1, format);
            Level {
                half,
                half_features,
                scratch,
                features,
                flow: [one(Format::Rg16F), one(Format::Rg16F)],
                second_flow: (i < SECOND_FLOW_LEVELS).then(|| [one(Format::Rg16F), one(Format::Rg16F)]),
                scores: [vec![one(Format::R16F), one(Format::R16F)], vec![one(Format::R16F), one(Format::R16F)]],
            }
        })
        .collect();
    let finest = &pyramid[0];

    let at = |textures: &Textures, like: usize| (textures.0[like].width, textures.0[like].height);
    let (half, quarter) = (at(&textures, finest.half[0][0]), at(&textures, finest.features[0][0]));
    let still = textures.one(half.0, half.1, Format::R8);
    // Read before it is written, so it carries what stood still from frame to frame.
    let still_state = textures.one(half.0, half.1, Format::R16F);
    let carried = [textures.one(quarter.0, quarter.1, Format::R16F), textures.one(quarter.0, quarter.1, Format::R16F)];

    let mut source = Vec::new();
    let mut between = Vec::new();
    for newest in 0..PERIOD {
        let previous = 1 - newest;
        let mut steps = Steps { list: Vec::new(), textures: &textures };

        // The first output is a copy of the frame, for a program whose frame is gone by the time it is drawn from.
        let mut made: Vec<usize> = [spill[0]].into_iter().chain(mips.iter().copied().take(FIRST_MIPS)).collect();
        made.extend(&spill[1..=FIRST_MIPS + 1 - made.len()]);
        steps.dispatch(401, Some(Buffer::Still), vec![Some(inputs[newest])], &made, (flow.0.div_ceil(64), flow.1.div_ceil(64)));
        if levels > FIRST_MIPS {
            let last = mips[FIRST_MIPS - 1];
            let mut made = mips[FIRST_MIPS..].to_vec();
            made.extend(&spill[..3 - made.len()]);
            let size = at(&textures, last);
            steps.dispatch(402, None, vec![Some(last)], &made, (size.0.div_ceil(8), size.1.div_ceil(8)));
        }

        for (&mip, level) in mips.iter().zip(&pyramid) {
            let ([first, second], [d, e]) = (&level.half, &level.scratch[0].quarter);
            let kept = &level.half_features[newest];
            steps.run(416, vec![Some(mip)], first, SQUARE);
            steps.run(417, some(first), second, SQUARE);
            steps.run(418, with(some(first), &some(second)), kept, SQUARE);
            steps.run(419, some(kept), d, SQUARE);
            steps.run(420, with(some(kept), &some(d)), e, SQUARE);
            steps.run(421, some(e), &level.features[newest], SQUARE);
        }

        let ([a, _], [d, e]) = (&finest.half, &finest.scratch[0].quarter);
        let halves = &finest.half_features;
        steps.run(427, with(some(&halves[previous]), &some(&halves[newest])), a, SQUARE);
        steps.run(428, with(some(a), &[Some(still_state)]), &d[..2], SQUARE);
        steps.run(429, some(&d[..2]), &e[..2], SQUARE);
        steps.run(430, some(&e[..2]), &d[..2], SQUARE);
        steps.run(431, some(&d[..2]), &[still, still_state], SQUARE);

        // Direction 0 looks from the newest frame at the previous one, direction 1 the other way round.
        let looks = [(previous, newest), (newest, previous)];
        for (i, level) in pyramid.iter().enumerate().rev() {
            let coarser = pyramid.get(i + 1);
            let both = |(other, own): (usize, usize)| with(some(&level.features[other]), &some(&level.features[own]));
            for (direction, &look) in looks.iter().enumerate() {
                let Scratch { quarter: [d, e], eighth: [p, q], .. } = &level.scratch[direction];
                let hint = coarser.map(|level| level.flow[direction]);
                steps.run(405, with(both(look), &[hint]), &d[..3], WIDE);
                steps.run(406, some(&d[..3]), p, WIDE);
                steps.run(407, some(p), q, WIDE);
                steps.run(408, some(q), p, WIDE);
                steps.run(409, some(p), q, WIDE);
                steps.run(432, some(q), e, WIDE);
                steps.run(410, with(some(e), &[hint]), &[level.flow[direction]], WIDE);
            }
            if let Some(second) = level.second_flow {
                for (direction, &look) in looks.iter().enumerate() {
                    let Scratch { quarter: [d, e], eighth: [p, q], .. } = &level.scratch[direction];
                    let hint = coarser.and_then(|level| level.second_flow).map(|flow| flow[direction]);
                    steps.run(411, with(both(look), &[hint]), d, WIDE);
                    steps.run(412, some(d), p, WIDE);
                    steps.run(413, some(p), q, WIDE);
                    steps.run(414, some(q), p, WIDE);
                    steps.run(432, some(p), e, WIDE);
                    steps.run(415, with(some(e), &[hint]), &[second[direction]], WIDE);
                }
            }
            for (direction, &look) in looks.iter().enumerate() {
                let Scratch { quarter: [d, e], eighth: [p, q], spill } = &level.scratch[direction];
                // The coarsest level that has a second motion doesn't score it yet.
                let second = level.second_flow.filter(|_| i + 1 < SECOND_FLOW_LEVELS).map(|flow| flow[direction]);
                let hint = coarser.map_or([None, None], |level| [Some(level.scores[direction][0]), Some(level.scores[direction][1])]);
                steps.run(422, with(both(look), &[Some(level.flow[direction]), second]), &d[..2], WIDE);
                steps.run(423, some(&d[..2]), &p[..2], WIDE);
                steps.run(424, some(&p[..2]), &q[..2], WIDE);
                steps.run(425, some(&q[..2]), &p[..2], WIDE);
                steps.run(432, vec![Some(p[0]), Some(p[1]), None, None], &[e[0], e[1], spill[0], spill[1]], WIDE);
                steps.run(426, with(some(&e[..2]), &hint), &level.scores[direction], WIDE);
            }
        }

        let second = finest.second_flow.unwrap_or(finest.flow);
        let score = |which: usize| [Some(finest.scores[0][which]), Some(finest.scores[1][which])];
        steps.run(403, with(some(&second), &score(1)), &carried, (16, 16));
        source.push(steps.list);

        let mut steps = Steps { list: Vec::new(), textures: &textures };
        let mut read = vec![Some(inputs[previous]), Some(inputs[newest])];
        read.extend(some(&finest.flow));
        read.extend(some(&second));
        read.extend(score(0));
        read.extend(score(1));
        read.extend(some(&carried));
        read.push(Some(still));
        steps.dispatch(404, Some(Buffer::Plain), read, &[output], textures.groups(output, 16));
        between.push(steps.list);
    }
    Plan { textures: textures.0, inputs, output, source, between, first_pushes: 1, state: vec![still_state] }
}
