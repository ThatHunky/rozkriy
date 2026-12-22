//! Regression tests for the second review of the engine: per-material unplaced counts, drops far
//! from the pointer, the length limit, the validator's checks of trims, totals and stock use, and
//! the reasons a part is too large.

mod common;

use common::*;
use cut_engine::*;

fn placement(part: &str, x: Len, y: Len, w: Len, h: Len) -> Placement {
    Placement {
        part: part.into(),
        x,
        y,
        w,
        h,
        rotated: false,
    }
}

/// Parts that never reach a material's packing (no positive size here) count under their
/// material's own totals when the job knows the material, and only in the job's total otherwise;
/// the editor's recount says the same.
#[test]
fn stray_unplaced_parts_count_under_their_material() {
    let job = Job {
        materials: vec![material("a", 40), material("b", 40)],
        stock: vec![
            sheet("sa", "a", 10_000, 10_000, Quantity::Unlimited, 0),
            sheet("sb", "b", 10_000, 10_000, Quantity::Unlimited, 0),
        ],
        parts: vec![
            part("ok", "a", 1000, 1000, 2, Rotation::Free),
            part("flat", "a", 0, 1000, 3, Rotation::Free),
            part("lost", "nowhere", 1000, 1000, 4, Rotation::Free),
        ],
        options: Options::default(),
    };
    let sol = solve_checked(&job);
    let of = |m: &str| {
        sol.materials
            .iter()
            .find(|t| t.material == m)
            .unwrap()
            .totals
            .unplaced_count
    };
    assert_eq!(of("a"), 3);
    assert_eq!(of("b"), 0);
    assert_eq!(sol.totals.unplaced_count, 7);
    let again = summarize(&job, sol.patterns.clone(), sol.unplaced.clone());
    let again_a = again.materials.iter().find(|t| t.material == "a").unwrap();
    assert_eq!(again_a.totals.unplaced_count, 3);
    assert_eq!(again.totals.unplaced_count, 7);
    assert!(validate(&job, &again).is_empty());
}

/// A material whose every part was taken off its sheets has no sheets and no entry in
/// `materials`; its unplaced parts still count in the job's total, and the result is valid.
#[test]
fn a_material_with_only_unplaced_parts_is_valid() {
    let job = Job {
        materials: vec![material("m", 40)],
        stock: vec![sheet("s", "m", 10_000, 10_000, Quantity::Unlimited, 0)],
        parts: vec![part("p", "m", 1000, 1000, 2, Rotation::Free)],
        options: Options::default(),
    };
    let unplaced = vec![Unplaced {
        part: "p".into(),
        quantity: 2,
        reason: UnplacedReason::StockExhausted,
    }];
    let sol = summarize(&job, vec![], unplaced);
    assert_eq!(sol.totals.unplaced_count, 2);
    assert!(
        validate(&job, &sol).is_empty(),
        "{:#?}",
        validate(&job, &sol)
    );
}

/// A drop far from the only free piece: the positions next to the drop run past 128 distinct
/// values per axis (200 parts in a row), and the free piece at the far end used to be cut off
/// with them (`NoRoom`).
#[test]
fn place_near_finds_a_free_piece_far_from_the_drop() {
    let kerf = 40;
    let mut parts = Vec::new();
    let mut placements = Vec::new();
    let mut x = 0;
    for i in 0..200 {
        let w = 200 + 7 * i;
        parts.push(part(&format!("p{i}"), "m", w, 1000, 1, Rotation::Locked));
        placements.push(placement(&format!("p{i}"), x, 0, w, 1000));
        x += w + kerf;
    }
    parts.push(part("new", "m", 300, 1000, 1, Rotation::Locked));
    let job = Job {
        materials: vec![material("m", kerf)],
        stock: vec![sheet("s", "m", x + 2000, 1000, Quantity::Fixed(1), 0)],
        parts,
        options: Options::default(),
    };
    for drop in [(0, 0), (x / 2, 0)] {
        let d = place_near(&job, "s", &placements, "new", None, drop)
            .unwrap_or_else(|e| panic!("drop {drop:?}: {e:?}"));
        assert!(d.placement.x >= x, "{:?}", d.placement);
    }
}

