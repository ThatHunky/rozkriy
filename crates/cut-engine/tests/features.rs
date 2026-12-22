//! What the site never did: several materials, finite mixed stock with priority, trim per side and
//! both trim readings, the minimum strip, the first-cut direction, groups, grain, edge bands, the
//! sawyer's cut sequence, manual moves, the safety stop, and the validator catching broken results.

mod common;

use std::cell::Cell;

use common::*;
use cut_engine::*;

fn job(materials: Vec<Material>, stock: Vec<StockRow>, parts: Vec<Part>) -> Job {
    Job {
        materials,
        stock,
        parts,
        options: Options::default(),
    }
}

fn with(mut job: Job, f: impl FnOnce(&mut Options)) -> Job {
    f(&mut job.options);
    job
}

const LEVELS: [Effort; 3] = [Effort::Quick, Effort::Normal, Effort::Thorough];

#[test]
#[allow(clippy::assertions_on_constants)]
fn the_validator_runs_inside_solve_in_test_builds() {
    assert!(
        cfg!(debug_assertions),
        "tests must run with debug assertions, so solve() validates every result"
    );
}

#[test]
fn parts_go_only_onto_their_own_material() {
    let j = job(
        vec![material("ply15", 32), material("mdf", 44)],
        vec![
            sheet("ply", "ply15", 24400, 12200, Quantity::Unlimited, 100),
            sheet("mdf-sheet", "mdf", 28000, 20700, Quantity::Unlimited, 100),
        ],
        vec![
            part("a", "ply15", 6000, 4000, 5, Rotation::Locked),
            part("b", "mdf", 8000, 3000, 7, Rotation::Free),
            part("c", "oak", 1000, 1000, 1, Rotation::Free),
        ],
    );
    for effort in LEVELS {
        let sol = solve_checked(&with(j.clone(), |o| o.effort = effort));
        for pat in &sol.patterns {
            for p in &pat.placements {
                let want = if p.part == "a" { "ply15" } else { "mdf" };
                assert_eq!(pat.material, want);
            }
        }
        assert_eq!(
            sol.unplaced,
            vec![Unplaced {
                part: "c".into(),
                quantity: 1,
                reason: UnplacedReason::UnknownMaterial
            }]
        );
        assert_eq!(sol.materials.len(), 2);
        assert_eq!(
            sol.materials[0].totals.parts_count + sol.materials[1].totals.parts_count,
            12
        );
    }
}

#[test]
fn higher_priority_stock_is_used_first_and_finite_stock_runs_out() {
    // Two offcuts (priority 10) and a fresh sheet row with two items.
    let mut off = sheet("off", "m", 10000, 8000, Quantity::Fixed(2), 0);
    off.priority = 10;
    off.origin = Origin::Offcut;
    let full = sheet("full", "m", 24400, 12200, Quantity::Fixed(2), 0);
    let j = job(
        vec![material("m", 32)],
        vec![full, off],
        vec![part("p", "m", 4500, 3500, 8, Rotation::Locked)],
    );
    for effort in LEVELS {
        let sol = solve_checked(&with(j.clone(), |o| o.effort = effort));
        let used = |id: &str| sol.stock_use.iter().find(|u| u.stock == id).unwrap().used;
        assert!(sol.unplaced.is_empty(), "{effort:?}");
        assert_eq!(
            used("off"),
            2,
            "{effort:?}: both offcuts are used before any full sheet"
        );
        assert!(used("full") <= 1, "{effort:?}");
    }
    // Not enough stock: what does not fit is reported, not dropped.
    let short = job(
        vec![material("m", 32)],
        vec![sheet("one", "m", 10000, 10000, Quantity::Fixed(1), 0)],
        vec![part("p", "m", 6000, 6000, 3, Rotation::Locked)],
    );
    let sol = solve_checked(&short);
    assert_eq!(sol.totals.stock_items, 1);
    assert_eq!(unplaced_of(&sol, "p"), 2);
    assert_eq!(sol.unplaced[0].reason, UnplacedReason::StockExhausted);
    // A part that fits only a row with nothing left ran out of stock; it is not too large.
    let gone = job(
        vec![material("m", 32)],
        vec![
            sheet("big", "m", 20000, 15000, Quantity::Fixed(0), 0),
            sheet("small", "m", 10000, 10000, Quantity::Fixed(3), 0),
        ],
        vec![
            part("p", "m", 18000, 12000, 1, Rotation::Locked),
            part("q", "m", 25000, 12000, 1, Rotation::Locked),
        ],
    );
    let sol = solve_checked(&gone);
    let reason = |id: &str| sol.unplaced.iter().find(|u| u.part == id).unwrap().reason;
    assert_eq!(reason("p"), UnplacedReason::StockExhausted);
    assert_eq!(reason("q"), UnplacedReason::LargerThanStock);
}

