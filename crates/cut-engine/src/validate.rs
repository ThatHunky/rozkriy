//! The independent validator.
//!
//! It reads only the job and the solution (the public model types) and calls nothing in the
//! packer or in [`crate::layout`]: work areas, guillotine structure, stages and totals are all
//! recomputed here from their definitions (see [`crate::model`]), so a bug in the packer cannot
//! hide behind the same bug here. It runs in every test and, in debug builds, on every result of
//! [`crate::solve`].
//!
//! What it checks:
//! * every pattern names an existing stock row of its material, with the row's sheet size and the
//!   work area its trims, kerf and trim reading give;
//! * every placement is an existing part of that material, at its typed size or turned size, not
//!   turned when locked (on a material with grain), and inside the work area;
//! * no two placements overlap or stand closer than the kerf in both directions;
//! * the placements alone form a guillotine partition with that kerf, whose first cut runs in the
//!   required direction;
//! * the reported tree is a guillotine tree of exactly those placements: every split runs edge to
//!   edge across its piece, the pieces after it are exactly what is left of the piece past the
//!   blade, every placement is one leaf, no waste leaf is thinner than the minimum strip;
//! * the cut sequence lists every split once with the right stage, position, offset and length,
//!   parents before children, the trim passes first; the leftovers are exactly the waste leaves;
//! * group orientation is the same across the whole solution;
//! * quantities add up (placed + unplaced = requested), stock rows are not over-used, every stock
//!   row has one stock-use entry that agrees with the patterns, and every figure of the totals, for
//!   the job and per material, agrees with the patterns and the unplaced list (areas, waste and its
//!   percentage, cuts, trims, largest leftover, edge band per band, unplaced count).

use std::collections::BTreeMap;

use crate::model::{
    Area, Cut, CutKind, FirstCut, Job, Len, Line, NodeKind, Pattern, Quantity, Rect, Rotation,
    Side, Solution, Totals,
};

/// One broken rule, with enough context to find it.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Violation {
    /// Index of the pattern, when the rule is about one.
    pub pattern: Option<usize>,
    pub message: String,
}

impl std::fmt::Display for Violation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.pattern {
            Some(p) => write!(f, "pattern {p}: {}", self.message),
            None => write!(f, "{}", self.message),
        }
    }
}

struct Report {
    out: Vec<Violation>,
    pattern: Option<usize>,
}

impl Report {
    fn fail(&mut self, message: String) {
        // Bound the list: one broken pattern can otherwise flood it.
        if self.out.len() < 200 {
            self.out.push(Violation {
                pattern: self.pattern,
                message,
            });
        }
    }
}