/// Lengths above 1 km are refused before anything is computed: an area or a sum of them could
/// overflow. The limit itself is accepted; sizes at or below zero keep their own handling.
#[test]
fn lengths_above_the_limit_are_refused() {
    let base = Job {
        materials: vec![material("m", 40)],
        stock: vec![sheet("s", "m", 10_000, 10_000, Quantity::Unlimited, 0)],
        parts: vec![part("p", "m", 1000, 1000, 1, Rotation::Free)],
        options: Options::default(),
    };
    let too_large = |j: &Job| matches!(solve(j), Err(InputError::LengthTooLarge { .. }));
    let mut j = base.clone();
    j.parts[0].width = MAX_LEN + 1;
    assert!(too_large(&j));
    assert_eq!(
        solve(&j).unwrap_err(),
        InputError::LengthTooLarge {
            field: "part.width".into(),
            id: "p".into(),
            value: MAX_LEN + 1
        }
    );
    let mut j = base.clone();
    j.stock[0].height = MAX_LEN + 1;
    assert!(too_large(&j));
    let mut j = base.clone();
    j.stock[0].trim.right = MAX_LEN + 1;
    assert!(too_large(&j));
    let mut j = base.clone();
    j.materials[0].kerf = MAX_LEN + 1;
    assert!(too_large(&j));
    let mut j = base.clone();
    j.options.min_strip = MAX_LEN + 1;
    assert!(too_large(&j));
    assert_eq!(check_job(&j), solve(&j).map(|_| ()));

    let mut j = base.clone();
    j.parts[0].width = MAX_LEN;
    j.stock[0].width = MAX_LEN;
    j.stock[0].height = MAX_LEN;
    assert!(solve_checked(&j).unplaced.is_empty());
    let mut j = base;
    j.parts[0].height = -5;
    assert_eq!(
        solve_checked(&j).unplaced[0].reason,
        UnplacedReason::InvalidSize
    );
}

fn banded_job() -> Job {
    let mut j = Job {
        materials: vec![material("m", 40), material("n", 40)],
        stock: vec![
            trimmed_row("s", "m"),
            sheet("t", "n", 8000, 8000, Quantity::Fixed(3), 0),
        ],
        parts: vec![
            part("a", "m", 3000, 2000, 3, Rotation::Free),
            part("b", "n", 2500, 1500, 2, Rotation::Free),
        ],
        options: Options::default(),
    };
    j.parts[0].edges.top = Some("pvc".into());
    j.parts[0].edges.left = Some("abs".into());
    j
}

/// A 1000 x 900 mm sheet trimmed on three sides.
fn trimmed_row(id: &str, m: &str) -> StockRow {
    let mut s = sheet(id, m, 10_000, 9000, Quantity::Unlimited, 0);
    s.trim = Trim {
        left: 100,
        top: 50,
        right: 0,
        bottom: 70,
    };
    s
}

/// One way to spoil a solution.
type Tamper = Box<dyn Fn(&mut Solution)>;

/// The validator recomputes every figure of the totals, per material too, and the stock use.
#[test]
fn the_validator_checks_every_total_and_the_stock_use() {
    let job = banded_job();
    let sol = solve_checked(&job);
    let tampered: Vec<(&str, Tamper)> = vec![
        ("work area", Box::new(|s| s.totals.work_area += 1)),
        ("waste area", Box::new(|s| s.totals.waste_area -= 1)),
        (
            "waste percent",
            Box::new(|s| s.totals.waste_percent += 0.01),
        ),
        (
            "largest leftover",
            Box::new(|s| s.totals.largest_leftover += 1),
        ),
        ("band", Box::new(|s| s.totals.band_length[0].1 += 10)),
        (
            "missing band",
            Box::new(|s| {
                s.totals.band_length.pop();
            }),
        ),
        (
            "material total",
            Box::new(|s| s.materials[1].totals.cut_length += 1),
        ),
        (
            "material unplaced",
            Box::new(|s| s.materials[0].totals.unplaced_count += 1),
        ),
        (
            "material left out",
            Box::new(|s| {
                s.materials.remove(0);
            }),
        ),
        (
            "stock use left out",
            Box::new(|s| {
                s.stock_use.pop();
            }),
        ),
        (
            "stock use twice",
            Box::new(|s| {
                let u = s.stock_use[0].clone();
                s.stock_use.push(u);
            }),
        ),
    ];
    for (what, edit) in tampered {
        let mut bad = sol.clone();
        edit(&mut bad);
        assert!(!validate(&job, &bad).is_empty(), "{what} not caught");
    }
}

