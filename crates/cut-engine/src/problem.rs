//! The job broken into one packing problem per material: stock rows with their work areas, and the
//! pieces (one per physical part) that can be placed at all. Everything that does not depend on
//! the packing order is settled here, once.

use std::collections::BTreeMap;

use crate::model::{
    Area, FirstCut, InputError, Job, Len, MAX_LEN, MAX_PIECES, Origin, Quantity, Rect, Rotation,
    UnplacedReason,
};

/// How a piece may turn, resolved against its material and its group.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Turn {
    Locked,
    Free,
    /// Index into [`Problem::groups`].
    Group(usize),
}

/// One physical piece to place.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Piece {
    /// Index into `job.parts`.
    pub part: usize,
    pub w: Len,
    pub h: Len,
    pub turn: Turn,
}

impl Piece {
    pub fn area(&self) -> Area {
        self.w * self.h
    }
}

/// A stock row of the material, with its work area.
#[derive(Clone, Debug)]
pub(crate) struct Row {
    /// Index into `job.stock`.
    pub stock: usize,
    pub sheet_w: Len,
    pub sheet_h: Len,
    pub work: Rect,
    /// `None` for unlimited.
    pub quantity: Option<u32>,
    pub priority: i32,
    pub origin: Origin,
}

impl Row {
    pub fn sheet_area(&self) -> Area {
        self.sheet_w * self.sheet_h
    }
}

/// A group's orientation rule for the packer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GroupRule {
    /// Decided by the first member placed in each pass.
    Open,
    /// Fixed: `true` means turned.
    Fixed(bool),
}

/// One material's packing problem.
#[derive(Clone, Debug)]
pub(crate) struct Problem {
    /// Index into `job.materials`.
    pub material: usize,
    pub kerf: Len,
    pub min_strip: Len,
    pub first_cut: FirstCut,
    pub rows: Vec<Row>,
    /// Placeable pieces, in part-input order.
    pub pieces: Vec<Piece>,
    /// Rule per group index (groups are job-wide, see [`Prepared::group_ids`]).
    pub groups: Vec<GroupRule>,
    /// Pieces the problem settled as unplaced before packing: (part index, count, reason).
    pub unplaced: Vec<(usize, u64, UnplacedReason)>,
}

/// The whole job prepared.
#[derive(Clone, Debug)]
pub(crate) struct Prepared {
    pub problems: Vec<Problem>,
    /// Unplaced pieces that belong to no material problem.
    pub unplaced: Vec<(usize, u64, UnplacedReason)>,
}

/// The work area of a stock item: the sheet inside its trims (and the blade after each trim when
/// the trim does not include it).
pub(crate) fn work_area(
    sheet_w: Len,
    sheet_h: Len,
    trim: &crate::model::Trim,
    kerf: Len,
    includes_kerf: bool,
) -> Rect {
    let side = |t: Len| {
        let t = t.max(0);
        if t > 0 && !includes_kerf { t + kerf } else { t }
    };
    let (l, t, r, b) = (
        side(trim.left),
        side(trim.top),
        side(trim.right),
        side(trim.bottom),
    );
    Rect::new(l, t, sheet_w - l - r, sheet_h - t - b)
}

/// Whether a `w × h` piece can go into the top-left corner of the free rectangle `free` without
/// leaving a waste strip under the minimum, and which first cut it allows there: returns
/// `(vertical_first_allowed, horizontal_first_allowed)`, or `None` when it does not fit.
/// `root` carries the first-cut restriction when `free` is a whole, still uncut work area.
pub(crate) fn fit(
    free: &Rect,
    w: Len,
    h: Len,
    kerf: Len,
    min_strip: Len,
    root: FirstCut,
) -> Option<(bool, bool)> {
    if w > free.w || h > free.h {
        return None;
    }
    let strip_ok = |rest: Len| rest <= 0 || rest >= min_strip;
    if !strip_ok(free.w - w - kerf) || !strip_ok(free.h - h - kerf) {
        return None;
    }
    let cut_right = free.w > w;
    let cut_below = free.h > h;
    match root {
        FirstCut::Any => Some((true, true)),
        // Vertical line first: possible when there is a vertical cut to make, or no cut at all.
        FirstCut::AlongY => {
            if cut_right {
                Some((true, false))
            } else if !cut_below {
                Some((true, true))
            } else {
                None
            }
        }
        FirstCut::AlongX => {
            if cut_below {
                Some((false, true))
            } else if !cut_right {
                Some((true, true))
            } else {
                None
            }
        }
    }
}