#[test]
fn a_cheaper_item_replaces_a_mostly_empty_sheet() {
    // The last part alone would open a second full sheet; the small offcut row takes it instead.
    let full = sheet("full", "m", 24400, 12200, Quantity::Unlimited, 0);
    let small = sheet("small", "m", 6000, 6000, Quantity::Fixed(1), 0);
    let j = job(
        vec![material("m", 32)],
        vec![full, small],
        vec![
            part("big", "m", 24400, 12200, 1, Rotation::Locked),
            part("tiny", "m", 5000, 5000, 1, Rotation::Locked),
        ],
    );
    let quick = solve_checked(&with(j.clone(), |o| o.effort = Effort::Quick));
    let normal = solve_checked(&j);
    assert_eq!(quick.totals.stock_items, 2);
    let used = |s: &Solution, id: &str| s.stock_use.iter().find(|u| u.stock == id).unwrap().used;
    assert_eq!(used(&normal, "full"), 1);
    assert_eq!(
        used(&normal, "small"),
        1,
        "the small item replaces a second full sheet"
    );
    assert!(normal.totals.stock_area < quick.totals.stock_area);
}

#[test]
fn trim_per_side_and_both_trim_readings() {
    let mut row = sheet("s", "m", 10000, 8000, Quantity::Unlimited, 0);
    row.trim = Trim {
        left: 100,
        top: 0,
        right: 200,
        bottom: 50,
    };
    let j = job(
        vec![material("m", 40)],
        vec![row],
        vec![part("p", "m", 3000, 2000, 4, Rotation::Free)],
    );

    let incl = solve_checked(&j);
    assert_eq!(
        incl.patterns[0].work_area,
        Rect::new(100, 0, 10000 - 300, 8000 - 50)
    );
    let trims: Vec<_> = incl.patterns[0]
        .cuts
        .iter()
        .filter(|c| matches!(c.kind, CutKind::Trim { .. }))
        .collect();
    assert_eq!(trims.len(), 3, "no pass on the untrimmed top");
    assert!(
        incl.patterns[0].cuts.iter().take(3).all(|c| c.stage == 0),
        "trims are listed first"
    );

    let excl = solve_checked(&with(j, |o| o.trim_includes_kerf = false));
    assert_eq!(
        excl.patterns[0].work_area,
        Rect::new(140, 0, 10000 - 300 - 80, 8000 - 50 - 40),
        "a blade after each trimmed side, none on the untrimmed one"
    );
}

#[test]
fn minimum_strip_rejects_slivers() {
    // 995 mm on 1000 leaves 5 mm: allowed without a minimum, refused with a 10 mm minimum.
    let j = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![part("p", "m", 9950, 9950, 1, Rotation::Locked)],
    );
    assert!(solve_checked(&j).unplaced.is_empty());
    let strict = solve_checked(&with(j, |o| o.min_strip = 100));
    // Refused for the minimum strip alone, and told so.
    assert_eq!(strict.unplaced[0].reason, UnplacedReason::MinStripConflict);

    // Two 495 mm parts side by side with a 3 mm blade leave a 4 mm strip: with the minimum the
    // second goes elsewhere, and every leftover strip is either dust or at least 10 mm.
    let pair = job(
        vec![material("m", 30)],
        vec![sheet("s", "m", 10000, 20000, Quantity::Unlimited, 0)],
        vec![part("p", "m", 4950, 3000, 2, Rotation::Locked)],
    );
    for effort in LEVELS {
        let sol = solve_checked(&with(pair.clone(), |o| {
            o.min_strip = 100;
            o.effort = effort;
        }));
        assert!(sol.unplaced.is_empty());
        let p = &sol.patterns[0].placements;
        assert!(
            p.len() == 2 && p[0].x == p[1].x,
            "{effort:?}: stacked, not side by side"
        );
    }
    // Dust is not a strip: a remainder narrower than the blade is allowed.
    let dust = job(
        vec![material("m", 40)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![part("p", "m", 9980, 5000, 1, Rotation::Locked)],
    );
    assert!(
        solve_checked(&with(dust, |o| o.min_strip = 100))
            .unplaced
            .is_empty()
    );
}

