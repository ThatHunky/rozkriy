//! Search quality, judged from outside the packer.
//!
//! * The owner's v0.1.1 job: five 500 × 800 parts, free to turn, on a 2500 × 1250 sheet. A hand
//!   edit put all five on one sheet (three upright, two turned) while every level answered two
//!   sheets: a free part was never turned where it also fitted as typed.
//! * A costlier level never returns more sheets than a cheaper one. On the objective that holds
//!   for every job (`properties.rs`); in sheets it holds where sheets are the objective: one
//!   unlimited sheet size and nothing left out. With finite or mixed stock a better layout may
//!   use more items (two offcuts instead of a full sheet, or one more sheet so that nothing stays
//!   unplaced).
//! * Tiny jobs against an exact answer (`common/oracle.rs`): Thorough reaches the fewest sheets
//!   on every job of a fixed sample.

mod common;

use common::oracle::{OraclePiece, min_sheets};
use common::*;
use cut_engine::*;
use proptest::prelude::*;

const LEVELS: [Effort; 3] = [Effort::Quick, Effort::Normal, Effort::Thorough];

fn full_sheets(w: Len, h: Len) -> StockRow {
    StockRow {
        id: "s".into(),
        material: "m".into(),
        width: w,
        height: h,
        quantity: Quantity::Unlimited,
        trim: Trim::FACTORY_EDGES,
        priority: 0,
        origin: Origin::Sheet,
    }
}

/// «ФК 4 мм 2500×1250», kerf 4, trims left 10 / top 10 (the trim includes the kerf), no minimum
/// strip; one part row 500 × 800, `qty` of them.
fn owner_job(qty: u32, rotation: Rotation, effort: Effort) -> Job {
    Job {
        materials: vec![material("m", DEFAULT_KERF)],
        stock: vec![full_sheets(25000, 12500)],
        parts: vec![part("p", "m", 5000, 8000, qty, rotation)],
        options: Options {
            effort,
            ..Options::default()
        },
    }
}

fn sheets(job: &Job, effort: Effort) -> u64 {
    let mut j = job.clone();
    j.options.effort = effort;
    let sol = solve_checked(&j);
    assert_eq!(sol.totals.unplaced_count, 0, "{effort:?}");
    sol.totals.stock_items
}

/// The fewest sheets of the job's one sheet size, by the oracle. A group turns as a whole, so
/// both of its orientations are tried and the better one counts.
fn optimum(job: &Job) -> u64 {
    let s = &job.stock[0];
    let (ww, wh) = (
        s.width - s.trim.left - s.trim.right,
        s.height - s.trim.top - s.trim.bottom,
    );
    let with_group = |turned: bool| {
        let pieces: Vec<OraclePiece> = job
            .parts
            .iter()
            .flat_map(|p| {
                let grouped = matches!(p.rotation, Rotation::Group(_));
                let (w, h) = if grouped && turned {
                    (p.height, p.width)
                } else {
                    (p.width, p.height)
                };
                (0..p.quantity).map(move |_| OraclePiece {
                    w,
                    h,
                    may_turn: p.rotation == Rotation::Free,
                })
            })
            .collect();
        min_sheets(&pieces, ww, wh, job.materials[0].kerf)
    };
    [with_group(false), with_group(true)]
        .into_iter()
        .flatten()
        .min()
        .expect("every piece fits the sheet")
}

#[test]
fn the_owners_five_parts_fit_one_sheet() {
    for qty in [5, 6] {
        for effort in [Effort::Normal, Effort::Thorough] {
            let sol = solve_checked(&owner_job(qty, Rotation::Free, effort));
            assert_eq!(sol.totals.unplaced_count, 0);
            assert_eq!(sol.totals.stock_items, 1, "{qty} parts, {effort:?}");
            assert_eq!(sol.patterns[0].placements.len(), qty as usize);
        }
    }
    // Six is all one sheet takes (three across, two down, turned); the seventh opens the second.
    for qty in 1..=8 {
        let job = owner_job(qty, Rotation::Free, Effort::Thorough);
        assert_eq!(sheets(&job, Effort::Thorough), optimum(&job), "{qty} parts");
    }
}

/// One sheet is the area bound here, so Thorough cannot save a sheet over Normal. It looks for
/// the objective's next level instead, a larger leftover: Normal keeps the first one-sheet layout
/// it meets (a 2490 × 232 strip is its largest leftover), Thorough finds one with an 882 × 736
/// piece left.
#[test]
fn thorough_finds_a_larger_leftover_when_no_sheet_can_be_saved() {
    let largest = |effort| {
        let sol = solve_checked(&owner_job(5, Rotation::Free, effort));
        assert_eq!(sol.totals.stock_items, 1);
        sol.totals.largest_leftover
    };
    let (normal, thorough) = (largest(Effort::Normal), largest(Effort::Thorough));
    assert_eq!(normal, 24900 * 2320);
    assert!(thorough > normal, "Thorough {thorough}, Normal {normal}");
}