/// Rejects a job whose rows cannot be told apart (two materials, stock rows or parts sharing an id
/// would be silently merged by everything that looks a row up by id), and a job with a length
/// above [`MAX_LEN`], where an area or a sum could overflow. Lengths at or below zero are not
/// refused here: a part without a positive size is unplaced with [`UnplacedReason::InvalidSize`],
/// a stock row without a positive work area is not used, and a negative kerf, trim or minimum
/// strip reads as zero. Quantities need no bound of their own: a part row's is a `u32`, and past
/// [`MAX_PIECES`] pieces the rest are unplaced with [`UnplacedReason::LimitReached`].
pub(crate) fn check_input(job: &Job) -> Result<(), InputError> {
    fn first_duplicate<'a>(ids: impl Iterator<Item = &'a str>) -> Option<String> {
        let mut seen = std::collections::BTreeSet::new();
        ids.into_iter()
            .find(|id| !seen.insert(*id))
            .map(String::from)
    }
    if let Some(id) = first_duplicate(job.materials.iter().map(|m| m.id.as_str())) {
        return Err(InputError::DuplicateMaterialId(id));
    }
    if let Some(id) = first_duplicate(job.stock.iter().map(|s| s.id.as_str())) {
        return Err(InputError::DuplicateStockId(id));
    }
    if let Some(id) = first_duplicate(job.parts.iter().map(|p| p.id.as_str())) {
        return Err(InputError::DuplicatePartId(id));
    }
    let limit = |field: &str, id: &str, value: Len| {
        if value > MAX_LEN {
            Err(InputError::LengthTooLarge {
                field: field.into(),
                id: id.into(),
                value,
            })
        } else {
            Ok(())
        }
    };
    for m in &job.materials {
        limit("material.kerf", &m.id, m.kerf)?;
    }
    for s in &job.stock {
        limit("stock.width", &s.id, s.width)?;
        limit("stock.height", &s.id, s.height)?;
        let t = &s.trim;
        for v in [t.left, t.top, t.right, t.bottom] {
            limit("stock.trim", &s.id, v)?;
        }
    }
    for p in &job.parts {
        limit("part.width", &p.id, p.width)?;
        limit("part.height", &p.id, p.height)?;
    }
    limit("options.min_strip", "", job.options.min_strip)?;
    Ok(())
}