/// Checks a whole solution against its job. An empty list means it is valid.
pub fn validate(job: &Job, sol: &Solution) -> Vec<Violation> {
    let mut rep = Report {
        out: Vec::new(),
        pattern: None,
    };
    let opts = &job.options;
    let mut placed: BTreeMap<&str, u64> = BTreeMap::new();
    let mut used: BTreeMap<&str, u64> = BTreeMap::new();
    let mut group_turn: BTreeMap<&str, bool> = BTreeMap::new();
    // Figures per material id, and for the unplaced parts of a material the job does not know.
    let mut per: BTreeMap<&str, Sums> = BTreeMap::new();
    let mut stray = Sums::default();

    for (pi, pat) in sol.patterns.iter().enumerate() {
        rep.pattern = Some(pi);
        if pat.copies == 0 {
            rep.fail("pattern with zero copies".into());
        }
        let Some(row) = job.stock.iter().find(|s| s.id == pat.stock) else {
            rep.fail(format!("unknown stock row {}", pat.stock));
            continue;
        };
        if row.material != pat.material {
            rep.fail(format!(
                "stock row {} is {}, pattern says {}",
                row.id, row.material, pat.material
            ));
        }
        let Some(material) = job.materials.iter().find(|m| m.id == row.material) else {
            rep.fail(format!("unknown material {}", row.material));
            continue;
        };
        *used.entry(row.id.as_str()).or_default() += u64::from(pat.copies);
        let copies = i128::from(pat.copies);
        let sum = per.entry(material.id.as_str()).or_default();
        let kerf = material.kerf.max(0);
        if (pat.sheet_width, pat.sheet_height) != (row.width, row.height) {
            rep.fail("sheet size differs from the stock row".into());
        }
        let blade = |t: Len| {
            if t > 0 && !opts.trim_includes_kerf {
                t + kerf
            } else {
                t.max(0)
            }
        };
        let (l, t, r, b) = (
            blade(row.trim.left),
            blade(row.trim.top),
            blade(row.trim.right),
            blade(row.trim.bottom),
        );
        let work = Rect::new(l, t, row.width - l - r, row.height - t - b);
        if pat.work_area != work {
            rep.fail(format!(
                "work area {:?}, expected {:?}",
                pat.work_area, work
            ));
        }
        if pat.placements.is_empty() {
            rep.fail("pattern without placements".into());
        }

        for p in &pat.placements {
            let Some(part) = job.parts.iter().find(|q| q.id == p.part) else {
                rep.fail(format!("unknown part {}", p.part));
                continue;
            };
            *placed.entry(part.id.as_str()).or_default() += u64::from(pat.copies);
            if part.material != row.material {
                rep.fail(format!(
                    "part {} of {} on stock of {}",
                    part.id, part.material, row.material
                ));
            }
            let size = if p.rotated {
                (part.height, part.width)
            } else {
                (part.width, part.height)
            };
            if (p.w, p.h) != size {
                rep.fail(format!(
                    "part {} placed {}x{}, expected {}x{}",
                    part.id, p.w, p.h, size.0, size.1
                ));
            }
            match &part.rotation {
                Rotation::Locked if material.has_grain && p.rotated => {
                    rep.fail(format!(
                        "part {} is locked against turning and was turned",
                        part.id
                    ));
                }
                Rotation::Group(g)
                    if *group_turn.entry(g.as_str()).or_insert(p.rotated) != p.rotated =>
                {
                    rep.fail(format!("group {g} has turned and unturned parts"));
                }
                _ => {}
            }
            if p.x < work.x || p.y < work.y || p.x + p.w > work.right() || p.y + p.h > work.bottom()
            {
                rep.fail(format!(
                    "part {} at ({}, {}) {}x{} leaves the work area",
                    part.id, p.x, p.y, p.w, p.h
                ));
            }
            sum.parts_area += i128::from(p.w) * i128::from(p.h) * copies;
            sum.parts_count += copies;
            let e = &part.edges;
            for (band, len) in [
                (&e.top, part.width),
                (&e.bottom, part.width),
                (&e.left, part.height),
                (&e.right, part.height),
            ] {
                if let Some(b) = band {
                    *sum.bands.entry(b.clone()).or_default() += i128::from(len) * copies;
                }
            }
        }

        let rects: Vec<Rect> = pat.placements.iter().map(|p| p.rect()).collect();
        check_spacing(&mut rep, &rects, kerf);
        if !guillotine(work, &rects, kerf, opts.first_cut) {
            rep.fail(
                "the placements are not a guillotine partition with this kerf and first cut".into(),
            );
        }
        check_tree(&mut rep, pat, kerf, opts.min_strip.max(0), opts.first_cut);
        let cut_sums = check_cuts(&mut rep, pat, kerf, opts.first_cut);
        sum.cut_length += i128::from(cut_sums.0) * copies;
        sum.cut_count += i128::from(cut_sums.1) * copies;
        sum.trim_length += i128::from(cut_sums.2) * copies;
        sum.stock_items += copies;
        sum.stock_area += i128::from(row.width) * i128::from(row.height) * copies;
        sum.work_area += i128::from(work.w.max(0)) * i128::from(work.h.max(0)) * copies;
        let largest = pat
            .leftovers
            .iter()
            .map(|r| i128::from(r.w.max(0)) * i128::from(r.h.max(0)))
            .max()
            .unwrap_or(0);
        sum.largest_leftover = sum.largest_leftover.max(largest);
    }
    rep.pattern = None;

    for row in &job.stock {
        let n = used.get(row.id.as_str()).copied().unwrap_or(0);
        if let Quantity::Fixed(q) = row.quantity
            && n > u64::from(q)
        {
            rep.fail(format!("stock row {} used {n} times, it has {q}", row.id));
        }
        let entries: Vec<_> = sol.stock_use.iter().filter(|u| u.stock == row.id).collect();
        match entries.as_slice() {
            [u] if u.used != n => rep.fail(format!(
                "stock use of {} says {}, patterns use {n}",
                row.id, u.used
            )),
            [_] => {}
            [] => rep.fail(format!("stock row {} has no stock-use entry", row.id)),
            _ => rep.fail(format!(
                "stock row {} has {} stock-use entries",
                row.id,
                entries.len()
            )),
        }
    }
    for u in &sol.stock_use {
        if !job.stock.iter().any(|s| s.id == u.stock) {
            rep.fail(format!("stock-use entry for unknown stock row {}", u.stock));
        }
    }

    let mut unplaced: BTreeMap<&str, u64> = BTreeMap::new();
    for u in &sol.unplaced {
        if !job.parts.iter().any(|p| p.id == u.part) {
            rep.fail(format!("unplaced entry for unknown part {}", u.part));
        }
        *unplaced.entry(u.part.as_str()).or_default() += u.quantity;
        let material = job
            .parts
            .iter()
            .find(|p| p.id == u.part)
            .and_then(|p| job.materials.iter().find(|m| m.id == p.material));
        let sum = match material {
            Some(m) => per.entry(m.id.as_str()).or_default(),
            None => &mut stray,
        };
        sum.unplaced_count += i128::from(u.quantity);
    }
    for part in &job.parts {
        let p = placed.get(part.id.as_str()).copied().unwrap_or(0);
        let u = unplaced.get(part.id.as_str()).copied().unwrap_or(0);
        if p + u != u64::from(part.quantity) {
            rep.fail(format!(
                "part {}: {p} placed + {u} unplaced != {} requested",
                part.id, part.quantity
            ));
        }
    }

    let mut overall = Sums::default();
    for sum in per.values().chain([&stray]) {
        overall.add(sum);
    }
    check_totals(&mut rep, "total", &sol.totals, &overall);
    let mut listed: BTreeMap<&str, usize> = BTreeMap::new();
    for m in &sol.materials {
        *listed.entry(m.material.as_str()).or_default() += 1;
        if !job.materials.iter().any(|x| x.id == m.material) {
            rep.fail(format!("totals for unknown material {}", m.material));
            continue;
        }
        let empty = Sums::default();
        let sum = per.get(m.material.as_str()).unwrap_or(&empty);
        check_totals(&mut rep, &format!("{} total", m.material), &m.totals, sum);
    }
    for (m, n) in &listed {
        if *n > 1 {
            rep.fail(format!("material {m} has {n} totals entries"));
        }
    }
    // A material may be left out of the list only when it has nothing on it.
    for (m, sum) in &per {
        if !listed.contains_key(m) && (sum.stock_items > 0 || sum.unplaced_count > 0) {
            rep.fail(format!("material {m} has no totals entry"));
        }
    }
    rep.out
}