#[test]
fn first_cut_direction_holds_on_every_item() {
    let j = job(
        vec![material("m", 32)],
        vec![sheet("s", "m", 24400, 12200, Quantity::Unlimited, 100)],
        vec![
            part("a", "m", 7000, 4000, 6, Rotation::Free),
            part("b", "m", 3000, 9000, 4, Rotation::Free),
            part("c", "m", 24000, 500, 2, Rotation::Locked),
        ],
    );
    for (dir, line) in [
        (FirstCut::AlongX, Line::Horizontal),
        (FirstCut::AlongY, Line::Vertical),
    ] {
        for effort in LEVELS {
            let sol = solve_checked(&with(j.clone(), |o| {
                o.first_cut = dir;
                o.effort = effort;
            }));
            for pat in &sol.patterns {
                let root = &pat.tree.nodes[pat.tree.root];
                if let NodeKind::Split { line: l, .. } = root.kind {
                    assert_eq!(l, line, "{dir:?} {effort:?}");
                }
                let first_saw = pat
                    .cuts
                    .iter()
                    .find(|c| matches!(c.kind, CutKind::Saw { .. }))
                    .unwrap();
                assert_eq!(first_saw.line, line);
            }
        }
    }
    // A full-width part leaves no vertical first cut: with AlongY it cannot be placed.
    let wide = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![part("w", "m", 10000, 3000, 1, Rotation::Locked)],
    );
    let sol = solve_checked(&with(wide, |o| o.first_cut = FirstCut::AlongY));
    // Turned it would fit (a vertical cut at 300 mm), but the grain holds it.
    assert_eq!(sol.unplaced[0].reason, UnplacedReason::GrainBlocksTurn);
}

#[test]
fn groups_turn_together() {
    // "door" parts only fit turned; their group must then be turned throughout.
    let g = Rotation::Group("front".into());
    let j = job(
        vec![material("m", 32)],
        vec![sheet("s", "m", 12000, 24000, Quantity::Unlimited, 0)],
        vec![
            part("door", "m", 20000, 5000, 2, g.clone()),
            part("drawer", "m", 4000, 2000, 6, g.clone()),
            part("free", "m", 3000, 1000, 5, Rotation::Free),
        ],
    );
    for effort in LEVELS {
        let sol = solve_checked(&with(j.clone(), |o| o.effort = effort));
        assert!(sol.unplaced.is_empty());
        for (p, _) in placements(&sol) {
            if p.part != "free" {
                assert!(p.rotated, "{effort:?}: {} must turn with its group", p.part);
            }
        }
    }
    // Members that cannot agree: the minority is reported, not turned against the rule.
    let conflict = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 10000, 5000, Quantity::Unlimited, 0)],
        vec![
            part("long", "m", 9000, 1000, 3, Rotation::Group("g".into())),
            part("tall", "m", 1000, 9000, 1, Rotation::Group("g".into())),
        ],
    );
    let sol = solve_checked(&conflict);
    assert_eq!(unplaced_of(&sol, "tall"), 1);
    assert_eq!(
        sol.unplaced[0].reason,
        UnplacedReason::GroupOrientationConflict
    );
}