/// Splits the job by material and settles every piece that no packing order can place.
pub(crate) fn prepare(job: &Job) -> Prepared {
    let opts = &job.options;
    let mut group_ids: BTreeMap<&str, usize> = BTreeMap::new();
    for part in &job.parts {
        if let Rotation::Group(g) = &part.rotation {
            let next = group_ids.len();
            group_ids.entry(g.as_str()).or_insert(next);
        }
    }

    let mut problems: Vec<Problem> = job
        .materials
        .iter()
        .enumerate()
        .map(|(mi, m)| {
            let kerf = m.kerf.max(0);
            let rows = job
                .stock
                .iter()
                .enumerate()
                .filter(|(_, s)| s.material == m.id)
                .map(|(si, s)| Row {
                    stock: si,
                    sheet_w: s.width,
                    sheet_h: s.height,
                    work: work_area(s.width, s.height, &s.trim, kerf, opts.trim_includes_kerf),
                    quantity: match s.quantity {
                        Quantity::Fixed(n) => Some(n),
                        Quantity::Unlimited => None,
                    },
                    priority: s.priority,
                    origin: s.origin,
                })
                .filter(|r| r.work.w > 0 && r.work.h > 0 && r.quantity != Some(0))
                .collect();
            Problem {
                material: mi,
                kerf,
                min_strip: opts.min_strip.max(0),
                first_cut: opts.first_cut,
                rows,
                pieces: Vec::new(),
                groups: vec![GroupRule::Open; group_ids.len()],
                unplaced: Vec::new(),
            }
        })
        .collect();
    // Work areas of the rows with nothing left (`Fixed(0)`), per material: a part that fits only
    // those is unplaced because the stock ran out, not because it is too large.
    let exhausted: Vec<Vec<Rect>> = job
        .materials
        .iter()
        .map(|m| {
            job.stock
                .iter()
                .filter(|s| s.material == m.id && s.quantity == Quantity::Fixed(0))
                .map(|s| {
                    work_area(
                        s.width,
                        s.height,
                        &s.trim,
                        m.kerf.max(0),
                        opts.trim_includes_kerf,
                    )
                })
                .filter(|w| w.w > 0 && w.h > 0)
                .collect()
        })
        .collect();
    let too_large = |mi: usize, prob: &Problem, w: Len, h: Len, may_turn: bool| {
        let fits = |a: Len, b: Len| {
            exhausted[mi]
                .iter()
                .any(|r| fit(r, a, b, prob.kerf, prob.min_strip, prob.first_cut).is_some())
        };
        if fits(w, h) || (may_turn && fits(h, w)) {
            UnplacedReason::StockExhausted
        } else {
            UnplacedReason::LargerThanStock
        }
    };
    // A part no row takes, told apart by what alone stops it: the minimum strip (it fits a row
    // when the minimum is set aside), or the grain (it fits a row turned, and may not turn).
    let why_too_large = |prob: &Problem, w: Len, h: Len, may_turn: bool, grain_locked: bool| {
        let fits = |a: Len, b: Len, strip: Len| {
            prob.rows
                .iter()
                .any(|r| fit(&r.work, a, b, prob.kerf, strip, prob.first_cut).is_some())
        };
        if prob.min_strip > 0 && (fits(w, h, 0) || (may_turn && fits(h, w, 0))) {
            UnplacedReason::MinStripConflict
        } else if grain_locked && fits(h, w, prob.min_strip) {
            UnplacedReason::GrainBlocksTurn
        } else {
            UnplacedReason::LargerThanStock
        }
    };
    let mut stray = Vec::new();

    // The piece cap, applied across part rows in input order like the site.
    let mut budget = MAX_PIECES;
    let mut counts = Vec::with_capacity(job.parts.len());
    for (pi, part) in job.parts.iter().enumerate() {
        let take = u64::from(part.quantity).min(budget);
        budget -= take;
        let over = u64::from(part.quantity) - take;
        if over > 0 {
            stray.push((pi, over, UnplacedReason::LimitReached));
        }
        counts.push(take);
    }

    // Orientation feasibility per part: (straight fits some row, turned fits some row).
    let fits_any = |prob: &Problem, w: Len, h: Len| {
        prob.rows
            .iter()
            .any(|r| fit(&r.work, w, h, prob.kerf, prob.min_strip, prob.first_cut).is_some())
    };
    let material_of = |id: &str| job.materials.iter().position(|m| m.id == id);

    // Settle groups: which orientations every member can take, and whether the group is split
    // across materials (then its orientation is fixed once for the job).
    let mut group_straight = vec![true; group_ids.len()];
    let mut group_turned = vec![true; group_ids.len()];
    let mut group_material: Vec<Option<Option<usize>>> = vec![None; group_ids.len()];
    let mut group_weight = vec![(0u64, 0u64); group_ids.len()];
    for (pi, part) in job.parts.iter().enumerate() {
        let Rotation::Group(g) = &part.rotation else {
            continue;
        };
        let gi = group_ids[g.as_str()];
        let Some(mi) = material_of(&part.material) else {
            continue;
        };
        if part.width <= 0 || part.height <= 0 || counts[pi] == 0 {
            continue;
        }
        let prob = &problems[mi];
        let s = fits_any(prob, part.width, part.height);
        let t = fits_any(prob, part.height, part.width);
        if !s && !t {
            // Fits in neither orientation: it will be unplaced whatever the group does, so it has
            // no say in the group's orientation.
            continue;
        }
        group_straight[gi] &= s;
        group_turned[gi] &= t;
        if s {
            group_weight[gi].0 += counts[pi];
        }
        if t {
            group_weight[gi].1 += counts[pi];
        }
        group_material[gi] = match group_material[gi] {
            None => Some(Some(mi)),
            Some(Some(prev)) if prev == mi => Some(Some(mi)),
            _ => Some(None),
        };
    }
    let group_rule: Vec<GroupRule> = (0..group_ids.len())
        .map(|gi| match (group_straight[gi], group_turned[gi]) {
            (true, true) if matches!(group_material[gi], Some(Some(_))) => GroupRule::Open,
            (true, _) => GroupRule::Fixed(false),
            (false, true) => GroupRule::Fixed(true),
            // Members disagree: keep the orientation more pieces can take, straight on a tie.
            (false, false) => GroupRule::Fixed(group_weight[gi].1 > group_weight[gi].0),
        })
        .collect();
    for p in &mut problems {
        p.groups.clone_from(&group_rule);
    }

    for (pi, part) in job.parts.iter().enumerate() {
        let n = counts[pi];
        if n == 0 {
            continue;
        }
        if part.width <= 0 || part.height <= 0 {
            stray.push((pi, n, UnplacedReason::InvalidSize));
            continue;
        }
        let Some(mi) = material_of(&part.material) else {
            stray.push((pi, n, UnplacedReason::UnknownMaterial));
            continue;
        };
        let prob = &mut problems[mi];
        let may_turn = !(matches!(part.rotation, Rotation::Locked) && job.materials[mi].has_grain);
        if prob.rows.is_empty() {
            let has_rows = job.stock.iter().any(|s| s.material == part.material);
            let reason = if has_rows {
                too_large(mi, prob, part.width, part.height, may_turn)
            } else {
                UnplacedReason::NoStockForMaterial
            };
            prob.unplaced.push((pi, n, reason));
            continue;
        }
        let has_grain = job.materials[mi].has_grain;
        let turn = match &part.rotation {
            Rotation::Locked if has_grain => Turn::Locked,
            Rotation::Locked | Rotation::Free => Turn::Free,
            Rotation::Group(g) => Turn::Group(group_ids[g.as_str()]),
        };
        let straight = fits_any(prob, part.width, part.height);
        let turned = turn != Turn::Locked && fits_any(prob, part.height, part.width);
        let ok = match turn {
            Turn::Locked => straight,
            Turn::Free => straight || turned,
            Turn::Group(gi) => match prob.groups[gi] {
                GroupRule::Open => straight || turned,
                GroupRule::Fixed(t) => {
                    if (t && turned) || (!t && straight) {
                        true
                    } else {
                        // The group's orientation is fixed: an exhausted row that would take the
                        // part only the other way is still a conflict of orientation.
                        let (w, h) = if t {
                            (part.height, part.width)
                        } else {
                            (part.width, part.height)
                        };
                        let reason = if straight || turned {
                            UnplacedReason::GroupOrientationConflict
                        } else if too_large(mi, prob, w, h, false) == UnplacedReason::StockExhausted
                        {
                            UnplacedReason::StockExhausted
                        } else if too_large(mi, prob, w, h, true) == UnplacedReason::StockExhausted
                        {
                            UnplacedReason::GroupOrientationConflict
                        } else {
                            why_too_large(prob, w, h, false, false)
                        };
                        prob.unplaced.push((pi, n, reason));
                        continue;
                    }
                }
            },
        };
        if !ok {
            let reason = match too_large(mi, prob, part.width, part.height, may_turn) {
                UnplacedReason::LargerThanStock => {
                    why_too_large(prob, part.width, part.height, may_turn, !may_turn)
                }
                r => r,
            };
            prob.unplaced.push((pi, n, reason));
            continue;
        }
        for _ in 0..n {
            prob.pieces.push(Piece {
                part: pi,
                w: part.width,
                h: part.height,
                turn,
            });
        }
    }

    Prepared {
        problems,
        unplaced: stray,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Edges, Material, Options, Origin, Part, StockRow, Trim};

    fn part(id: &str, w: Len, h: Len) -> Part {
        Part {
            id: id.into(),
            material: "m".into(),
            width: w,
            height: h,
            quantity: 2,
            rotation: Rotation::Group("g".into()),
            edges: Edges::default(),
            label: String::new(),
        }
    }

    /// A member that fits the stock in neither orientation is unplaced whatever the group does, so
    /// the others still get both orientations.
    #[test]
    fn a_member_that_fits_nowhere_has_no_say_in_the_group_orientation() {
        let job = Job {
            materials: vec![Material {
                id: "m".into(),
                kerf: 40,
                has_grain: true,
            }],
            stock: vec![StockRow {
                id: "s".into(),
                material: "m".into(),
                width: 1000,
                height: 500,
                quantity: Quantity::Unlimited,
                trim: Trim::default(),
                priority: 0,
                origin: Origin::Sheet,
            }],
            parts: vec![part("fits", 300, 200), part("huge", 5000, 5000)],
            options: Options::default(),
        };
        let prepared = prepare(&job);
        assert_eq!(prepared.problems[0].groups, vec![GroupRule::Open]);
        assert_eq!(prepared.problems[0].pieces.len(), 2);
        assert_eq!(
            prepared.problems[0].unplaced,
            vec![(1, 2, UnplacedReason::LargerThanStock)]
        );
    }
}
