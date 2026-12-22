//! The greedy guillotine packer, ported from the site's `cutting-core.js` and extended to finite,
//! mixed stock and group orientation.
//!
//! Every placement goes into the top-left corner of a free rectangle and splits that rectangle in
//! two with one edge-to-edge line (then the part's own piece once more), so every layout is a
//! guillotine tree by construction; the tree is recorded as it is built. Best-area fit across every
//! open stock item; a new item is opened only when no free rectangle takes the piece.

use crate::model::{
    Area, FirstCut, Len, Line, MAX_ITEMS_PER_MATERIAL, NodeKind, Rect, TreeNode, UnplacedReason,
};
use crate::problem::{GroupRule, Piece, Problem, Turn, fit};

/// How a free rectangle is split around a placed piece (the site's `SPLIT_RULES`, same order).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SplitRule {
    MaxMin,
    MaxMax,
    Vertical,
    Horizontal,
    ShorterLeftover,
    LongerLeftover,
    /// Not one of the site's: every placement takes one of the six rules above for itself, picked
    /// by the salt and the place. One rule for a whole pass cannot build a layout that needs a
    /// strip across the sheet here and a column there; the Thorough search draws salts to reach
    /// those. The pick is a fixed function of its inputs, so a salt always gives the same layout.
    Scatter(u64),
}

/// The site's six rules, in its order ([`SplitRule::Scatter`] is not among them).
pub(crate) const SPLIT_RULES: [SplitRule; 6] = [
    SplitRule::MaxMin,
    SplitRule::MaxMax,
    SplitRule::Vertical,
    SplitRule::Horizontal,
    SplitRule::ShorterLeftover,
    SplitRule::LongerLeftover,
];

/// The site's `SORT_ORDERS`, same order: largest first by some measure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SortOrder {
    Area,
    MaxSide,
    Width,
    Height,
    Perimeter,
}

pub(crate) const SORT_ORDERS: [SortOrder; 5] = [
    SortOrder::Area,
    SortOrder::MaxSide,
    SortOrder::Width,
    SortOrder::Height,
    SortOrder::Perimeter,
];

/// Sorts piece indices by `order`, stably, over a list already in area order (as the site does:
/// it sorts by area once and then by each strategy's key).
pub(crate) fn sort_pieces(pieces: &[Piece], idx: &mut [usize], order: SortOrder) {
    let key = |i: &usize| pieces[*i];
    match order {
        SortOrder::Area => idx.sort_by_key(|a| std::cmp::Reverse(key(a).area())),
        SortOrder::MaxSide => idx.sort_by(|a, b| {
            let (pa, pb) = (key(a), key(b));
            pb.w.max(pb.h)
                .cmp(&pa.w.max(pa.h))
                .then(pb.area().cmp(&pa.area()))
        }),
        SortOrder::Width => idx.sort_by(|a, b| {
            let (pa, pb) = (key(a), key(b));
            pb.w.cmp(&pa.w).then(pb.h.cmp(&pa.h))
        }),
        SortOrder::Height => idx.sort_by(|a, b| {
            let (pa, pb) = (key(a), key(b));
            pb.h.cmp(&pa.h).then(pb.w.cmp(&pa.w))
        }),
        SortOrder::Perimeter => idx.sort_by(|a, b| {
            let (pa, pb) = (key(a), key(b));
            (pb.w + pb.h).cmp(&(pa.w + pa.h))
        }),
    }
}

/// A piece on a stock item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Placed {
    /// Index into the problem's pieces.
    pub piece: usize,
    pub rect: Rect,
    pub rotated: bool,
}

/// One stock item being filled.
#[derive(Clone, Debug)]
pub(crate) struct Sheet {
    /// Index into the problem's rows.
    pub row: usize,
    /// Guillotine tree; node 0 is the work area. Free rectangles are `Waste` leaves.
    pub nodes: Vec<TreeNode>,
    /// Free rectangles (node indices), in the site's order.
    pub free: Vec<usize>,
    pub placed: Vec<Placed>,
    pub used_area: Area,
}