/// The hand-made layout itself (three upright, then a column of two turned) is a cuttable
/// one-sheet answer: the manual-move entry point accepts it, as it did in the app.
#[test]
fn the_hand_made_layout_is_a_valid_guillotine_layout() {
    let job = owner_job(5, Rotation::Free, Effort::Normal);
    let upright = |x: Len| Placement {
        part: "p".into(),
        x,
        y: 100,
        w: 5000,
        h: 8000,
        rotated: false,
    };
    let turned = |y: Len| Placement {
        part: "p".into(),
        x: 100 + 3 * 5040,
        y,
        w: 8000,
        h: 5000,
        rotated: true,
    };
    let placements = vec![
        upright(100),
        upright(100 + 5040),
        upright(100 + 2 * 5040),
        turned(100),
        turned(100 + 5040),
    ];
    let layout = rebuild_layout(&job, "s", &placements).expect("the owner's layout is cuttable");
    assert_eq!(layout.placements.len(), 5);
}

/// On the owner's sheet a part that may turn more freely never needs more sheets: locked, then
/// the row as one group, then every part on its own. Before the fix the freest was the worst.
#[test]
fn a_freer_part_needs_no_more_sheets_on_the_owners_sheet() {
    for qty in 1..=14 {
        for effort in [Effort::Normal, Effort::Thorough] {
            let count = |rotation: Rotation| sheets(&owner_job(qty, rotation, effort), effort);
            let locked = count(Rotation::Locked);
            let group = count(Rotation::Group("g".into()));
            let free = count(Rotation::Free);
            assert!(
                free <= group && group <= locked,
                "{qty} parts, {effort:?}: locked {locked}, group {group}, free {free}"
            );
        }
    }
}

struct SplitMix(u64);

impl SplitMix {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        ((u128::from(self.next()) * u128::from(n)) >> 64) as u64
    }
}

/// How the rows of a tiny job may turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Turning {
    Locked,
    Free,
    /// Each row locked or free.
    Mixed,
    /// Each row locked, free or in the job's one group.
    Grouped,
}

const TURNINGS: [Turning; 4] = [
    Turning::Locked,
    Turning::Free,
    Turning::Mixed,
    Turning::Grouped,
];

/// A tiny job on one unlimited sheet size (four usual ones): up to `max_pieces` pieces in one
/// to four rows, 200–1300 mm in whole centimetres, so that several fit a sheet and sizes repeat.
fn tiny_job(rng: &mut SplitMix, max_pieces: u32, turning: Turning) -> Job {
    let sizes = [
        (24400, 12200),
        (25000, 12500),
        (28000, 20700),
        (15250, 15250),
    ];
    let (w, h) = sizes[rng.below(4) as usize];
    let rows = 1 + rng.below(4) as u32;
    let mut left = max_pieces;
    let mut parts = Vec::new();
    for i in 0..rows {
        if left == 0 {
            break;
        }
        let pw = (20 + rng.below(111) as i64) * 100;
        // No taller than the work area, so every piece fits as typed.
        let ph = ((20 + rng.below(111) as i64) * 100).min(h - 100);
        let qty = 1 + rng.below(u64::from(left.min(5))) as u32;
        left -= qty;
        let rotation = match turning {
            Turning::Locked => Rotation::Locked,
            Turning::Free => Rotation::Free,
            Turning::Mixed => [Rotation::Locked, Rotation::Free][rng.below(2) as usize].clone(),
            Turning::Grouped => [
                Rotation::Locked,
                Rotation::Free,
                Rotation::Group("g".into()),
            ][rng.below(3) as usize]
                .clone(),
        };
        parts.push(part(&format!("p{i}"), "m", pw, ph, qty, rotation));
    }
    Job {
        materials: vec![material("m", DEFAULT_KERF)],
        stock: vec![full_sheets(w, h)],
        parts,
        options: Options::default(),
    }
}

fn describe(job: &Job) -> String {
    let s = &job.stock[0];
    let rows: Vec<String> = job
        .parts
        .iter()
        .map(|p| {
            let turn = match p.rotation {
                Rotation::Locked => "",
                Rotation::Free => " free",
                Rotation::Group(_) => " group",
            };
            format!("{}x{} x{}{turn}", p.width / 10, p.height / 10, p.quantity)
        })
        .collect();
    format!(
        "sheet {}x{}: {}",
        s.width / 10,
        s.height / 10,
        rows.join(", ")
    )
}

/// A fixed sample of tiny jobs of every kind of turning: Thorough reaches the exact optimum on
/// each, and no level needs more sheets than the one below. Pins today's quality: on untouched
/// v0.1.1 Thorough missed the optimum on about one job in 27 of the free kind (15 of 400).
/// A search change that loses a job here is a regression to look at, not a flaky test: the jobs
/// and the search are both deterministic.
#[test]
fn thorough_reaches_the_optimum_on_tiny_jobs() {
    for (t, turning) in TURNINGS.into_iter().enumerate() {
        let mut rng = SplitMix(0x7153_0000 + t as u64);
        for k in 0..40 {
            let mut job = tiny_job(&mut rng, 7, turning);
            job.options.node_budget = Some(60_000);
            let best = optimum(&job);
            let [quick, normal, thorough] = LEVELS.map(|e| sheets(&job, e));
            assert!(
                thorough <= normal && normal <= quick,
                "{turning:?} #{k}, {}: Quick {quick}, Normal {normal}, Thorough {thorough}",
                describe(&job)
            );
            assert_eq!(
                thorough,
                best,
                "{turning:?} #{k}, {}: Thorough is above the optimum",
                describe(&job)
            );
        }
    }
}

