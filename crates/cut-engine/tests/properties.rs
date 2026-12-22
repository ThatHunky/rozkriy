//! Property tests on random jobs: every level's result passes the validator (solve() also checks
//! it in debug builds), every level is deterministic, and no level is worse than the one below on
//! the objective's first levels (unplaced pieces, then stock consumed per priority level).

mod common;

use common::*;
use cut_engine::*;
use proptest::prelude::*;

fn arb_job() -> impl Strategy<Value = Job> {
    let material = (
        0..2usize,
        prop_oneof![Just(0i64), Just(32), Just(44)],
        any::<bool>(),
    );
    let stock = (
        0..2usize,
        prop_oneof![
            Just((24400i64, 12200i64)),
            Just((15250, 15250)),
            Just((28000, 20700)),
            (3000..12000i64, 3000..12000i64)
        ],
        prop_oneof![Just(None), (1u32..4).prop_map(Some)],
        prop::array::uniform4(prop_oneof![Just(0i64), Just(50), Just(100)]),
        0..3i32,
        any::<bool>(),
    );
    let part_rows = (0..2usize, 300..9000i64, 300..9000i64, 1u32..6, 0..4u8);
    let options = (
        0..3u8,
        prop_oneof![Just(0i64), Just(30), Just(100)],
        any::<bool>(),
        any::<u64>(),
    );
    (
        prop::collection::vec(material, 1..=2),
        prop::collection::vec(stock, 1..=3),
        prop::collection::vec(part_rows, 1..=6),
        options,
    )
        .prop_map(|(mats, stock, parts, (fc, min_strip, incl, seed))| {
            let n = mats.len();
            let materials = mats
                .iter()
                .enumerate()
                .map(|(i, (_, kerf, grain))| Material {
                    id: format!("m{i}"),
                    kerf: *kerf,
                    has_grain: *grain,
                })
                .collect();
            let stock = stock
                .into_iter()
                .enumerate()
                .map(|(i, (m, (w, h), q, t, prio, off))| StockRow {
                    id: format!("s{i}"),
                    material: format!("m{}", m % n),
                    width: w,
                    height: h,
                    quantity: q.map_or(Quantity::Unlimited, Quantity::Fixed),
                    trim: Trim {
                        left: t[0],
                        top: t[1],
                        right: t[2],
                        bottom: t[3],
                    },
                    priority: prio,
                    origin: if off { Origin::Offcut } else { Origin::Sheet },
                })
                .collect();
            let parts = parts
                .into_iter()
                .enumerate()
                .map(|(i, (m, w, h, q, r))| {
                    let rotation = match r {
                        0 | 1 => Rotation::Locked,
                        2 => Rotation::Free,
                        _ => Rotation::Group(format!("g{}", i % 2)),
                    };
                    part(&format!("p{i}"), &format!("m{}", m % n), w, h, q, rotation)
                })
                .collect();
            let first_cut = [FirstCut::Any, FirstCut::AlongX, FirstCut::AlongY][fc as usize];
            Job {
                materials,
                stock,
                parts,
                options: Options {
                    first_cut,
                    min_strip,
                    trim_includes_kerf: incl,
                    seed,
                    node_budget: Some(20_000),
                    ..Options::default()
                },
            }
        })
}

/// Dense sheets: many parts 15–150 mm with a minimum strip of 30, 50 or 100 mm, where a hand edit
/// used to run the rebuild's search out of its budget (parts up to 300 mm fill a sheet with too
/// few of them to reach that).
fn arb_dense_job() -> impl Strategy<Value = Job> {
    (
        prop_oneof![Just(0i64), Just(32), Just(44)],
        prop_oneof![Just(300i64), Just(500), Just(1000)],
        prop::collection::vec((150..1500i64, 150..1500i64, 5u32..40, any::<bool>()), 2..8),
        prop_oneof![
            Just((24400i64, 12200i64)),
            Just((25000, 12500)),
            Just((28000, 20700))
        ],
        any::<u64>(),
    )
        .prop_map(|(kerf, min_strip, rows, (w, h), seed)| Job {
            materials: vec![Material {
                id: "m".into(),
                kerf,
                has_grain: true,
            }],
            stock: vec![StockRow {
                id: "s".into(),
                material: "m".into(),
                width: w,
                height: h,
                quantity: Quantity::Unlimited,
                trim: Trim::FACTORY_EDGES,
                priority: 0,
                origin: Origin::Sheet,
            }],
            parts: rows
                .into_iter()
                .enumerate()
                .map(|(i, (pw, ph, q, locked))| {
                    let rotation = if locked {
                        Rotation::Locked
                    } else {
                        Rotation::Free
                    };
                    part(&format!("p{i}"), "m", pw, ph, q, rotation)
                })
                .collect(),
            options: Options {
                min_strip,
                effort: Effort::Quick,
                seed,
                ..Options::default()
            },
        })
}