/// Figures summed from the patterns and the unplaced list, wide enough never to overflow.
#[derive(Default)]
struct Sums {
    stock_items: i128,
    stock_area: i128,
    work_area: i128,
    parts_area: i128,
    parts_count: i128,
    cut_length: i128,
    cut_count: i128,
    trim_length: i128,
    largest_leftover: i128,
    unplaced_count: i128,
    bands: BTreeMap<String, i128>,
}

impl Sums {
    fn add(&mut self, o: &Sums) {
        self.stock_items += o.stock_items;
        self.stock_area += o.stock_area;
        self.work_area += o.work_area;
        self.parts_area += o.parts_area;
        self.parts_count += o.parts_count;
        self.cut_length += o.cut_length;
        self.cut_count += o.cut_count;
        self.trim_length += o.trim_length;
        self.largest_leftover = self.largest_leftover.max(o.largest_leftover);
        self.unplaced_count += o.unplaced_count;
        for (b, l) in &o.bands {
            *self.bands.entry(b.clone()).or_default() += l;
        }
    }
}

/// Every figure of `t` against the sums; `what` names the totals in a message.
fn check_totals(rep: &mut Report, what: &str, t: &Totals, sum: &Sums) {
    let waste = sum.work_area - sum.parts_area;
    let checks: [(&str, i128, i128); 12] = [
        ("stock items", t.stock_items.into(), sum.stock_items),
        ("stock area", t.stock_area.into(), sum.stock_area),
        ("work area", t.work_area.into(), sum.work_area),
        ("parts area", t.parts_area.into(), sum.parts_area),
        ("parts count", t.parts_count.into(), sum.parts_count),
        ("waste area", t.waste_area.into(), waste),
        ("cut length", t.cut_length.into(), sum.cut_length),
        ("cut count", t.cut_count.into(), sum.cut_count),
        ("trim length", t.trim_length.into(), sum.trim_length),
        (
            "largest leftover",
            t.largest_leftover.into(),
            sum.largest_leftover,
        ),
        (
            "unplaced count",
            t.unplaced_count.into(),
            sum.unplaced_count,
        ),
        (
            "band count",
            t.band_length.len() as i128,
            sum.bands.len() as i128,
        ),
    ];
    for (name, got, want) in checks {
        if got != want {
            rep.fail(format!("{what} {name} is {got}, the patterns give {want}"));
        }
    }
    let percent = if sum.work_area > 0 {
        waste as f64 * 100.0 / sum.work_area as f64
    } else {
        0.0
    };
    if (t.waste_percent - percent).abs() > 1e-9 * percent.abs().max(1.0) {
        rep.fail(format!(
            "{what} waste percent is {}, the patterns give {percent}",
            t.waste_percent
        ));
    }
    let mut seen: BTreeMap<&str, ()> = BTreeMap::new();
    for (band, len) in &t.band_length {
        if seen.insert(band.as_str(), ()).is_some() {
            rep.fail(format!("{what} lists band {band} twice"));
        }
        match sum.bands.get(band) {
            Some(want) if *want == i128::from(*len) => {}
            want => rep.fail(format!(
                "{what} band {band} is {len}, the patterns give {}",
                want.copied().unwrap_or(0)
            )),
        }
    }
}