impl Sheet {
    pub fn new(row: usize, work: Rect) -> Self {
        Sheet {
            row,
            nodes: vec![TreeNode {
                rect: work,
                kind: NodeKind::Waste,
            }],
            free: vec![0],
            placed: Vec::new(),
            used_area: 0,
        }
    }

    /// The first-cut restriction applies to node 0 while it is still uncut.
    fn restriction(&self, node: usize, first_cut: FirstCut) -> FirstCut {
        if node == 0 { first_cut } else { FirstCut::Any }
    }
}

/// Per-pass orientation state of the groups: `None` while undecided.
pub(crate) type GroupState = Vec<Option<bool>>;

pub(crate) fn initial_groups(prob: &Problem) -> GroupState {
    prob.groups
        .iter()
        .map(|g| match g {
            GroupRule::Open => None,
            GroupRule::Fixed(t) => Some(*t),
        })
        .collect()
}

/// How a piece that may turn on its own ([`Turn::Free`]) lies in a free rectangle that takes it
/// both ways. The site knows only the first rule: there a free piece is never turned where it also
/// fits as typed, so a layout that needs it turned (five 500 × 800 parts on a 2490 × 1240 work
/// area: three upright and two turned, or all turned) is out of reach of every split rule and
/// sort order. The other rules are tried as further strategies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Lay {
    /// As typed when that fits, turned otherwise (the site's rule).
    Straight,
    /// Turned when that fits, as typed otherwise.
    Turned,
    /// The long side along X when that fits.
    Wide,
    /// The long side along Y when that fits.
    Tall,
    /// Whichever way leaves the narrower strip beside the piece in that rectangle (the shorter
    /// of the two remainders, as small as possible); as typed on a tie.
    Snug,
}

/// The orientations a piece may take now, in the order they are tried: `(w, h, rotated)`.
/// The site tries straight first and turns only when straight does not fit; a piece that turns
/// on its own follows the strategy's [`Lay`] instead (under [`Lay::Snug`] the order only breaks
/// a tie, see [`best_spot`]).
pub(crate) fn orientations(
    p: &Piece,
    groups: &GroupState,
    strategy: Strategy,
) -> ([(Len, Len, bool); 2], usize) {
    let straight = (p.w, p.h, false);
    let turned = (p.h, p.w, true);
    let turn_first = strategy.turn_first;
    match p.turn {
        Turn::Locked => ([straight, straight], 1),
        Turn::Free => {
            let turned_first = match strategy.lay {
                Lay::Straight | Lay::Snug => false,
                Lay::Turned => true,
                Lay::Wide => p.h > p.w,
                Lay::Tall => p.w > p.h,
            };
            if turned_first {
                ([turned, straight], 2)
            } else {
                ([straight, turned], 2)
            }
        }
        Turn::Group(g) => match groups[g] {
            Some(false) => ([straight, straight], 1),
            Some(true) => ([turned, turned], 1),
            None if turn_first => ([turned, straight], 2),
            None => ([straight, turned], 2),
        },
    }
}

/// A chosen spot for a piece.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Spot {
    pub free_pos: usize,
    pub w: Len,
    pub h: Len,
    pub rotated: bool,
    pub allow: (bool, bool),
    pub waste: Area,
}