/// A tree's cuts, whatever the order of its nodes.
fn splits(tree: &CutTree) -> Vec<(Rect, Line, Len)> {
    let mut out: Vec<(Rect, Line, Len)> = tree
        .nodes
        .iter()
        .filter_map(|n| match n.kind {
            NodeKind::Split { line, at, .. } => Some((n.rect, line, at)),
            _ => None,
        })
        .collect();
    out.sort();
    out
}

/// The solution with pattern `i` replaced by `layout`, re-summed the way the editor does it.
fn with_layout(job: &Job, sol: &Solution, i: usize, layout: &Layout) -> Solution {
    let mut patterns = sol.patterns.clone();
    let p = &mut patterns[i];
    p.placements = layout.placements.clone();
    p.tree = layout.tree.clone();
    p.cuts = layout.cuts.clone();
    p.leftovers = layout.leftovers.clone();
    summarize(job, patterns, sol.unplaced.clone())
}

/// Unplaced count, unplaced area, then stock area per priority level (lowest first), summed.
fn rank(job: &Job, sol: &Solution) -> (u64, Area, Vec<Area>) {
    let mut levels: Vec<i32> = job.stock.iter().map(|s| s.priority).collect();
    levels.sort_unstable();
    levels.dedup();
    let mut stock = vec![0; levels.len()];
    for p in &sol.patterns {
        let row = job.stock.iter().find(|s| s.id == p.stock).unwrap();
        let l = levels.binary_search(&row.priority).unwrap();
        stock[l] += row.width * row.height * Area::from(p.copies);
    }
    let area = sol
        .unplaced
        .iter()
        .map(|u| {
            let p = job.parts.iter().find(|p| p.id == u.part).unwrap();
            p.width.max(0) * p.height.max(0) * u.quantity as Area
        })
        .sum();
    (sol.totals.unplaced_count, area, stock)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 256, ..ProptestConfig::default() })]

    #[test]
    fn levels_are_valid_deterministic_and_monotone(job in arb_job()) {
        let mut prev: Option<(u64, Area, Vec<Area>)> = None;
        for effort in [Effort::Quick, Effort::Normal, Effort::Thorough] {
            let mut j = job.clone();
            j.options.effort = effort;
            let sol = solve(&j).unwrap();
            let v = validate(&j, &sol);
            prop_assert!(v.is_empty(), "{:?}: {:#?}", effort, v);
            prop_assert_eq!(&sol, &solve(&j).unwrap(), "{:?} not deterministic", effort);
            let r = rank(&j, &sol);
            if let Some(p) = &prev {
                prop_assert!(&r <= p, "{:?} worse than the level below: {:?} > {:?}", effort, r, p);
            }
            prev = Some(r);
        }
    }

    /// A packed layout, given back as a hand edit, is accepted and rebuilt.
    #[test]
    fn packed_layouts_rebuild(job in arb_job()) {
        let sol = solve(&job).unwrap();
        for pat in &sol.patterns {
            let l = rebuild_layout(&job, &pat.stock, &pat.placements);
            prop_assert!(l.is_ok(), "{:?}", l);
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 48, ..ProptestConfig::default() })]

    /// On dense sheets with a minimum strip, a packed layout is rebuilt by the search alone and
    /// from its own tree, and either result keeps the solution valid. A part at least the minimum
    /// strip both ways can always be taken off (its leaf turns to waste) and put back.
    #[test]
    fn dense_packed_layouts_rebuild(job in arb_dense_job()) {
        let sol = solve(&job).unwrap();
        let min = job.options.min_strip;
        for (i, pat) in sol.patterns.iter().enumerate().take(3) {
            let searched = rebuild_layout(&job, &pat.stock, &pat.placements);
            prop_assert!(searched.is_ok(), "{:?}", searched);
            let searched = searched.unwrap();
            let v = validate(&job, &with_layout(&job, &sol, i, &searched));
            prop_assert!(v.is_empty(), "{:#?}", v);
            let hinted = rebuild_layout_from(&job, &pat.stock, &pat.placements, Some(&pat.tree));
            prop_assert!(hinted.is_ok(), "{:?}", hinted);
            prop_assert_eq!(splits(&hinted.unwrap().tree), splits(&pat.tree), "its own tree holds");

            if pat.copies > 1 {
                continue;
            }
            for k in (0..pat.placements.len()).step_by(1 + pat.placements.len() / 5) {
                let moved = &pat.placements[k];
                if moved.w < min || moved.h < min {
                    continue;
                }
                let mut rest = pat.placements.clone();
                rest.remove(k);
                let off = rebuild_layout_from(&job, &pat.stock, &rest, Some(&pat.tree));
                prop_assert!(off.is_ok(), "taking off {:?}: {:?}", moved, off);
                let off = off.unwrap();
                let back = place_near_from(
                    &job,
                    &pat.stock,
                    &rest,
                    &moved.part,
                    Some(moved.rotated),
                    (moved.x, moved.y),
                    Some(&off.tree),
                );
                prop_assert!(back.is_ok(), "putting back {:?}: {:?}", moved, back);
                let v = validate(&job, &with_layout(&job, &sol, i, &back.unwrap().layout));
                prop_assert!(v.is_empty(), "{:#?}", v);
            }
        }
    }
}