#[test]
fn grain_locks_turning_only_on_materials_with_grain() {
    let mk = |grain: bool| {
        let mut m = material("m", 0);
        m.has_grain = grain;
        job(
            vec![m],
            vec![sheet("s", "m", 5000, 9500, Quantity::Unlimited, 0)],
            vec![part("p", "m", 9000, 3000, 1, Rotation::Locked)],
        )
    };
    let grain = solve_checked(&mk(true));
    assert_eq!(grain.unplaced[0].reason, UnplacedReason::GrainBlocksTurn);
    let plain = solve_checked(&mk(false));
    assert!(plain.unplaced.is_empty());
    assert!(plain.patterns[0].placements[0].rotated);
}

#[test]
fn edge_band_length_is_summed_per_band() {
    let mut p = part("p", "m", 6000, 4000, 3, Rotation::Free);
    p.edges = Edges {
        top: Some("pvc2".into()),
        bottom: Some("pvc2".into()),
        left: Some("abs1".into()),
        right: None,
    };
    let j = job(
        vec![material("m", 32)],
        vec![sheet("s", "m", 24400, 12200, Quantity::Unlimited, 0)],
        vec![p],
    );
    let sol = solve_checked(&j);
    assert_eq!(
        sol.totals.band_length,
        vec![
            ("abs1".to_string(), 3 * 4000),
            ("pvc2".to_string(), 3 * 2 * 6000)
        ]
    );
}

#[test]
fn cut_sequence_reads_from_the_piece_edge_by_stage() {
    // One 600x400 part on 1000x1000, no kerf: a rip at 600 across the sheet, then a cross-cut at
    // 400 across the 600 strip.
    let sol = solve_checked(&site_case("cut-length-one", Effort::Normal));
    let cuts = &sol.patterns[0].cuts;
    assert_eq!(cuts.len(), 2);
    assert_eq!(
        (cuts[0].stage, cuts[0].line, cuts[0].offset, cuts[0].length),
        (1, Line::Vertical, 6000, 10000)
    );
    assert_eq!(
        (cuts[1].stage, cuts[1].line, cuts[1].offset, cuts[1].length),
        (2, Line::Horizontal, 4000, 6000)
    );
    assert_eq!(cuts[1].piece, Rect::new(0, 0, 6000, 10000));

    // Three rows of parts: all rips first, every rip measured from the edge of what is left.
    let thin = solve_checked(&site_case("placed-area-thin", Effort::Normal));
    let pat = &thin.patterns[0];
    let mut last = 0;
    for c in &pat.cuts {
        assert!(c.stage >= last, "stages never go back");
        last = c.stage;
        let edge = if c.line == Line::Vertical {
            c.piece.x
        } else {
            c.piece.y
        };
        assert_eq!(c.offset, c.at - edge);
    }
    let rips: Vec<_> = pat.cuts.iter().filter(|c| c.stage == 1).collect();
    assert!(rips.len() >= 2 && rips.iter().all(|c| c.line == rips[0].line));
    // Trims (stage 0) come first.
    assert!(pat.cuts.iter().take_while(|c| c.stage == 0).count() == 4);
}

#[test]
fn identical_layouts_are_one_pattern_with_copies() {
    let j = job(
        vec![material("m", 32)],
        vec![sheet("s", "m", 24400, 12200, Quantity::Unlimited, 100)],
        vec![part("p", "m", 11000, 5800, 12, Rotation::Locked)],
    );
    let sol = solve_checked(&j);
    assert_eq!(sol.totals.stock_items, 3);
    assert_eq!(sol.patterns.len(), 1);
    assert_eq!(sol.patterns[0].copies, 3);
}

#[test]
fn every_level_is_deterministic_and_never_worse_than_the_one_below() {
    let j = job(
        vec![material("a", 32), material("b", 44)],
        vec![
            sheet("a1", "a", 24400, 12200, Quantity::Unlimited, 100),
            sheet("a2", "a", 15250, 15250, Quantity::Fixed(2), 100),
            sheet("b1", "b", 28000, 20700, Quantity::Unlimited, 100),
        ],
        vec![
            part("p1", "a", 7200, 5600, 7, Rotation::Locked),
            part("p2", "a", 3100, 2900, 11, Rotation::Free),
            part("p3", "a", 12000, 3000, 3, Rotation::Group("g".into())),
            part("p4", "b", 9000, 6000, 9, Rotation::Free),
            part("p5", "b", 4000, 4000, 5, Rotation::Locked),
        ],
    );
    let mut prev: Option<Solution> = None;
    for effort in LEVELS {
        let jj = with(j.clone(), |o| o.effort = effort);
        let a = solve_checked(&jj);
        assert_eq!(a, solve(&jj).unwrap(), "{effort:?} is not deterministic");
        if let Some(p) = prev {
            assert!(a.totals.unplaced_count <= p.totals.unplaced_count);
            if a.totals.unplaced_count == p.totals.unplaced_count {
                assert!(
                    a.totals.stock_area <= p.totals.stock_area,
                    "{effort:?} uses more stock"
                );
            }
        }
        prev = Some(a);
    }
}