/// Best-area fit within one sheet: the free rectangle that wastes least (first strictly smaller
/// wins), with the first orientation that fits it; under [`Lay::Snug`] a free piece takes the
/// orientation that fits that rectangle more tightly.
pub(crate) fn best_spot(
    prob: &Problem,
    sheet: &Sheet,
    piece: &Piece,
    groups: &GroupState,
    strategy: Strategy,
) -> Option<Spot> {
    let (orients, n) = orientations(piece, groups, strategy);
    let snug = strategy.lay == Lay::Snug && piece.turn == Turn::Free;
    let mut best: Option<Spot> = None;
    for (pos, &node) in sheet.free.iter().enumerate() {
        let free = sheet.nodes[node].rect;
        let restriction = sheet.restriction(node, prob.first_cut);
        // The orientation for this rectangle: (the shorter remainder beside the piece, the spot).
        let mut here: Option<(Len, Spot)> = None;
        for &(w, h, rotated) in &orients[..n] {
            if let Some(allow) = fit(&free, w, h, prob.kerf, prob.min_strip, restriction) {
                let gap = (free.w - w).min(free.h - h);
                if here.is_none_or(|(g, _)| gap < g) {
                    let spot = Spot {
                        free_pos: pos,
                        w,
                        h,
                        rotated,
                        allow,
                        waste: free.area() - w * h,
                    };
                    here = Some((gap, spot));
                }
                if !snug {
                    break;
                }
            }
        }
        if let Some((_, spot)) = here
            && best.is_none_or(|b| spot.waste < b.waste)
        {
            best = Some(spot);
        }
    }
    best
}

/// The site's choice between cutting the full-height strip first (`true`, vertical line first) or
/// the full-width strip first, for a `pw × ph` piece in `free`.
fn vertical_first(free: &Rect, pw: Len, ph: Len, kerf: Len, rule: SplitRule) -> bool {
    let right_w = free.w - pw - kerf;
    let below_h = free.h - ph - kerf;
    let area = |w: Len, h: Len| w.max(0) * h.max(0);
    let a = [area(right_w, free.h), area(pw, below_h)];
    let b = [area(right_w, ph), area(free.w, below_h)];
    let (min_a, max_a) = (a[0].min(a[1]), a[0].max(a[1]));
    let (min_b, max_b) = (b[0].min(b[1]), b[0].max(b[1]));
    match rule {
        SplitRule::MaxMin => min_a >= min_b,
        SplitRule::MaxMax => max_a >= max_b,
        SplitRule::Vertical => true,
        SplitRule::Horizontal => false,
        SplitRule::ShorterLeftover => (free.w - pw) > (free.h - ph),
        SplitRule::LongerLeftover => (free.w - pw) <= (free.h - ph),
        SplitRule::Scatter(salt) => {
            // Mixes the place into the salt, then SplitMix64's finisher.
            let mut z = salt;
            for v in [free.x, free.y, free.w, free.h, pw, ph] {
                z = (z ^ v as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
                z ^= z >> 29;
            }
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^= z >> 31;
            let pick = SPLIT_RULES[(z % SPLIT_RULES.len() as u64) as usize];
            vertical_first(free, pw, ph, kerf, pick)
        }
    }
}

fn push(nodes: &mut Vec<TreeNode>, rect: Rect) -> usize {
    nodes.push(TreeNode {
        rect,
        kind: NodeKind::Waste,
    });
    nodes.len() - 1
}

/// Places `piece` at `spot` and splits the free rectangle, recording the cuts in the tree.
pub(crate) fn commit(sheet: &mut Sheet, prob: &Problem, piece: usize, spot: Spot, rule: SplitRule) {
    let kerf = prob.kerf;
    let f = sheet.free[spot.free_pos];
    let free = sheet.nodes[f].rect;
    let (pw, ph) = (spot.w, spot.h);
    let right_w = free.w - pw - kerf;
    let below_h = free.h - ph - kerf;
    let cut_right = free.w > pw;
    let cut_below = free.h > ph;

    let mut v_first = vertical_first(&free, pw, ph, kerf, rule);
    match spot.allow {
        (true, false) => v_first = true,
        (false, true) => v_first = false,
        _ => {}
    }

    let placement = sheet.placed.len();
    sheet.placed.push(Placed {
        piece,
        rect: Rect::new(free.x, free.y, pw, ph),
        rotated: spot.rotated,
    });
    sheet.used_area += pw * ph;

    let nodes = &mut sheet.nodes;
    let (right, below);
    if v_first {
        let target = if cut_right {
            let l = push(nodes, Rect::new(free.x, free.y, pw, free.h));
            let r = (right_w > 0).then(|| {
                push(
                    nodes,
                    Rect::new(free.x + pw + kerf, free.y, right_w, free.h),
                )
            });
            nodes[f].kind = NodeKind::Split {
                line: Line::Vertical,
                at: free.x + pw,
                first: l,
                second: r,
            };
            right = r;
            l
        } else {
            right = None;
            f
        };
        if cut_below {
            let p = push(nodes, Rect::new(free.x, free.y, pw, ph));
            nodes[p].kind = NodeKind::Part { placement };
            let b = (below_h > 0)
                .then(|| push(nodes, Rect::new(free.x, free.y + ph + kerf, pw, below_h)));
            nodes[target].kind = NodeKind::Split {
                line: Line::Horizontal,
                at: free.y + ph,
                first: p,
                second: b,
            };
            below = b;
        } else {
            nodes[target].kind = NodeKind::Part { placement };
            below = None;
        }
    } else {
        let target = if cut_below {
            let t = push(nodes, Rect::new(free.x, free.y, free.w, ph));
            let b = (below_h > 0).then(|| {
                push(
                    nodes,
                    Rect::new(free.x, free.y + ph + kerf, free.w, below_h),
                )
            });
            nodes[f].kind = NodeKind::Split {
                line: Line::Horizontal,
                at: free.y + ph,
                first: t,
                second: b,
            };
            below = b;
            t
        } else {
            below = None;
            f
        };
        if cut_right {
            let p = push(nodes, Rect::new(free.x, free.y, pw, ph));
            nodes[p].kind = NodeKind::Part { placement };
            let r = (right_w > 0)
                .then(|| push(nodes, Rect::new(free.x + pw + kerf, free.y, right_w, ph)));
            nodes[target].kind = NodeKind::Split {
                line: Line::Vertical,
                at: free.x + pw,
                first: p,
                second: r,
            };
            right = r;
        } else {
            nodes[target].kind = NodeKind::Part { placement };
            right = None;
        }
    }
    // The site splices the new free rectangles in place of the used one: right, then below.
    let new_free: Vec<usize> = [right, below].into_iter().flatten().collect();
    sheet.free.splice(spot.free_pos..=spot.free_pos, new_free);
}

/// One greedy strategy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Strategy {
    pub rule: SplitRule,
    /// Open groups try the turned orientation first.
    pub turn_first: bool,
    /// How the pieces that turn on their own lie.
    pub lay: Lay,
}

