//! Which steps of a plan may run side by side on the card, and which textures have to be finished before the next ones
//! start. Decided once, when the plan is built, without any graphics API.

use std::collections::BTreeMap;

use crate::plan::Step;

/// What a wave does with a texture.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Use {
    Read,
    Written,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Barrier {
    pub texture: usize,
    pub from: Use,
    pub to: Use,
}

/// Steps that may run at the same time, because none touches what another of them writes.
#[derive(Default)]
pub struct Wave {
    /// Places in the list the wave was made from.
    pub steps: Vec<usize>,
    /// What must be over before this wave starts. Textures nothing in the list has touched yet aren't in it: whoever
    /// runs the list settles those with everything that ran before.
    pub barriers: Vec<Barrier>,
}

fn uses(step: &Step) -> impl Iterator<Item = (usize, Use)> {
    let read = step.inputs.iter().flatten().map(|&texture| (texture, Use::Read));
    read.chain(step.outputs.iter().map(|&texture| (texture, Use::Written)))
}

/// Puts each step into the earliest wave that comes after everything it depends on.
pub fn waves(steps: &[Step]) -> Vec<Wave> {
    // Per texture, the first wave that may read it, and the first that may write it.
    let mut free: BTreeMap<usize, (usize, usize)> = BTreeMap::new();
    let mut waves: Vec<Wave> = Vec::new();
    for (place, step) in steps.iter().enumerate() {
        let earliest = uses(step).filter_map(|(texture, use_)| {
            let &(readable, writable) = free.get(&texture)?;
            Some(if use_ == Use::Read { readable } else { writable })
        });
        let at = earliest.max().unwrap_or(0);
        for (texture, use_) in uses(step) {
            let (readable, writable) = free.entry(texture).or_default();
            *writable = (*writable).max(at + 1);
            if use_ == Use::Written {
                *readable = at + 1;
            }
        }
        if waves.len() <= at {
            waves.resize_with(at + 1, Wave::default);
        }
        waves[at].steps.push(place);
    }

    let mut last: BTreeMap<usize, Use> = BTreeMap::new();
    for wave in &mut waves {
        let now: BTreeMap<usize, Use> = wave.steps.iter().flat_map(|&place| uses(&steps[place])).collect();
        for (texture, to) in now {
            if let Some(from) = last.insert(texture, to)
                && (from, to) != (Use::Read, Use::Read)
            {
                wave.barriers.push(Barrier { texture, from, to });
            }
        }
    }
    waves
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{Version, tests::plans};

    fn touches(a: &Step, b: &Step) -> bool {
        a.outputs.iter().any(|output| b.inputs.contains(&Some(*output)) || b.outputs.contains(output))
    }

    #[test]
    fn dependent_steps_keep_their_order_and_have_a_barrier_between_them() {
        for (_, size, plan) in plans() {
            for steps in plan.source.iter().chain(&plan.between) {
                let waves = waves(steps);
                let mut wave_of = vec![usize::MAX; steps.len()];
                for (at, wave) in waves.iter().enumerate() {
                    for &place in &wave.steps {
                        assert_eq!(wave_of[place], usize::MAX, "a step runs once");
                        wave_of[place] = at;
                    }
                }
                assert!(!wave_of.contains(&usize::MAX), "every step runs");
                for (later, b) in steps.iter().enumerate() {
                    for (earlier, a) in steps[..later].iter().enumerate() {
                        if !touches(a, b) && !touches(b, a) {
                            continue;
                        }
                        let (from, to) = (wave_of[earlier], wave_of[later]);
                        assert!(from < to, "steps {earlier} and {later} at {size:?} share a texture");
                        for (texture, before) in uses(a) {
                            for (_, after) in uses(b).filter(|&(other, _)| other == texture) {
                                if (before, after) == (Use::Read, Use::Read) {
                                    continue;
                                }
                                let seen = waves[from + 1..=to].iter().flat_map(|wave| &wave.barriers).any(|barrier| {
                                    // A barrier from `Read` only waits; what was written must also be made visible.
                                    barrier.texture == texture && (before == Use::Read || barrier.from == Use::Written)
                                });
                                assert!(seen, "texture {texture} between steps {earlier} and {later} at {size:?}");
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn no_barrier_is_there_for_nothing() {
        for (_, _, plan) in plans() {
            for steps in plan.source.iter().chain(&plan.between) {
                for wave in waves(steps) {
                    for (at, barrier) in wave.barriers.iter().enumerate() {
                        assert_ne!((barrier.from, barrier.to), (Use::Read, Use::Read));
                        assert!(wave.barriers[..at].iter().all(|other| other.texture != barrier.texture));
                        assert!(wave.steps.iter().any(|&place| uses(&steps[place]).any(|(texture, _)| texture == barrier.texture)));
                    }
                }
            }
        }
    }

    /// The card stops once per wave, where it once stopped for every step.
    #[test]
    fn the_card_stops_far_less_often_than_there_are_steps() {
        for (quality, size, plan) in plans() {
            let count = |steps: &Vec<Step>| (steps.len(), waves(steps).len());
            for turn in 0..plan.source.len() {
                let ((source, source_waves), (between, between_waves)) = (count(&plan.source[turn]), count(&plan.between[turn]));
                let name = quality.version.name();
                match quality.version {
                    Version::Lsfg31 => {
                        assert_eq!((source, source_waves), (34, 10), "LSFG {name} at {size:?}");
                        assert_eq!((between, between_waves), (66, 41), "LSFG {name} at {size:?}");
                    }
                    Version::Lsfg4 => {
                        assert!(source_waves * 4 < source + 4, "LSFG {name} at {size:?}: {source_waves} waves for {source} steps");
                        assert_eq!((between, between_waves), (1, 1));
                    }
                }
            }
        }
    }

    /// The pictures the player shares are swapped in from outside, so the plan must leave them to whoever does that.
    #[test]
    fn shared_pictures_are_read_first_and_written_last() {
        for (_, _, plan) in plans() {
            for steps in plan.source.iter().chain(&plan.between) {
                let barriers = waves(steps).into_iter().flat_map(|wave| wave.barriers);
                assert!(barriers.into_iter().all(|barrier| !plan.inputs.contains(&barrier.texture) && barrier.texture != plan.output));
            }
        }
    }
}