/// A clock that moves one second each time it is read.
struct Ticking(Cell<u64>);

impl Clock for Ticking {
    fn now_ms(&self) -> u64 {
        let t = self.0.get();
        self.0.set(t + 1000);
        t
    }
}

#[test]
fn the_time_cap_is_a_flagged_safety_stop() {
    // Four 700x650 per 1525 sheet by width, so nine take three sheets against an area bound of two:
    // the search runs and keeps reading the clock.
    let parts = vec![part("p", "m", 7000, 6500, 9, Rotation::Locked)];
    let j = with(
        job(
            vec![material("m", 32)],
            vec![sheet("s", "m", 15250, 15250, Quantity::Unlimited, 100)],
            parts,
        ),
        |o| {
            o.effort = Effort::Thorough;
            o.time_cap_ms = Some(5000);
        },
    );
    let sol = solve_with_clock(&j, Some(&Ticking(Cell::new(0)))).unwrap();
    assert!(validate(&j, &sol).is_empty());
    assert!(sol.stopped_early);
    // Without a clock the cap is ignored and the node budget alone bounds the search.
    assert!(!solve(&j).unwrap().stopped_early);
}

// ------------------------------------------------------------------------------------------------
// Manual moves
// ------------------------------------------------------------------------------------------------

fn manual_job() -> Job {
    job(
        vec![material("m", 40)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![
            part("a", "m", 4000, 3000, 4, Rotation::Free),
            part("b", "m", 2000, 2000, 2, Rotation::Locked),
            part("e", "m", 1000, 1000, 1, Rotation::Free),
        ],
    )
}

fn pl(part: &str, x: Len, y: Len, w: Len, h: Len, rotated: bool) -> Placement {
    Placement {
        part: part.into(),
        x,
        y,
        w,
        h,
        rotated,
    }
}

#[test]
fn a_packed_layout_rebuilds_to_a_valid_tree() {
    let j = manual_job();
    let sol = solve_checked(&j);
    for pat in &sol.patterns {
        let l = rebuild_layout(&j, &pat.stock, &pat.placements).expect("cuttable");
        assert_eq!(l.stats.parts_area, pat.stats.parts_area);
        assert!(validate::guillotine(
            l.work_area,
            &l.placements.iter().map(|p| p.rect()).collect::<Vec<_>>(),
            40,
            FirstCut::Any
        ));
    }
}

#[test]
fn hand_edits_are_checked() {
    let j = manual_job();
    // A hand-made two-strip layout.
    let ok = vec![
        pl("a", 0, 0, 4000, 3000, false),
        pl("a", 4040, 0, 4000, 3000, false),
        pl("b", 0, 3040, 2000, 2000, false),
    ];
    let l = rebuild_layout(&j, "s", &ok).unwrap();
    assert!(l.cuts.iter().all(|c| c.length > 0));
    assert_eq!(l.placements.len(), 3);

    let close = vec![
        pl("a", 0, 0, 4000, 3000, false),
        pl("a", 4010, 0, 4000, 3000, false),
    ];
    assert!(matches!(
        rebuild_layout(&j, "s", &close),
        Err(LayoutError::TooClose { .. })
    ));

    let turned_locked = vec![pl("b", 0, 0, 2000, 2000, true)];
    assert!(matches!(
        rebuild_layout(&j, "s", &turned_locked),
        Err(LayoutError::RotationLocked { .. })
    ));

    let outside = vec![pl("a", 7000, 0, 4000, 3000, false)];
    assert!(matches!(
        rebuild_layout(&j, "s", &outside),
        Err(LayoutError::OutsideWorkArea { .. })
    ));

    // A pinwheel: four parts around a centre one; no straight cut crosses the square.
    let pin = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 3000, 3000, Quantity::Unlimited, 0)],
        vec![
            part("l", "m", 2000, 1000, 2, Rotation::Free),
            part("c", "m", 1000, 1000, 1, Rotation::Free),
        ],
    );
    let wheel = vec![
        pl("l", 0, 0, 2000, 1000, false),
        pl("l", 2000, 0, 1000, 2000, true),
        pl("l", 1000, 2000, 2000, 1000, false),
        pl("l", 0, 1000, 1000, 2000, true),
        pl("c", 1000, 1000, 1000, 1000, false),
    ];
    assert_eq!(
        rebuild_layout(&pin, "s", &wheel),
        Err(LayoutError::NotGuillotine)
    );
}