/// Remaining items per row; `None` is unlimited.
pub(crate) type Remaining = Vec<Option<u32>>;

pub(crate) fn initial_remaining(prob: &Problem) -> Remaining {
    prob.rows.iter().map(|r| r.quantity).collect()
}

/// State of a pass: sheets, what is left of the stock, group decisions, and pieces left out.
#[derive(Clone, Debug)]
pub(crate) struct PackState {
    pub sheets: Vec<Sheet>,
    pub remaining: Remaining,
    pub groups: GroupState,
    pub unplaced: Vec<(usize, UnplacedReason)>,
}

impl PackState {
    pub fn new(prob: &Problem) -> Self {
        PackState {
            sheets: Vec::new(),
            remaining: initial_remaining(prob),
            groups: initial_groups(prob),
            unplaced: Vec::new(),
        }
    }
}

/// Sets a group's orientation from the piece just placed.
pub(crate) fn note_group(groups: &mut GroupState, piece: &Piece, rotated: bool) {
    if let Turn::Group(g) = piece.turn {
        groups[g].get_or_insert(rotated);
    }
}

/// Places one piece: best-area fit over the open sheets, else a new item from `stock_order`.
/// Returns false (and records why) when it stays unplaced. `nodes` counts placement attempts.
pub(crate) fn place_piece(
    prob: &Problem,
    st: &mut PackState,
    pi: usize,
    strategy: Strategy,
    stock_order: &[usize],
    nodes: &mut u64,
) -> bool {
    *nodes += 1;
    let piece = &prob.pieces[pi];
    let mut best: Option<(usize, Spot)> = None;
    for (si, sheet) in st.sheets.iter().enumerate() {
        if let Some(spot) = best_spot(prob, sheet, piece, &st.groups, strategy)
            && best.is_none_or(|(_, b)| spot.waste < b.waste)
        {
            best = Some((si, spot));
        }
    }
    if let Some((si, spot)) = best {
        commit(&mut st.sheets[si], prob, pi, spot, strategy.rule);
        note_group(&mut st.groups, piece, spot.rotated);
        return true;
    }
    if st.sheets.len() >= MAX_ITEMS_PER_MATERIAL {
        st.unplaced.push((pi, UnplacedReason::LimitReached));
        return false;
    }
    let mut exhausted = false;
    for &ri in stock_order {
        let row = &prob.rows[ri];
        let fresh = Sheet::new(ri, row.work);
        let Some(spot) = best_spot(prob, &fresh, piece, &st.groups, strategy) else {
            continue;
        };
        if st.remaining[ri] == Some(0) {
            exhausted = true;
            continue;
        }
        if let Some(n) = st.remaining[ri].as_mut() {
            *n -= 1;
        }
        let mut sheet = fresh;
        commit(&mut sheet, prob, pi, spot, strategy.rule);
        note_group(&mut st.groups, piece, spot.rotated);
        st.sheets.push(sheet);
        return true;
    }
    let reason = if exhausted {
        UnplacedReason::StockExhausted
    } else {
        // It fits some row in its other orientation, which its group has ruled out.
        UnplacedReason::GroupOrientationConflict
    };
    st.unplaced.push((pi, reason));
    false
}

