//! Where a frame of the new video falls between the frames of the old one.

/// A position this close to a source frame is that frame.
const SNAP: f64 = 1e-3;

/// Frame `k` at `out_rate`, counted in source frames at `rate`: the one before it and how far on it lies. Kept exact, so a
/// long video doesn't drift.
pub fn place(k: i64, rate: (i64, i64), out_rate: (i64, i64)) -> (i64, f64) {
    let (numerator, denominator) = (k * rate.0 * out_rate.1, rate.1 * out_rate.0);
    let before = numerator / denominator;
    let t = (numerator % denominator) as f64 / denominator as f64;
    if t > 1.0 - SNAP {
        (before + 1, 0.0)
    } else if t < SNAP {
        (before, 0.0)
    } else {
        (before, t)
    }
}

/// As many frames as the video lasts at the new rate.
pub fn total(frames: i64, rate: (i64, i64), out_rate: (i64, i64)) -> i64 {
    frames * out_rate.0 * rate.1 / (out_rate.1 * rate.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATES: [(i64, i64); 7] = [(24000, 1001), (24, 1), (25, 1), (30000, 1001), (30, 1), (12500, 1000), (60, 1)];
    const OUT: [(i64, i64); 6] = [(48, 1), (60, 1), (60000, 1001), (120, 1), (165, 1), (600, 1)];

    #[test]
    fn frames_never_go_back_and_stay_inside_the_video() {
        for rate in RATES {
            for out_rate in OUT {
                let frames = 5000;
                let mut last = -1.0;
                for k in 0..total(frames, rate, out_rate) {
                    let (before, t) = place(k, rate, out_rate);
                    let at = before as f64 + t;
                    assert!(at > last && (0.0..1.0).contains(&t) && before <= frames, "{k} of {rate:?} to {out_rate:?} is at {at}");
                    last = at;
                }
            }
        }
    }

    #[test]
    fn an_hour_in_it_is_still_exact() {
        let (rate, out_rate) = ((24000, 1001), (60, 1));
        let hour = 3600 * 60;
        let (before, t) = place(hour, rate, out_rate);
        let exact = 3600.0 * 24000.0 / 1001.0;
        assert!((before as f64 + t - exact).abs() < 1e-6);
    }
}