#[test]
fn rebuild_honours_the_minimum_strip() {
    let j = with(manual_job(), |o| o.min_strip = 100);
    // 4 + 4 + blade leaves 1960 on the right: fine. A part 30 short of the edge plus the blade
    // leaves -10: dust, fine. A part 100 short leaves 60: a sliver under 10 mm.
    assert!(rebuild_layout(&j, "s", &[pl("a", 0, 0, 4000, 3000, false)]).is_ok());
    assert!(rebuild_layout(&j, "s", &[pl("a", 5970, 0, 4000, 3000, false)]).is_ok());
    assert_eq!(
        rebuild_layout(&j, "s", &[pl("a", 5900, 0, 4000, 3000, false)]),
        Err(LayoutError::NotGuillotine)
    );
}

#[test]
fn rebuild_finds_a_cut_between_part_edges_under_the_minimum_strip() {
    // No cut flush with a part edge works: at 450 it leaves 50 beside `a`, at 700 50 beside `b2`.
    // A cut at 550 (or anywhere from 500 to 600) leaves at least 100 on both sides.
    let j = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 1000, 200, Quantity::Unlimited, 0)],
        vec![
            part("a", "m", 400, 100, 1, Rotation::Locked),
            part("c", "m", 450, 100, 1, Rotation::Locked),
            part("b1", "m", 300, 150, 1, Rotation::Locked),
            part("b2", "m", 250, 50, 1, Rotation::Locked),
        ],
    );
    let j = with(j, |o| o.min_strip = 100);
    let placed = [
        pl("a", 0, 0, 400, 100, false),
        pl("c", 0, 100, 450, 100, false),
        pl("b1", 700, 0, 300, 150, false),
        pl("b2", 750, 150, 250, 50, false),
    ];
    assert!(rebuild_layout(&j, "s", &placed).is_ok());
}

#[test]
fn a_dropped_part_lands_on_the_nearest_cuttable_spot() {
    let j = manual_job();
    let base = vec![pl("a", 0, 0, 4000, 3000, false)];
    let d = place_near(&j, "s", &base, "b", None, (6000, 500)).expect("room");
    assert!(!d.placement.rotated);
    assert_eq!(d.layout.placements.len(), 2);
    // It lands in the leftover right of the first part, close to where it was dropped.
    assert!(d.placement.x >= 4040);
    assert!(rebuild_layout(&j, "s", &d.layout.placements).is_ok());

    assert_eq!(
        place_near(&j, "s", &base, "b", Some(true), (0, 0)),
        Err(PlaceError::RotationLocked)
    );
    let full = vec![pl("a", 0, 0, 4000, 3000, false)];
    let huge = with(manual_job(), |_| {});
    let mut huge = huge;
    huge.parts
        .push(part("z", "m", 9000, 9000, 1, Rotation::Free));
    assert_eq!(
        place_near(&huge, "s", &full, "z", None, (0, 0)),
        Err(PlaceError::NoRoom)
    );
}

// ------------------------------------------------------------------------------------------------
// The validator catches broken results
// ------------------------------------------------------------------------------------------------

fn broken(j: &Job, f: impl FnOnce(&mut Solution)) -> Vec<Violation> {
    let mut sol = solve_checked(j);
    f(&mut sol);
    validate(j, &sol)
}