/// Trim passes are matched side by side, and each runs across exactly what the passes before it
/// left of the sheet.
#[test]
fn the_validator_matches_trim_passes_by_side_and_piece() {
    let job = banded_job();
    let sol = solve_checked(&job);
    let p = sol
        .patterns
        .iter()
        .position(|p| p.stock == "s")
        .expect("a sheet of row s");
    let trims: Vec<usize> = sol.patterns[p]
        .cuts
        .iter()
        .enumerate()
        .filter(|(_, c)| matches!(c.kind, CutKind::Trim { .. }))
        .map(|(i, _)| i)
        .collect();
    assert_eq!(trims.len(), 3, "left, top and bottom are trimmed");

    // One side listed twice and another left out: the count still matches.
    let mut bad = sol.clone();
    let first_kind = bad.patterns[p].cuts[trims[0]].kind;
    bad.patterns[p].cuts[trims[1]].kind = first_kind;
    assert!(!validate(&job, &bad).is_empty(), "a side listed twice");

    // A pass across the whole sheet although an earlier pass already took a strip off.
    let mut bad = sol.clone();
    let c = &mut bad.patterns[p].cuts[trims[1]];
    c.piece = Rect::new(0, 0, 10_000, 9000);
    c.length = if c.line == Line::Vertical {
        9000
    } else {
        10_000
    };
    // The sheet's own corner is the origin, so the offset is the position.
    c.offset = c.at;
    assert!(!validate(&job, &bad).is_empty(), "a pass across the sheet");
}

/// A part refused only for the minimum strip, or only because the grain holds the turn that
/// would fit, says so; a part too large every way is still larger than the stock.
#[test]
fn a_part_too_large_is_told_apart_by_what_stops_it() {
    let job = |min_strip: Len, w: Len, h: Len, rotation: Rotation| Job {
        materials: vec![material("m", 40)],
        stock: vec![sheet("s", "m", 10_000, 5000, Quantity::Unlimited, 0)],
        parts: vec![part("p", "m", w, h, 1, rotation)],
        options: Options {
            min_strip,
            ..Options::default()
        },
    };
    let reason = |j: Job| solve_checked(&j).unplaced[0].reason;
    // 990 mm on 1000 leaves 6 mm past a 4 mm blade: under a 10 mm minimum.
    assert_eq!(
        reason(job(100, 9900, 3000, Rotation::Free)),
        UnplacedReason::MinStripConflict
    );
    assert_eq!(
        reason(job(0, 4000, 9000, Rotation::Locked)),
        UnplacedReason::GrainBlocksTurn
    );
    assert_eq!(
        reason(job(0, 12_000, 3000, Rotation::Free)),
        UnplacedReason::LargerThanStock
    );
}

/// The Thorough level stops on its node budget inside stock substitution too, not only between
/// ruin-and-recreate steps, and stays deterministic.
#[test]
fn thorough_keeps_to_its_node_budget_in_substitution() {
    let job = Job {
        materials: vec![material("m", 40)],
        stock: vec![
            sheet("big", "m", 24_400, 12_200, Quantity::Unlimited, 0),
            sheet("mid", "m", 18_000, 9000, Quantity::Fixed(4), 0),
            sheet("small", "m", 9000, 6000, Quantity::Fixed(6), 0),
        ],
        parts: (0..12)
            .map(|i| {
                part(
                    &format!("p{i}"),
                    "m",
                    1200 + 310 * i,
                    900 + 170 * i,
                    3,
                    Rotation::Free,
                )
            })
            .collect(),
        options: Options {
            effort: Effort::Thorough,
            node_budget: Some(2000),
            ..Options::default()
        },
    };
    let sol = solve_checked(&job);
    assert_eq!(sol, solve_checked(&job));
    // A packing pass between two checks can still run a little past the budget (2 011 here);
    // before substitution checked it, this job spent 3 411.
    assert!(sol.nodes_used <= 2200, "{}", sol.nodes_used);
}