/// One greedy pass over `order`.
pub(crate) fn greedy(
    prob: &Problem,
    order: &[usize],
    strategy: Strategy,
    stock_order: &[usize],
    nodes: &mut u64,
) -> PackState {
    let mut st = PackState::new(prob);
    for &pi in order {
        place_piece(prob, &mut st, pi, strategy, stock_order, nodes);
    }
    st
}

/// Fills one fresh item of `row` from `order`, skipping what does not fit. Returns the sheet and
/// the pieces that stayed out.
pub(crate) fn fill_one(
    prob: &Problem,
    row: usize,
    order: &[usize],
    strategy: Strategy,
    groups: &GroupState,
    nodes: &mut u64,
) -> (Sheet, GroupState, Vec<usize>) {
    let mut sheet = Sheet::new(row, prob.rows[row].work);
    let mut groups = groups.clone();
    let mut out = Vec::new();
    for &pi in order {
        *nodes += 1;
        let piece = &prob.pieces[pi];
        match best_spot(prob, &sheet, piece, &groups, strategy) {
            Some(spot) => {
                commit(&mut sheet, prob, pi, spot, strategy.rule);
                note_group(&mut groups, piece, spot.rotated);
            }
            None => out.push(pi),
        }
    }
    (sheet, groups, out)
}

#[cfg(test)]
mod tests {
    //! The site suite's `splitFreeRect` cases, on the tree the split records.
    use super::*;
    use crate::model::FirstCut;

    fn problem(kerf: Len) -> Problem {
        Problem {
            material: 0,
            kerf,
            min_strip: 0,
            first_cut: FirstCut::Any,
            rows: Vec::new(),
            pieces: vec![Piece {
                part: 0,
                w: 1,
                h: 1,
                turn: Turn::Locked,
            }],
            groups: Vec::new(),
            unplaced: Vec::new(),
        }
    }

    /// Places a `pw × ph` piece into a sheet whose only free rectangle is `free`.
    fn split(free: Rect, pw: Len, ph: Len, kerf: Len, rule: SplitRule) -> Sheet {
        let prob = problem(kerf);
        let mut sheet = Sheet::new(0, free);
        let allow = fit(&free, pw, ph, kerf, 0, FirstCut::Any).expect("fits");
        let spot = Spot {
            free_pos: 0,
            w: pw,
            h: ph,
            rotated: false,
            allow,
            waste: 0,
        };
        commit(&mut sheet, &prob, 0, spot, rule);
        sheet
    }

