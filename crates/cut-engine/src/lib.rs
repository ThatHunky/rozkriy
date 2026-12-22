//! `cut-engine`: guillotine layouts of parts on sheet stock, for a panel saw.
//!
//! Pure: no I/O, no clock, no threads, no randomness beyond the job's own seed, so the same job
//! gives the same layout natively and in WebAssembly. Start at [`solve`]; the types are in
//! [`model`], the independent checker in [`validate`], and the manual-move functions in
//! [`layout`].

pub mod clock;
pub mod layout;
pub mod model;
pub mod validate;

mod pack;
mod problem;
mod rng;
mod search;

use std::collections::BTreeMap;

pub use clock::Clock;
pub use layout::{
    Dropped, Layout, LayoutError, PlaceError, place_near, place_near_from, rebuild_layout,
    rebuild_layout_from,
};
pub use model::*;
pub use validate::{Violation, validate};

use pack::Sheet;
use problem::Problem;

/// Lays out the job's parts on its stock.
///
/// In debug builds every result is checked by [`validate()`] before it is returned.
///
/// Fails only for a job whose ids cannot be told apart (two materials, stock rows or parts with
/// the same id): see [`InputError`].
pub fn solve(job: &Job) -> Result<Solution, InputError> {
    solve_with_clock(job, None)
}

/// [`solve`] with a clock for the safety stop of [`Options::time_cap_ms`] (Thorough only).
pub fn solve_with_clock(job: &Job, clock: Option<&dyn Clock>) -> Result<Solution, InputError> {
    problem::check_input(job)?;
    let prepared = problem::prepare(job);
    let opts = &job.options;
    let deadline = match (clock, opts.time_cap_ms) {
        (Some(c), Some(cap)) => Some((c, c.now_ms().saturating_add(cap))),
        _ => None,
    };
    let total_pieces: usize = prepared.problems.iter().map(|p| p.pieces.len()).sum();
    let budget = opts.node_budget.unwrap_or(DEFAULT_NODE_BUDGET);

    let mut stopped_early = false;
    let mut nodes_used = 0;
    let mut solved: Vec<Solved<'_>> = Vec::new();
    for prob in &prepared.problems {
        let share = if total_pieces == 0 {
            0
        } else {
            (u128::from(budget) * prob.pieces.len() as u128 / total_pieces as u128) as u64
        };
        let seed = opts.seed ^ (prob.material as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let out = search::solve(prob, opts.effort, share, seed, deadline);
        stopped_early |= out.stopped_early;
        nodes_used += out.nodes;
        let mut unplaced = prob.unplaced.clone();
        for (piece, reason) in out.state.unplaced {
            unplaced.push((prob.pieces[piece].part, 1, reason));
        }
        solved.push((prob, out.state.sheets, unplaced));
    }

    let sol = assemble(job, &prepared.unplaced, &solved, stopped_early, nodes_used);
    if cfg!(debug_assertions) {
        let v = validate(job, &sol);
        assert!(
            v.is_empty(),
            "cut-engine produced an invalid layout: {v:#?}"
        );
    }
    Ok(sol)
}

/// The checks [`solve`] makes on a job before anything else (ids that tell rows apart, lengths up
/// to [`MAX_LEN`]), for the callers that take a job in other ways: the manual-move functions and a
/// recount of an edited solution.
pub fn check_job(job: &Job) -> Result<(), InputError> {
    problem::check_input(job)
}

type Solved<'a> = (&'a Problem, Vec<Sheet>, Vec<(usize, u64, UnplacedReason)>);