/// Checks a bare layout from another engine against the same rules (inside the work area, apart
/// by the kerf, a guillotine partition), for comparisons where no tree or totals exist.
pub fn check_placements(work: Rect, rects: &[Rect], kerf: Len) -> Vec<Violation> {
    let mut rep = Report {
        out: Vec::new(),
        pattern: None,
    };
    for (i, r) in rects.iter().enumerate() {
        if r.w <= 0
            || r.h <= 0
            || r.x < work.x
            || r.y < work.y
            || r.x + r.w > work.x + work.w
            || r.y + r.h > work.y + work.h
        {
            rep.fail(format!("placement {i} {r:?} leaves the work area {work:?}"));
        }
    }
    check_spacing(&mut rep, rects, kerf);
    if !guillotine(work, rects, kerf, FirstCut::Any) {
        rep.fail("the placements are not a guillotine partition with this kerf".into());
    }
    rep.out
}

/// Placements must not overlap, and any two must be apart by at least the kerf in X or in Y.
fn check_spacing(rep: &mut Report, rects: &[Rect], kerf: Len) {
    let mut order: Vec<usize> = (0..rects.len()).collect();
    order.sort_by_key(|&i| rects[i].x);
    for (k, &i) in order.iter().enumerate() {
        let a = rects[i];
        for &j in &order[k + 1..] {
            let b = rects[j];
            if b.x >= a.x + a.w + kerf {
                break;
            }
            if !(b.y >= a.y + a.h + kerf || a.y >= b.y + b.h + kerf) {
                rep.fail(format!(
                    "placements {i} and {j} overlap or are closer than the kerf"
                ));
            }
        }
    }
}