#[test]
fn validator_rejects_broken_solutions() {
    let j = job(
        vec![material("m", 32)],
        vec![sheet("s", "m", 24400, 12200, Quantity::Fixed(3), 100)],
        vec![
            part("a", "m", 6000, 4000, 4, Rotation::Locked),
            part("b", "m", 3000, 3000, 3, Rotation::Group("g".into())),
            part("c", "m", 2000, 1000, 3, Rotation::Group("g".into())),
        ],
    );
    assert!(
        !broken(&j, |s| s.patterns[0].placements[1].x =
            s.patterns[0].placements[0].x)
        .is_empty(),
        "overlap"
    );
    assert!(
        !broken(&j, |s| {
            let p = s.patterns[0]
                .placements
                .iter_mut()
                .find(|p| p.part == "a")
                .unwrap();
            p.rotated = true;
            std::mem::swap(&mut p.w, &mut p.h);
        })
        .is_empty(),
        "locked part turned"
    );
    assert!(
        !broken(&j, |s| s.totals.cut_length += 1).is_empty(),
        "totals"
    );
    assert!(
        !broken(&j, |s| s.patterns[0].copies += 5).is_empty(),
        "stock over-used and quantities"
    );
    assert!(
        !broken(&j, |s| s.patterns[0].placements.pop().map(|_| ()).unwrap()).is_empty(),
        "quantities"
    );
    assert!(
        !broken(&j, |s| {
            let pat = &mut s.patterns[0];
            if let Some(NodeKind::Split { at, .. }) = pat
                .tree
                .nodes
                .iter_mut()
                .map(|n| &mut n.kind)
                .find(|k| matches!(k, NodeKind::Split { .. }))
            {
                *at += 10;
            }
        })
        .is_empty(),
        "tree does not match"
    );
    assert!(
        !broken(&j, |s| s.patterns[0].cuts.reverse()).is_empty(),
        "cut order"
    );
    assert!(
        !broken(&j, |s| s.patterns[0].leftovers.clear()).is_empty(),
        "leftovers"
    );
    // A strip under the minimum: the same layout judged with a stricter rule.
    let loose = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![part("p", "m", 9950, 5000, 1, Rotation::Locked)],
    );
    let sol = solve_checked(&loose);
    let strict = with(loose.clone(), |o| o.min_strip = 100);
    assert!(
        validate(&strict, &sol)
            .iter()
            .any(|v| v.message.contains("minimum"))
    );
    // The same strip cut again crosswise is still a strip under the minimum.
    let mut sol = solve_checked(&loose);
    let pat = &mut sol.patterns[0];
    let n = pat
        .tree
        .nodes
        .iter()
        .position(|n| n.kind == NodeKind::Waste && n.rect.w == 50)
        .expect("a 5 mm strip");
    let r = pat.tree.nodes[n].rect;
    let half = r.h / 2;
    let first = pat.tree.nodes.len();
    pat.tree.nodes.push(TreeNode {
        rect: Rect::new(r.x, r.y, r.w, half),
        kind: NodeKind::Waste,
    });
    pat.tree.nodes.push(TreeNode {
        rect: Rect::new(r.x, r.y + half, r.w, r.h - half),
        kind: NodeKind::Waste,
    });
    pat.tree.nodes[n].kind = NodeKind::Split {
        line: Line::Horizontal,
        at: r.y + half,
        first,
        second: Some(first + 1),
    };
    assert!(
        validate(&strict, &sol)
            .iter()
            .any(|v| v.message.contains("leftover strip")),
        "a split strip"
    );
    // Group orientation mixed across patterns.
    let mixed = job(
        vec![material("m", 0)],
        vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        vec![
            part("x", "m", 1000, 2000, 1, Rotation::Group("g".into())),
            part("y", "m", 1000, 2000, 1, Rotation::Group("g".into())),
        ],
    );
    let v = broken(&mixed, |s| {
        let p = &mut s.patterns[0].placements[1];
        p.rotated = !p.rotated;
        std::mem::swap(&mut p.w, &mut p.h);
    });
    assert!(v.iter().any(|v| v.message.contains("group")), "{v:?}");
}
