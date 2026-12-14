/// Whether two frames belong to different shots, judged by how much the spread of brightness and the pixels themselves
/// changed. Drawing between two shots would melt one into the other. `samples` are both frames' brightness at the same
/// places.
pub fn is_cut(samples: impl Iterator<Item = (u8, u8)>) -> bool {
    let (mut from, mut to) = ([0i64; 32], [0i64; 32]);
    let (mut difference, mut count) = (0i64, 0i64);
    for (a, b) in samples {
        from[usize::from(a >> 3)] += 1;
        to[usize::from(b >> 3)] += 1;
        difference += i64::from(a.abs_diff(b));
        count += 1;
    }
    let moved = from.iter().zip(&to).map(|(a, b)| (a - b).abs()).sum::<i64>() / 2;
    let mean = difference / count.max(1);
    mean > 70 || (mean > 22 && moved * 100 > count * 35)
}