/// The same job with every part free needs no more sheets than with every part locked, at Normal
/// and at Thorough, on a fixed sample (the search does not guarantee it by construction: this is
/// the sweep that would have caught the bug).
#[test]
fn free_parts_need_no_more_sheets_than_locked_ones() {
    let mut rng = SplitMix(0x7153_1000);
    for k in 0..60 {
        let mut locked = tiny_job(&mut rng, 8, Turning::Locked);
        locked.options.node_budget = Some(60_000);
        let mut free = locked.clone();
        for p in &mut free.parts {
            p.rotation = Rotation::Free;
        }
        for effort in [Effort::Normal, Effort::Thorough] {
            let (l, f) = (sheets(&locked, effort), sheets(&free, effort));
            assert!(
                f <= l,
                "#{k} {effort:?}, {}: free {f}, locked {l}",
                describe(&locked)
            );
        }
    }
}

/// Prints how far each level is from the optimum on 400 tiny jobs of each kind. Not a gate: a
/// measuring tool for work on the search. `cargo test -p cut-engine --test search_quality --
/// --ignored --nocapture`.
#[test]
#[ignore = "measurement: prints each level's distance from the optimum on tiny jobs"]
fn gap_to_optimum_on_tiny_jobs() {
    for (t, turning) in TURNINGS.into_iter().enumerate() {
        let mut rng = SplitMix(0x00C0_FFEE + t as u64);
        let mut over = [0u32; 3];
        let mut total = 0u64;
        let n = 400;
        for k in 0..n {
            let job = tiny_job(&mut rng, 8, turning);
            let best = optimum(&job);
            total += best;
            for (e, effort) in LEVELS.into_iter().enumerate() {
                let got = sheets(&job, effort);
                assert!(got >= best, "the oracle is a lower bound: {turning:?} #{k}");
                if got > best {
                    over[e] += 1;
                    if effort == Effort::Thorough {
                        println!("  Thorough {got}, optimum {best}: {}", describe(&job));
                    }
                }
            }
        }
        println!(
            "{turning:?}: {n} jobs, optimum {total} sheets; jobs above the optimum: Quick {}, \
             Normal {}, Thorough {}",
            over[0], over[1], over[2]
        );
    }
}

/// One material on one unlimited sheet size, every part placeable: the jobs where "fewer sheets"
/// is the whole of the objective's first levels.
fn arb_one_size_job() -> impl Strategy<Value = Job> {
    (
        prop_oneof![Just(0i64), Just(32), Just(40)],
        any::<bool>(),
        prop_oneof![
            Just((24400i64, 12200i64)),
            Just((25000, 12500)),
            Just((28000, 20700)),
            Just((15250, 15250))
        ],
        prop::collection::vec((1500..12000i64, 1500..12000i64, 1u32..6, 0..4u8), 1..=5),
        any::<u64>(),
    )
        .prop_map(|(kerf, has_grain, (w, h), rows, seed)| Job {
            materials: vec![Material {
                id: "m".into(),
                kerf,
                has_grain,
            }],
            stock: vec![full_sheets(w, h)],
            parts: rows
                .into_iter()
                .enumerate()
                .map(|(i, (pw, ph, qty, r))| {
                    let rotation = match r {
                        0 | 1 => Rotation::Locked,
                        2 => Rotation::Free,
                        _ => Rotation::Group("g".into()),
                    };
                    // As typed it fits the work area, so nothing is left out.
                    part(
                        &format!("p{i}"),
                        "m",
                        pw.min(w - 100),
                        ph.min(h - 100),
                        qty,
                        rotation,
                    )
                })
                .collect(),
            options: Options {
                seed,
                node_budget: Some(20_000),
                ..Options::default()
            },
        })
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 192, ..ProptestConfig::default() })]

    /// Thorough ≤ Normal ≤ Quick in sheets, with everything placed and every layout valid.
    #[test]
    fn a_costlier_level_never_needs_more_sheets(job in arb_one_size_job()) {
        let mut prev: Option<u64> = None;
        for effort in LEVELS {
            let mut j = job.clone();
            j.options.effort = effort;
            let sol = solve(&j).unwrap();
            let v = validate(&j, &sol);
            prop_assert!(v.is_empty(), "{:?}: {:#?}", effort, v);
            prop_assert_eq!(sol.totals.unplaced_count, 0, "{:?}", effort);
            let n = sol.totals.stock_items;
            if let Some(p) = prev {
                prop_assert!(n <= p, "{:?}: {} sheets, the level below {}", effort, n, p);
            }
            prev = Some(n);
        }
    }
}