fn assemble(
    job: &Job,
    stray: &[(usize, u64, UnplacedReason)],
    solved: &[Solved<'_>],
    stopped_early: bool,
    nodes_used: u64,
) -> Solution {
    let opts = &job.options;
    let mut patterns: Vec<Pattern> = Vec::new();
    let mut materials = Vec::new();
    let mut all_unplaced: BTreeMap<(usize, UnplacedReason), u64> = BTreeMap::new();
    // Pieces settled before packing that belong to no material's problem (past the piece cap, no
    // positive size, an unknown material): counted under their material when the job knows it,
    // else only in the job's total.
    let mut stray_by_material: BTreeMap<usize, u64> = BTreeMap::new();
    let mut stray_unknown = 0;
    for &(p, n, r) in stray {
        *all_unplaced.entry((p, r)).or_default() += n;
        match job
            .materials
            .iter()
            .position(|m| m.id == job.parts[p].material)
        {
            Some(mi) => *stray_by_material.entry(mi).or_default() += n,
            None => stray_unknown += n,
        }
    }
    let mut overall = Totals::default();
    let mut bands_all: BTreeMap<String, Len> = BTreeMap::new();

    for (prob, sheets, unplaced) in solved {
        let material = &job.materials[prob.material];
        // Identical layouts become one pattern with copies, in order of first appearance.
        let mut index: BTreeMap<Vec<i64>, usize> = BTreeMap::new();
        let mut groups: Vec<(usize, u32)> = Vec::new();
        for (si, s) in sheets.iter().enumerate() {
            let key = search::pattern_key(prob, s);
            match index.get(&key) {
                Some(&g) => groups[g].1 += 1,
                None => {
                    index.insert(key, groups.len());
                    groups.push((si, 1));
                }
            }
        }
        let mut t = Totals::default();
        let mut bands: BTreeMap<String, Len> = BTreeMap::new();
        for (si, copies) in groups {
            let s = &sheets[si];
            let row = &prob.rows[s.row];
            let stock = &job.stock[row.stock];
            let placements: Vec<Placement> = s
                .placed
                .iter()
                .map(|p| Placement {
                    part: job.parts[prob.pieces[p.piece].part].id.clone(),
                    x: p.rect.x,
                    y: p.rect.y,
                    w: p.rect.w,
                    h: p.rect.h,
                    rotated: p.rotated,
                })
                .collect();
            let tree = CutTree {
                nodes: s.nodes.clone(),
                root: 0,
            };
            let cuts = layout::cut_sequence(
                &tree,
                stock.width,
                stock.height,
                material.kerf.max(0),
                opts.first_cut,
            );
            let leftovers = layout::leftovers(&tree);
            let stats = layout::stats(&placements, &cuts, &leftovers);
            let c = i64::from(copies);
            t.stock_items += u64::from(copies);
            t.stock_area += stock.width * stock.height * c;
            t.work_area += row.work.area() * c;
            t.parts_area += stats.parts_area * c;
            t.parts_count += u64::from(stats.parts_count) * u64::from(copies);
            t.cut_length += stats.cut_length * c;
            t.cut_count += u64::from(stats.cut_count) * u64::from(copies);
            t.trim_length += stats.trim_length * c;
            t.largest_leftover = t.largest_leftover.max(stats.largest_leftover);
            for p in &s.placed {
                let part = &job.parts[prob.pieces[p.piece].part];
                let e = &part.edges;
                for (band, len) in [
                    (&e.top, part.width),
                    (&e.bottom, part.width),
                    (&e.left, part.height),
                    (&e.right, part.height),
                ] {
                    if let Some(b) = band {
                        *bands.entry(b.clone()).or_default() += len * c;
                    }
                }
            }
            patterns.push(Pattern {
                stock: stock.id.clone(),
                material: material.id.clone(),
                copies,
                sheet_width: stock.width,
                sheet_height: stock.height,
                work_area: row.work,
                placements,
                tree,
                cuts,
                leftovers,
                stats,
            });
        }
        for &(p, n, r) in unplaced {
            *all_unplaced.entry((p, r)).or_default() += n;
            t.unplaced_count += n;
        }
        t.unplaced_count += stray_by_material.get(&prob.material).copied().unwrap_or(0);
        finish(&mut t, &bands);
        add(&mut overall, &t);
        for (b, l) in bands {
            *bands_all.entry(b).or_default() += l;
        }
        materials.push(MaterialTotals {
            material: material.id.clone(),
            totals: t,
        });
    }
    overall.unplaced_count += stray_unknown;
    finish(&mut overall, &bands_all);

    let unplaced = all_unplaced
        .into_iter()
        .map(|((p, reason), quantity)| Unplaced {
            part: job.parts[p].id.clone(),
            quantity,
            reason,
        })
        .collect();
    let stock_use = job
        .stock
        .iter()
        .map(|s| StockUse {
            stock: s.id.clone(),
            used: patterns
                .iter()
                .filter(|p| p.stock == s.id)
                .map(|p| u64::from(p.copies))
                .sum(),
        })
        .collect();
    Solution {
        patterns,
        unplaced,
        stock_use,
        materials,
        totals: overall,
        stopped_early,
        nodes_used,
    }
}

/// Rebuilds the figures of an edited solution from its patterns, the way [`solve`] sums a fresh
/// one: per pattern from its own cuts and leftovers, per material, then for the job. What the
/// editor calls after a manual move. A material with nothing on it and nothing unplaced is left
/// out of [`Solution::materials`] (`solve` lists every material). Not validated: pass the result
/// to [`validate()`].
pub fn summarize(job: &Job, patterns: Vec<Pattern>, unplaced: Vec<Unplaced>) -> Solution {
    let mut patterns = patterns;
    for p in &mut patterns {
        p.stats = layout::stats(&p.placements, &p.cuts, &p.leftovers);
    }
    let mut per: BTreeMap<&str, (Totals, BTreeMap<String, Len>)> = BTreeMap::new();
    for p in &patterns {
        let (t, bands) = per.entry(p.material.as_str()).or_default();
        let c = i64::from(p.copies);
        t.stock_items += u64::from(p.copies);
        t.stock_area += p.sheet_width * p.sheet_height * c;
        t.work_area += p.work_area.area() * c;
        t.parts_area += p.stats.parts_area * c;
        t.parts_count += u64::from(p.stats.parts_count) * u64::from(p.copies);
        t.cut_length += p.stats.cut_length * c;
        t.cut_count += u64::from(p.stats.cut_count) * u64::from(p.copies);
        t.trim_length += p.stats.trim_length * c;
        t.largest_leftover = t.largest_leftover.max(p.stats.largest_leftover);
        for pl in &p.placements {
            let Some(part) = job.parts.iter().find(|q| q.id == pl.part) else {
                continue;
            };
            let e = &part.edges;
            for (band, len) in [
                (&e.top, part.width),
                (&e.bottom, part.width),
                (&e.left, part.height),
                (&e.right, part.height),
            ] {
                if let Some(b) = band {
                    *bands.entry(b.clone()).or_default() += len * c;
                }
            }
        }
    }
    for u in &unplaced {
        if let Some(part) = job.parts.iter().find(|q| q.id == u.part) {
            per.entry(part.material.as_str())
                .or_default()
                .0
                .unplaced_count += u.quantity;
        }
    }
    let mut overall = Totals::default();
    let mut bands_all: BTreeMap<String, Len> = BTreeMap::new();
    let mut materials = Vec::new();
    for m in &job.materials {
        let Some((mut t, bands)) = per.remove(m.id.as_str()) else {
            continue;
        };
        finish(&mut t, &bands);
        add(&mut overall, &t);
        for (b, l) in bands {
            *bands_all.entry(b).or_default() += l;
        }
        materials.push(MaterialTotals {
            material: m.id.clone(),
            totals: t,
        });
    }
    // Unplaced parts of a material the job does not know.
    for (_, (t, _)) in per {
        overall.unplaced_count += t.unplaced_count;
    }
    finish(&mut overall, &bands_all);
    let stock_use = job
        .stock
        .iter()
        .map(|s| StockUse {
            stock: s.id.clone(),
            used: patterns
                .iter()
                .filter(|p| p.stock == s.id)
                .map(|p| u64::from(p.copies))
                .sum(),
        })
        .collect();
    Solution {
        patterns,
        unplaced,
        stock_use,
        materials,
        totals: overall,
        stopped_early: false,
        nodes_used: 0,
    }
}

fn finish(t: &mut Totals, bands: &BTreeMap<String, Len>) {
    t.waste_area = t.work_area - t.parts_area;
    t.waste_percent = if t.work_area > 0 {
        t.waste_area as f64 * 100.0 / t.work_area as f64
    } else {
        0.0
    };
    t.band_length = bands.iter().map(|(k, v)| (k.clone(), *v)).collect();
}

fn add(to: &mut Totals, t: &Totals) {
    to.stock_items += t.stock_items;
    to.stock_area += t.stock_area;
    to.work_area += t.work_area;
    to.parts_area += t.parts_area;
    to.parts_count += t.parts_count;
    to.cut_length += t.cut_length;
    to.cut_count += t.cut_count;
    to.trim_length += t.trim_length;
    to.largest_leftover = to.largest_leftover.max(t.largest_leftover);
    to.unplaced_count += t.unplaced_count;
}
