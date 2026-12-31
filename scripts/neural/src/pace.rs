//! How large a picture the network looks at. Motion is found in a smaller picture than the video's own and laid over the
//! whole one, so a smaller picture costs some detail in the motion and none in the frames, and is much faster.

/// The shorter sides the network is run at, the largest first.
pub const SIDES: [u32; 6] = [1080, 720, 540, 432, 360, 288];
/// The part of the time a video gives that may go into its frames: the rest is for reading and encoding them.
const SHARE: f64 = 0.8;
/// Behind by this much, it can't keep up any more.
const LATE: f64 = 0.95;
/// Seconds of video looked at before it is called too slow: one slow moment is what the player's buffer is for.
const WINDOW: f64 = 2.0;

/// What to try for a video whose shorter side is `own`, when no more than `most` is wanted.
pub fn candidates(own: u32, most: u32) -> Vec<u32> {
    let most = most.min(own);
    std::iter::once(most).chain(SIDES.into_iter().filter(|&side| side < most)).collect()
}

/// Seconds the card takes over a source frame, and over a frame drawn.
#[derive(Clone, Copy)]
pub struct Cost {
    pub source: f64,
    pub drawn: f64,
}

/// Frames a second the network has to take in and draw.
#[derive(Clone, Copy)]
pub struct Need {
    pub source: f64,
    pub drawn: f64,
}

impl Need {
    /// For a video of `rate` made into one of `out_rate` that plays at `speed`. A frame that falls on a source frame isn't drawn.
    pub fn new(rate: (i64, i64), out_rate: (i64, i64), speed: f64) -> Self {
        let (step, whole) = (rate.0 * out_rate.1, rate.1 * out_rate.0);
        let period = whole / gcd(step, whole);
        let per_second = |(num, den): (i64, i64)| num as f64 / den as f64 * speed;
        Self { source: per_second(rate), drawn: per_second(out_rate) * (1.0 - 1.0 / period as f64) }
    }

    pub fn is_met(self, cost: Cost) -> bool {
        self.source * cost.source + self.drawn * cost.drawn <= SHARE
    }
}

fn gcd(a: i64, b: i64) -> i64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// Watches whether the frames keep up while the video plays.
#[derive(Default)]
pub struct Watch {
    worked: f64,
    played: f64,
}

impl Watch {
    /// After `worked` seconds of work on frames that play for `played`. True when a smaller size is due.
    pub fn add(&mut self, worked: f64, played: f64) -> bool {
        self.worked += worked;
        self.played += played;
        if self.played < WINDOW {
            return false;
        }
        let late = self.worked > self.played * LATE;
        *self = Self::default();
        late
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sides_only_get_smaller_and_never_pass_the_video_or_the_wish() {
        for own in [64, 288, 300, 480, 720, 1080, 2160] {
            for most in [288, 360, 540, 1080, 4320] {
                let sides = candidates(own, most);
                assert_eq!(sides[0], own.min(most));
                assert!(sides.windows(2).all(|pair| pair[0] > pair[1]), "{sides:?}");
            }
        }
    }

    #[test]
    fn frames_that_fall_on_a_source_frame_are_not_counted() {
        let close = |found: f64, wanted: f64| assert!((found - wanted).abs() < 1e-9, "{found}, not {wanted}");
        close(Need::new((24, 1), (60, 1), 1.0).drawn, 48.0);
        close(Need::new((24, 1), (120, 1), 1.0).drawn, 96.0);
        close(Need::new((30, 1), (60, 1), 1.0).drawn, 30.0);
        close(Need::new((24, 1), (96, 1), 0.25).drawn, 18.0);
        close(Need::new((60, 1), (60, 1), 1.0).drawn, 0.0);
        // 23.976 to 60 meets a source frame only once in a thousand seconds or so.
        assert!(Need::new((24000, 1001), (60, 1), 1.0).drawn > 59.9);
    }

    #[test]
    fn a_faster_card_never_gets_a_smaller_picture() {
        let need = Need::new((24, 1), (60, 1), 1.0);
        for ms in 1..60 {
            let cost = |ms: i32| Cost { source: 0.002, drawn: f64::from(ms) / 1000.0 };
            assert!(!need.is_met(cost(ms + 1)) || need.is_met(cost(ms)));
        }
    }

    #[test]
    fn it_is_late_only_when_a_whole_window_was() {
        let mut watch = Watch::default();
        assert!(!watch.add(1.5, 0.5));
        assert!(!watch.add(0.1, 1.0));
        assert!(!watch.add(0.1, 0.6), "1.7 s of work for 2.1 s of video is in time");
        assert!(!watch.add(1.0, 1.0));
        assert!(watch.add(1.0, 1.0));
        assert!(!watch.add(1.0, 1.0), "it starts afresh");
    }
}