    fn cuts(sheet: &Sheet) -> Vec<(Line, Len)> {
        // Outermost first: the tree's own order from the root.
        let mut out = Vec::new();
        let mut stack = vec![0];
        while let Some(n) = stack.pop() {
            if let NodeKind::Split {
                line,
                at,
                first,
                second,
            } = sheet.nodes[n].kind
            {
                out.push((line, at));
                stack.extend(second);
                stack.push(first);
            }
        }
        out
    }

    #[test]
    fn every_split_rule_is_sound() {
        let free = Rect::new(100, 200, 9000, 6000);
        let kerf = 40;
        for rule in SPLIT_RULES {
            let sheet = split(free, 3000, 2500, kerf, rule);
            let leftovers: Vec<Rect> = sheet.free.iter().map(|&n| sheet.nodes[n].rect).collect();
            assert_eq!(leftovers.len(), 2, "{rule:?}");
            let piece_and_blade = Rect::new(free.x, free.y, 3000 + kerf, 2500 + kerf);
            let overlap = |a: &Rect, b: &Rect| {
                a.x < b.right() && b.x < a.right() && a.y < b.bottom() && b.y < a.bottom()
            };
            for r in &leftovers {
                assert!(
                    r.x >= free.x
                        && r.y >= free.y
                        && r.right() <= free.right()
                        && r.bottom() <= free.bottom()
                );
                assert!(
                    !overlap(r, &piece_and_blade),
                    "{rule:?}: leftover overlaps the piece or its kerf"
                );
            }
            assert!(!overlap(&leftovers[0], &leftovers[1]));
            let c = cuts(&sheet);
            assert_eq!(c.len(), 2);
            let full_height = leftovers.iter().any(|r| r.h == free.h);
            assert_eq!(
                c[0].0,
                if full_height {
                    Line::Vertical
                } else {
                    Line::Horizontal
                },
                "{rule:?}"
            );
        }
    }

    #[test]
    fn no_negative_leftovers_and_no_cut_without_a_remainder() {
        let s = split(
            Rect::new(0, 0, 4000, 4000),
            4000,
            1500,
            40,
            SplitRule::MaxMin,
        );
        assert!(
            s.free
                .iter()
                .all(|&n| s.nodes[n].rect.w > 0 && s.nodes[n].rect.h > 0)
        );

        let exact = split(
            Rect::new(0, 0, 4000, 3000),
            4000,
            3000,
            40,
            SplitRule::MaxMin,
        );
        assert!(exact.free.is_empty());
        assert!(cuts(&exact).is_empty());

        let one = split(
            Rect::new(0, 0, 4000, 3000),
            4000,
            1500,
            40,
            SplitRule::MaxMin,
        );
        assert_eq!(cuts(&one), vec![(Line::Horizontal, 1500)]);
    }

    #[test]
    fn the_cut_stays_when_the_remainder_is_thinner_than_the_blade() {
        // 398 in 400 with a 4 mm blade: no leftover, but the saw still has to bring it to 398.
        let v = split(
            Rect::new(0, 0, 4000, 3000),
            3980,
            3000,
            40,
            SplitRule::MaxMin,
        );
        assert!(v.free.is_empty());
        assert_eq!(cuts(&v), vec![(Line::Vertical, 3980)]);
        let h = split(
            Rect::new(0, 0, 4000, 3000),
            4000,
            2980,
            40,
            SplitRule::MaxMin,
        );
        assert!(h.free.is_empty());
        assert_eq!(cuts(&h), vec![(Line::Horizontal, 2980)]);
    }

    #[test]
    fn the_maxmin_rule_leaves_the_sites_hand_checked_leftovers() {
        let s = split(
            Rect::new(0, 0, 10000, 10000),
            6000,
            4000,
            0,
            SplitRule::MaxMin,
        );
        let left: Vec<Rect> = s.free.iter().map(|&n| s.nodes[n].rect).collect();
        assert_eq!(
            left,
            vec![
                Rect::new(6000, 0, 4000, 10000),
                Rect::new(0, 4000, 6000, 6000)
            ]
        );
    }
}
