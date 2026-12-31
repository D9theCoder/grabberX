//! Which source frames the network has seen, at which tier, and what it must run for the next one. Every tier has its
//! own textures, so changing tier builds nothing: the new tier is shown the last source frame first, in place of the
//! ones it missed, as a first frame stands in for the ones before a video.

use std::collections::VecDeque;

/// How a tier's plan takes in source frames: see `Plan::period` and `Plan::first_pushes`.
#[derive(Clone, Copy, Debug)]
pub struct Rhythm {
    pub period: u64,
    pub first_pushes: usize,
}

/// One run of a tier's source steps.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Run {
    /// The shared input it reads.
    pub slot: usize,
    pub turn: usize,
    /// What the tier carries from frame to frame is blacked out after this run.
    pub clears: bool,
}

/// What one source frame costs.
#[derive(PartialEq, Eq, Debug)]
pub struct Feed {
    pub tier: usize,
    pub runs: Vec<Run>,
    /// Inputs nothing will read any more.
    pub released: Vec<usize>,
}

/// What a drawn frame lies between.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Pair {
    pub tier: usize,
    pub turn: usize,
    pub previous: usize,
    pub newest: usize,
}

pub struct Frames {
    rhythms: Vec<Rhythm>,
    /// Runs of each tier so far.
    counts: Vec<u64>,
    selected: usize,
    /// The tier that took in the last source frame. The history of every other one is out of date.
    current: Option<usize>,
    /// The inputs still being read: the last source frame's, and the one's before it.
    held: VecDeque<usize>,
}

impl Frames {
    pub fn new(rhythms: Vec<Rhythm>) -> Self {
        Self { counts: vec![0; rhythms.len()], rhythms, selected: 0, current: None, held: VecDeque::new() }
    }

    /// The tier the next source frame goes to. Frames drawn before that still come from the last one.
    pub fn select(&mut self, tier: usize) -> bool {
        let known = tier < self.rhythms.len();
        if known {
            self.selected = tier;
        }
        known
    }

    #[allow(dead_code)]
    pub fn holds(&self, slot: usize) -> bool {
        self.held.contains(&slot)
    }

    /// Takes in the source frame in input `slot`. `prime` forgets the ones before it.
    pub fn push(&mut self, slot: usize, prime: bool) -> Feed {
        let tier = self.selected;
        let Rhythm { period, first_pushes } = self.rhythms[tier];
        let previous = self.held.back().copied().filter(|_| !prime);
        let mut runs = Vec::new();
        let mut run = |slot, clears| {
            runs.push(Run { slot, turn: (self.counts[tier] % period) as usize, clears });
            self.counts[tier] += 1;
        };
        match previous {
            None => (1..=first_pushes).for_each(|time| run(slot, time == first_pushes)),
            Some(previous) => {
                if self.current != Some(tier) {
                    let seeds = first_pushes.max(2) - 1;
                    (1..=seeds).for_each(|time| run(previous, time == seeds));
                }
                run(slot, false);
            }
        }
        self.current = Some(tier);

        let keep = if previous.is_some() { 1 } else { 0 };
        self.held.retain(|&held| held != slot);
        let released = self.held.drain(..self.held.len().saturating_sub(keep)).collect();
        self.held.push_back(slot);
        Feed { tier, runs, released }
    }

    /// The last two source frames, or the last one twice when it stands alone.
    pub fn pair(&self) -> Option<Pair> {
        let (tier, newest) = (self.current?, *self.held.back()?);
        let turn = ((self.counts[tier] - 1) % self.rhythms[tier].period) as usize;
        Some(Pair { tier, turn, previous: *self.held.front()?, newest })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LSFG31: Rhythm = Rhythm { period: 6, first_pushes: 3 };
    const LSFG4: Rhythm = Rhythm { period: 2, first_pushes: 1 };

    fn slots(feed: &Feed) -> Vec<usize> {
        feed.runs.iter().map(|run| run.slot).collect()
    }

    #[test]
    fn a_first_frame_stands_in_for_the_ones_before_it() {
        for rhythm in [LSFG31, LSFG4] {
            let mut frames = Frames::new(vec![rhythm; 2]);
            assert_eq!(frames.pair(), None);
            let feed = frames.push(0, true);
            assert_eq!(slots(&feed), vec![0; rhythm.first_pushes]);
            assert_eq!(feed.runs.iter().map(|run| run.clears).collect::<Vec<_>>(), (1..=rhythm.first_pushes).map(|n| n == rhythm.first_pushes).collect::<Vec<_>>());
            assert_eq!(frames.push(1, false).runs.len(), 1);
            let pair = frames.pair().unwrap();
            assert_eq!((pair.previous, pair.newest), (0, 1));
        }
    }

    /// A tier that sat out must see the last source frame before the next one, or it compares with an old picture.
    #[test]
    fn a_tier_that_was_away_is_shown_the_last_frame_first() {
        for (rhythm, seeds) in [(LSFG31, 2), (LSFG4, 1)] {
            let mut frames = Frames::new(vec![rhythm; 3]);
            frames.push(0, true);
            frames.push(1, false);
            for (tier, slot) in [(2, 2), (0, 3), (1, 4), (0, 0)] {
                let last = frames.pair().unwrap().newest;
                assert!(frames.select(tier));
                assert_eq!(frames.pair().unwrap().newest, last, "frames still to be drawn come from the old tier");
                let feed = frames.push(slot, false);
                assert_eq!(feed.tier, tier);
                assert_eq!(slots(&feed), [vec![last; seeds], vec![slot]].concat());
                assert!(feed.runs[seeds - 1].clears && !feed.runs[seeds].clears);
                let pair = frames.pair().unwrap();
                assert_eq!((pair.tier, pair.previous, pair.newest), (tier, last, slot));
            }
        }
    }

    #[test]
    fn choosing_the_tier_in_use_or_one_that_is_not_there_changes_nothing() {
        let mut frames = Frames::new(vec![LSFG31; 2]);
        frames.push(0, true);
        assert!(frames.select(1) && frames.select(0) && !frames.select(2));
        assert_eq!(slots(&frames.push(1, false)), [1]);
    }

    /// Every history of starts, frames and changes of tier, with inputs used in turn as the player does.
    #[test]
    fn turns_follow_each_other_and_only_the_last_two_inputs_are_held() {
        const INPUTS: usize = 5;
        const ACTIONS: usize = 4;
        for history in 0..ACTIONS.pow(7) {
            let mut frames = Frames::new(vec![LSFG31, LSFG31, LSFG4]);
            let mut next = [0u64; 3];
            let mut owned = Vec::new();
            for at in 0..7 {
                let action = history / ACTIONS.pow(at) % ACTIONS;
                if action > 0 {
                    frames.select(action - 1);
                }
                let slot = at as usize % INPUTS;
                assert!(!frames.holds(slot), "an input is drawn into only when it is given back");
                let feed = frames.push(slot, action == 0);
                for run in &feed.runs {
                    assert_eq!(run.turn as u64, next[feed.tier] % [6, 6, 2][feed.tier]);
                    next[feed.tier] += 1;
                }
                owned.push(slot);
                for slot in &feed.released {
                    let place = owned.iter().position(|held| held == slot).expect("only what was held is given back");
                    owned.remove(place);
                }
                assert!(owned.len() <= 2 && owned.iter().all(|&slot| frames.holds(slot)));
                let pair = frames.pair().unwrap();
                assert_eq!((pair.newest, pair.turn as u64), (slot, (next[feed.tier] - 1) % [6, 6, 2][feed.tier]));
            }
        }
    }
}