/// Whether `rects` inside `region` can be separated by edge-to-edge cuts leaving `kerf` between
/// the two sides, recursively. Any separating cut may be taken without backtracking: a subset of a
/// guillotine set in a sub-rectangle is still guillotine. At the top the first cut may be required
/// to run in one direction; a cut that only trims a margin off the parts counts there.
pub fn guillotine(region: Rect, rects: &[Rect], kerf: Len, first_cut: FirstCut) -> bool {
    let root_line = match first_cut {
        FirstCut::Any => None,
        FirstCut::AlongX => Some(Line::Horizontal),
        FirstCut::AlongY => Some(Line::Vertical),
    };
    if let Some(line) = root_line {
        let single_fill = rects.len() == 1 && rects[0] == region;
        if !single_fill && !rects.is_empty() && !root_cut_exists(region, rects, kerf, line) {
            return false;
        }
    }
    let mut stack: Vec<Vec<Rect>> = vec![rects.to_vec()];
    while let Some(set) = stack.pop() {
        if set.len() <= 1 {
            continue;
        }
        let Some((a, b)) =
            separate(&set, kerf, Line::Vertical).or_else(|| separate(&set, kerf, Line::Horizontal))
        else {
            return false;
        };
        stack.push(a);
        stack.push(b);
    }
    true
}

/// Splits `set` into two non-empty groups by one line with at least `kerf` between them.
fn separate(set: &[Rect], kerf: Len, line: Line) -> Option<(Vec<Rect>, Vec<Rect>)> {
    let lo = |r: &Rect| if line == Line::Vertical { r.x } else { r.y };
    let hi = |r: &Rect| {
        if line == Line::Vertical {
            r.x + r.w
        } else {
            r.y + r.h
        }
    };
    let mut sorted = set.to_vec();
    sorted.sort_by_key(lo);
    let mut reach = hi(&sorted[0]);
    for k in 1..sorted.len() {
        if reach + kerf <= lo(&sorted[k]) {
            let b = sorted.split_off(k);
            return Some((sorted, b));
        }
        reach = reach.max(hi(&sorted[k]));
    }
    None
}

/// Whether a first cut along `line` exists: between two groups of parts, or past all of them.
fn root_cut_exists(region: Rect, rects: &[Rect], kerf: Len, line: Line) -> bool {
    let (start, end) = if line == Line::Vertical {
        (region.x, region.x + region.w)
    } else {
        (region.y, region.y + region.h)
    };
    let lo = rects
        .iter()
        .map(|r| if line == Line::Vertical { r.x } else { r.y })
        .min()
        .unwrap_or(start);
    let hi = rects
        .iter()
        .map(|r| {
            if line == Line::Vertical {
                r.x + r.w
            } else {
                r.y + r.h
            }
        })
        .max()
        .unwrap_or(end);
    hi < end || lo - kerf > start || separate(rects, kerf, line).is_some()
}

