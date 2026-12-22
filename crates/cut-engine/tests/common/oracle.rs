//! A test-only exact answer for tiny jobs: the fewest sheets of one size that hold a handful of
//! pieces with guillotine cuts. Independent of the packer: it knows only sizes, the kerf and
//! whether a piece may turn.
//!
//! Any guillotine layout can be pushed to the top-left corner so that every cut separates two
//! blocks standing exactly one kerf apart. A block of pieces is then described by the bounding
//! boxes it can take, and two blocks join side by side (`w1 + kerf + w2`, the taller height) or
//! one above the other. The boxes of every subset are built from the boxes of its two halves, so
//! a subset fits the sheet exactly when it has a box inside the work area. Valid for no minimum
//! strip and any first cut (a remainder thinner than the blade is dust, as in the engine).

use cut_engine::Len;

/// A piece as it is typed, and whether it may be turned by 90°.
#[derive(Clone, Copy, Debug)]
pub struct OraclePiece {
    pub w: Len,
    pub h: Len,
    pub may_turn: bool,
}

/// Keeps the boxes no other box is at least as small as, both ways.
fn prune(mut boxes: Vec<(Len, Len)>) -> Vec<(Len, Len)> {
    boxes.sort_unstable();
    boxes.dedup();
    let mut out: Vec<(Len, Len)> = Vec::new();
    for b in boxes {
        // Sorted by width, then height: a box is dominated when an earlier one is no taller.
        if out.iter().all(|o| o.1 > b.1) {
            out.push(b);
        }
    }
    out
}

/// For every subset of `pieces` (a bit mask): whether it can be cut from one `work_w × work_h`
/// work area.
pub fn fits_one_sheet(pieces: &[OraclePiece], work_w: Len, work_h: Len, kerf: Len) -> Vec<bool> {
    let n = pieces.len();
    assert!(n <= 10, "the oracle is for tiny jobs");
    let full = 1usize << n;
    let inside = |b: &(Len, Len)| b.0 <= work_w && b.1 <= work_h;
    let mut boxes: Vec<Vec<(Len, Len)>> = vec![Vec::new(); full];
    for mask in 1..full {
        let mut found: Vec<(Len, Len)> = Vec::new();
        if mask.count_ones() == 1 {
            let p = &pieces[mask.trailing_zeros() as usize];
            found.push((p.w, p.h));
            if p.may_turn {
                found.push((p.h, p.w));
            }
        } else {
            // Every split into two halves once: the half with the lowest piece is `a`.
            let low = mask.isolate_lowest_one();
            let rest = mask ^ low;
            let mut sub = rest;
            loop {
                sub = (sub.wrapping_sub(1)) & rest;
                let a = low | sub;
                let b = mask ^ a;
                if b != 0 {
                    for &(aw, ah) in &boxes[a] {
                        for &(bw, bh) in &boxes[b] {
                            found.push((aw + kerf + bw, ah.max(bh)));
                            found.push((aw.max(bw), ah + kerf + bh));
                        }
                    }
                }
                if sub == 0 {
                    break;
                }
            }
        }
        found.retain(inside);
        boxes[mask] = prune(found);
    }
    boxes.iter().map(|b| !b.is_empty()).collect()
}

/// The fewest sheets that hold every piece, or `None` when some piece fits no sheet.
pub fn min_sheets(pieces: &[OraclePiece], work_w: Len, work_h: Len, kerf: Len) -> Option<u64> {
    let fits = fits_one_sheet(pieces, work_w, work_h, kerf);
    let full = fits.len();
    let mut best: Vec<Option<u64>> = vec![None; full];
    best[0] = Some(0);
    for mask in 1..full {
        let low = mask.isolate_lowest_one();
        let rest = mask ^ low;
        let mut sub = rest;
        loop {
            let s = low | sub;
            if fits[s]
                && let Some(b) = best[mask ^ s]
                && best[mask].is_none_or(|m| b + 1 < m)
            {
                best[mask] = Some(b + 1);
            }
            if sub == 0 {
                break;
            }
            sub = (sub - 1) & rest;
        }
    }
    best[full - 1]
}