/// The reported tree must be a guillotine tree of exactly the pattern's placements.
fn check_tree(rep: &mut Report, pat: &Pattern, kerf: Len, min_strip: Len, first_cut: FirstCut) {
    let nodes = &pat.tree.nodes;
    let Some(root) = nodes.get(pat.tree.root) else {
        rep.fail("tree has no root".into());
        return;
    };
    if root.rect != pat.work_area {
        rep.fail(format!(
            "tree root {:?} is not the work area {:?}",
            root.rect, pat.work_area
        ));
    }
    if let NodeKind::Split { line, .. } = root.kind {
        let ok = match first_cut {
            FirstCut::Any => true,
            FirstCut::AlongX => line == Line::Horizontal,
            FirstCut::AlongY => line == Line::Vertical,
        };
        if !ok {
            rep.fail(format!("first cut is {line:?}, {first_cut:?} required"));
        }
    }
    let mut seen = vec![false; nodes.len()];
    let mut leaf_of = vec![0u32; pat.placements.len()];
    // (node, line of the cut that made it, whether that cut made it as pure leftover)
    let mut stack = vec![(pat.tree.root, None::<Line>)];
    while let Some((n, made_by)) = stack.pop() {
        if n >= nodes.len() || seen[n] {
            rep.fail(format!("tree node {n} missing or reached twice"));
            return;
        }
        seen[n] = true;
        let node = &nodes[n];
        let r = node.rect;
        match node.kind {
            NodeKind::Split {
                line,
                at,
                first,
                second,
            } => {
                let (start, end) = if line == Line::Vertical {
                    (r.x, r.x + r.w)
                } else {
                    (r.y, r.y + r.h)
                };
                if !(start < at && at < end) {
                    rep.fail(format!("cut at {at} is not inside its piece {r:?}"));
                    continue;
                }
                // A piece with no part in it is waste even when it is cut again, so its thickness
                // across the cut that made it counts as well as its leaves'.
                let empty = !pat.placements.iter().any(|p| {
                    let q = p.rect();
                    q.x < r.x + r.w && r.x < q.x + q.w && q.y < r.y + r.h && r.y < q.y + q.h
                });
                if let (true, Some(made)) = (empty, made_by) {
                    let thick = if made == Line::Vertical { r.w } else { r.h };
                    if thick > 0 && thick < min_strip {
                        rep.fail(format!(
                            "leftover strip {r:?} is {thick} thick, the minimum is {min_strip}"
                        ));
                    }
                }
                let (want_first, want_second) = match line {
                    Line::Vertical => (
                        Rect::new(r.x, r.y, at - r.x, r.h),
                        Rect::new(at + kerf, r.y, end - at - kerf, r.h),
                    ),
                    Line::Horizontal => (
                        Rect::new(r.x, r.y, r.w, at - r.y),
                        Rect::new(r.x, at + kerf, r.w, end - at - kerf),
                    ),
                };
                match nodes.get(first) {
                    Some(f) if f.rect == want_first => stack.push((first, Some(line))),
                    _ => rep.fail(format!(
                        "first piece of the cut at {at} in {r:?} is not {want_first:?}"
                    )),
                }
                let positive = want_second.w > 0 && want_second.h > 0;
                match (second, positive) {
                    (Some(s), true) if nodes.get(s).is_some_and(|x| x.rect == want_second) => {
                        stack.push((s, Some(line)))
                    }
                    (None, false) => {}
                    _ => rep.fail(format!(
                        "second piece of the cut at {at} in {r:?} is not {want_second:?}"
                    )),
                }
            }
            NodeKind::Part { placement } => match pat.placements.get(placement) {
                Some(p) if p.rect() == r => leaf_of[placement] += 1,
                _ => rep.fail(format!(
                    "part leaf {r:?} does not match placement {placement}"
                )),
            },
            NodeKind::Waste => {
                if let Some(line) = made_by {
                    let thick = if line == Line::Vertical { r.w } else { r.h };
                    if thick > 0 && thick < min_strip {
                        rep.fail(format!(
                            "leftover strip {r:?} is {thick} thick, the minimum is {min_strip}"
                        ));
                    }
                }
            }
        }
    }
    for (i, &n) in leaf_of.iter().enumerate() {
        if n != 1 {
            rep.fail(format!("placement {i} is {n} leaves of the tree"));
        }
    }
    let mut waste: Vec<Rect> = nodes
        .iter()
        .enumerate()
        .filter(|(i, n)| {
            seen[*i] && matches!(n.kind, NodeKind::Waste) && n.rect.w > 0 && n.rect.h > 0
        })
        .map(|(_, n)| n.rect)
        .collect();
    let mut left = pat.leftovers.clone();
    waste.sort();
    left.sort();
    if waste != left {
        rep.fail("leftovers are not the waste leaves of the tree".into());
    }
    let largest = pat.leftovers.iter().map(|r| r.w * r.h).max().unwrap_or(0);
    if pat.stats.largest_leftover != largest {
        rep.fail("largest leftover figure is wrong".into());
    }
}

/// The cut sequence against the tree. Returns (cut length, cut count, trim length) of one copy.
fn check_cuts(rep: &mut Report, pat: &Pattern, kerf: Len, first_cut: FirstCut) -> (Len, u64, Len) {
    let nodes = &pat.tree.nodes;
    // Stage of every split, from the definition: 1 at the top, +1 at each change of direction.
    let mut stage: BTreeMap<usize, (u32, usize)> = BTreeMap::new(); // node -> (stage, parent split or itself)
    let mut parent: BTreeMap<usize, usize> = BTreeMap::new();
    let mut stack = vec![(pat.tree.root, None::<(Line, u32)>)];
    while let Some((n, up)) = stack.pop() {
        let Some(node) = nodes.get(n) else { continue };
        if let NodeKind::Split {
            line,
            first,
            second,
            ..
        } = node.kind
        {
            let s = match up {
                None => 1,
                Some((l, s)) if l == line => s,
                Some((_, s)) => s + 1,
            };
            stage.insert(n, (s, n));
            for c in [Some(first), second].into_iter().flatten() {
                if stage.contains_key(&c) || c >= nodes.len() {
                    continue;
                }
                parent.insert(c, n);
                stack.push((c, Some((line, s))));
            }
        }
    }

    let mut done: BTreeMap<usize, usize> = BTreeMap::new();
    let (mut cut_len, mut cut_count, mut trim_len) = (0, 0, 0);
    let mut last_stage = 0;
    let mut saw_started = false;
    let mut trims: Vec<Side> = Vec::new();
    // What is left of the sheet before each trim pass.
    let mut remains = Rect::new(0, 0, pat.sheet_width, pat.sheet_height);
    for (k, c) in pat.cuts.iter().enumerate() {
        if c.stage < last_stage {
            rep.fail(format!(
                "cut {k} is stage {} after stage {last_stage}",
                c.stage
            ));
        }
        last_stage = c.stage;
        if c.length <= 0 {
            rep.fail(format!("cut {k} has no length"));
        }
        match c.kind {
            CutKind::Trim { side } => {
                trim_len += c.length;
                if saw_started || c.stage != 0 {
                    rep.fail(format!("trim cut {k} is not listed first at stage 0"));
                }
                trims.push(side);
                check_trim(rep, pat, c, side, kerf, k, remains);
                // The pass keeps the work area's side of its line.
                let w = pat.work_area;
                remains = match side {
                    Side::Left => Rect::new(w.x, remains.y, remains.x + remains.w - w.x, remains.h),
                    Side::Right => {
                        Rect::new(remains.x, remains.y, w.x + w.w - remains.x, remains.h)
                    }
                    Side::Top => Rect::new(remains.x, w.y, remains.w, remains.y + remains.h - w.y),
                    Side::Bottom => {
                        Rect::new(remains.x, remains.y, remains.w, w.y + w.h - remains.y)
                    }
                };
            }
            CutKind::Saw { node } => {
                saw_started = true;
                cut_len += c.length;
                cut_count += 1;
                let Some(n) = nodes.get(node) else {
                    rep.fail(format!("cut {k} names a missing node"));
                    continue;
                };
                let NodeKind::Split { line, at, .. } = n.kind else {
                    rep.fail(format!("cut {k} names a node that is not a split"));
                    continue;
                };
                let r = n.rect;
                let (offset, length) = if line == Line::Vertical {
                    (at - r.x, r.h)
                } else {
                    (at - r.y, r.w)
                };
                if c.line != line
                    || c.at != at
                    || c.piece != r
                    || c.offset != offset
                    || c.blade != kerf
                    || c.length != length
                {
                    rep.fail(format!("cut {k} does not describe its split"));
                }
                match stage.get(&node) {
                    Some(&(s, _)) if s == c.stage => {}
                    _ => rep.fail(format!(
                        "cut {k} has stage {}, its place in the tree says otherwise",
                        c.stage
                    )),
                }
                if let Some(p) = parent.get(&node)
                    && !done.contains_key(p)
                {
                    rep.fail(format!("cut {k} comes before the cut that makes its piece"));
                }
                if done.insert(node, k).is_some() {
                    rep.fail(format!("cut {k} repeats a split"));
                }
            }
        }
    }
    if done.len() != stage.len() {
        rep.fail(format!(
            "{} splits in the tree, {} in the cut sequence",
            stage.len(),
            done.len()
        ));
    }
    let w = pat.work_area;
    // One pass per trimmed side, matched by side.
    let mut want_trims: Vec<Side> = [
        (w.x > 0, Side::Left),
        (w.y > 0, Side::Top),
        (w.x + w.w < pat.sheet_width, Side::Right),
        (w.y + w.h < pat.sheet_height, Side::Bottom),
    ]
    .into_iter()
    .filter_map(|(need, side)| need.then_some(side))
    .collect();
    let mut listed = trims.clone();
    want_trims.sort();
    listed.sort();
    if listed != want_trims {
        rep.fail(format!(
            "trim passes listed for {listed:?}, the work area needs {want_trims:?}"
        ));
    }
    if first_cut != FirstCut::Any {
        // The passes along the first-cut direction come before the others (when there are any).
        let along =
            |t: &Side| matches!(t, Side::Top | Side::Bottom) == (first_cut == FirstCut::AlongX);
        if let Some(k) = trims.iter().position(|t| !along(t))
            && trims[k..].iter().any(along)
        {
            rep.fail("trim passes do not start in the first-cut direction".into());
        }
    }
    let s = &pat.stats;
    if s.cut_length != cut_len || u64::from(s.cut_count) != cut_count || s.trim_length != trim_len {
        rep.fail("pattern cut figures disagree with its cut sequence".into());
    }
    let parts: Area = pat.placements.iter().map(|p| p.w * p.h).sum();
    if s.parts_area != parts || s.parts_count as usize != pat.placements.len() {
        rep.fail("pattern parts figures disagree with its placements".into());
    }
    (cut_len, cut_count, trim_len)
}

/// A trim pass runs along the side it trims, at the work area's edge, across `remains`: what the
/// passes before it left of the sheet.
fn check_trim(
    rep: &mut Report,
    pat: &Pattern,
    c: &Cut,
    side: Side,
    kerf: Len,
    k: usize,
    remains: Rect,
) {
    let w = pat.work_area;
    // The blade starts one kerf before the kept edge on the left and top, at it otherwise.
    let (line, at) = match side {
        Side::Left => (Line::Vertical, w.x - kerf),
        Side::Right => (Line::Vertical, w.x + w.w),
        Side::Top => (Line::Horizontal, w.y - kerf),
        Side::Bottom => (Line::Horizontal, w.y + w.h),
    };
    let (start, extent) = if line == Line::Vertical {
        (c.piece.x, c.piece.h)
    } else {
        (c.piece.y, c.piece.w)
    };
    if c.line != line
        || c.at != at
        || c.piece != remains
        || c.offset != at - start
        || c.blade != kerf
        || c.length != extent
    {
        rep.fail(format!(
            "trim cut {k} ({side:?}) does not match the work area"
        ));
    }
}
