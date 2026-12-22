//! The site suite (`reference/site/cutting-core.test.js`) ported: the same inputs in 0.1 mm, read
//! from `fixtures/site-cases.json` together with the site packer's own result. The gate is "never
//! more sheets than the site" on every level; where no part may turn on its own Normal must match
//! the site's sheet count exactly, which catches port bugs that "at most" would hide. With a part
//! free to turn Normal also tries the ways of laying it that the site does not know (turned
//! first, the long side along the sheet or across it, the tighter fit), after the site's own
//! passes, so there it may need fewer sheets than the site and never more.

mod common;

use common::*;
use cut_engine::*;

const LEVELS: [Effort; 3] = [Effort::Quick, Effort::Normal, Effort::Thorough];

#[test]
fn every_case_uses_no_more_sheets_than_the_site() {
    for effort in LEVELS {
        for case in site_cases(effort) {
            let sol = solve_checked(&case.job);
            let site_sheets = case.site["sheetCount"].as_u64().unwrap();
            let ours = sol.totals.stock_items;
            let site_left =
                case.site["unplaced"].as_u64().unwrap() + case.site["truncated"].as_u64().unwrap();
            assert_eq!(
                sol.totals.unplaced_count, site_left,
                "{} {effort:?}: unplaced",
                case.name
            );
            if effort == Effort::Quick {
                // Quick is the site's first strategy only; the site's search may beat it.
                continue;
            }
            assert!(
                ours <= site_sheets,
                "{} {effort:?}: {ours} sheets, the site {site_sheets}",
                case.name
            );
            // A square part lies the same either way, so it adds no pass.
            let turns_freely = case
                .job
                .parts
                .iter()
                .any(|p| p.rotation == Rotation::Free && p.width != p.height);
            if effort == Effort::Normal && !turns_freely {
                assert_eq!(
                    ours, site_sheets,
                    "{}: Normal must match the site exactly",
                    case.name
                );
            }
        }
    }
}

#[test]
fn no_overlaps_in_bounds_and_cuttable() {
    for effort in LEVELS {
        let sol = solve_checked(&site_case("no-overlaps-mixed", effort));
        assert!(sol.totals.stock_items > 0);
        assert!(sol.unplaced.is_empty());
    }
}

#[test]
fn area_conservation() {
    let sol = solve_checked(&site_case("area-conservation", Effort::Normal));
    let placed: Vec<_> = placements(&sol);
    let count: u32 = placed.iter().map(|(_, c)| c).sum();
    assert_eq!(count, 10);
    assert_eq!(sol.totals.parts_area, 10 * 3000 * 2000);
    assert!(sol.totals.parts_area <= sol.totals.stock_area);
}

#[test]
fn kerf_changes_sheet_count() {
    let no_kerf = solve_checked(&site_case("kerf-no-kerf", Effort::Normal));
    assert_eq!(
        no_kerf.totals.stock_items, 1,
        "four 500x500 tile a 1000x1000 sheet with no kerf"
    );
    let with_kerf = solve_checked(&site_case("kerf-with-kerf", Effort::Normal));
    assert!(with_kerf.totals.stock_items > 1);
}

#[test]
fn fixed_grain_never_rotates() {
    for effort in LEVELS {
        let sol = solve_checked(&site_case("fixed-grain", effort));
        for (p, _) in placements(&sol) {
            assert!(!p.rotated);
            assert_eq!((p.w, p.h), (9000, 3000));
        }
    }
}

#[test]
fn any_grain_may_rotate_to_fit() {
    let sol = solve_checked(&site_case("any-grain-rotates", Effort::Normal));
    assert!(sol.unplaced.is_empty());
    let p = &sol.patterns[0].placements[0];
    assert!(p.rotated);
    assert_eq!((p.w, p.h), (3000, 9000));
}

#[test]
fn part_larger_than_sheet_is_unplaced_not_dropped() {
    let sol = solve_checked(&site_case("larger-than-sheet", Effort::Normal));
    assert_eq!(sol.unplaced.len(), 1);
    assert_eq!(sol.unplaced[0].part, "toobig");
    assert_eq!(sol.unplaced[0].reason, UnplacedReason::LargerThanStock);
    assert_eq!(sol.totals.parts_count, 2);
}

#[test]
fn trim_eating_whole_sheet_unplaces_everything_cleanly() {
    let sol = solve_checked(&site_case("trim-eats-sheet", Effort::Normal));
    assert_eq!(sol.totals.stock_items, 0);
    assert_eq!(unplaced_of(&sol, "X"), 3);
    assert!(
        sol.unplaced
            .iter()
            .all(|u| u.reason == UnplacedReason::LargerThanStock)
    );
}

#[test]
fn empty_parts_list_packs_nothing() {
    let sol = solve_checked(&site_case("empty-parts", Effort::Thorough));
    assert_eq!(sol.totals.stock_items, 0);
    assert!(sol.patterns.is_empty());
    assert!(sol.unplaced.is_empty());
    assert_eq!(sol.totals.waste_percent, 0.0);
}

#[test]
fn deterministic_for_the_same_input() {
    for effort in LEVELS {
        let job = site_case("deterministic", effort);
        assert_eq!(solve(&job), solve(&job.clone()), "{effort:?}");
    }
}

#[test]
fn golden_order_matches_known_sheet_count() {
    for effort in LEVELS {
        let sol = solve_checked(&site_case("golden-order", effort));
        assert!(sol.unplaced.is_empty());
        assert!(sol.totals.stock_items <= 2, "{effort:?}");
    }
}

#[test]
fn chat_report_fits_one_sheet() {
    for (name, sheets) in [
        ("chat-report-2500x1250", 1),
        ("chat-report-2800x2070", 1),
        ("chat-report-1525x1525", 2),
    ] {
        for effort in [Effort::Normal, Effort::Thorough] {
            let sol = solve_checked(&site_case(name, effort));
            assert!(sol.unplaced.is_empty());
            assert_eq!(sol.totals.stock_items, sheets, "{name} {effort:?}");
            assert!(placements(&sol).iter().all(|(p, _)| !p.rotated));
        }
    }
}

#[test]
fn searched_layouts_stay_cuttable() {
    for effort in LEVELS {
        for case in site_cases(effort)
            .into_iter()
            .filter(|c| c.name.starts_with("searched-"))
        {
            let sol = solve_checked(&case.job);
            let wanted: u64 = case.job.parts.iter().map(|p| u64::from(p.quantity)).sum();
            assert_eq!(
                sol.totals.parts_count + sol.totals.unplaced_count,
                wanted,
                "{}",
                case.name
            );
        }
    }
}

#[test]
fn invalid_dimensions_are_unplaced_not_thrown() {
    let sol = solve_checked(&site_case("invalid-dimensions", Effort::Normal));
    assert_eq!(sol.totals.unplaced_count, 2);
    assert!(
        sol.unplaced
            .iter()
            .all(|u| u.reason == UnplacedReason::InvalidSize)
    );
    assert_eq!(sol.totals.parts_count, 1);
}

#[test]
fn quantity_gives_one_placement_per_piece_with_the_row_id() {
    let job = Job {
        materials: vec![material("m", 0)],
        stock: vec![sheet("s", "m", 10000, 10000, Quantity::Unlimited, 0)],
        parts: vec![part("shelf", "m", 1000, 500, 3, Rotation::Free)],
        options: Options::default(),
    };
    let sol = solve_checked(&job);
    let all = placements(&sol);
    assert_eq!(all.iter().map(|(_, c)| c).sum::<u32>(), 3);
    assert!(all.iter().all(|(p, _)| p.part == "shelf"));
}

#[test]
fn neither_orientation_fits_is_larger_than_stock() {
    let job = Job {
        materials: vec![material("m", 0)],
        stock: vec![sheet("s", "m", 5000, 5000, Quantity::Unlimited, 0)],
        parts: vec![part("p", "m", 9000, 9000, 1, Rotation::Free)],
        options: Options::default(),
    };
    let sol = solve_checked(&job);
    assert_eq!(sol.unplaced[0].reason, UnplacedReason::LargerThanStock);
}

#[test]
fn offcuts_stay_in_bounds_and_are_sorted() {
    let sol = solve_checked(&site_case("offcuts-mixed", Effort::Normal));
    for pat in &sol.patterns {
        for o in &pat.leftovers {
            assert!(o.w > 0 && o.h > 0);
        }
        for w in pat.leftovers.windows(2) {
            assert!(w[0].area() >= w[1].area(), "largest first");
        }
    }
}

#[test]
fn offcuts_exact_for_hand_verifiable_case() {
    let sol = solve_checked(&site_case("offcuts-hand", Effort::Normal));
    let pat = &sol.patterns[0];
    assert_eq!(
        pat.leftovers,
        vec![
            Rect::new(6000, 0, 4000, 10000),
            Rect::new(0, 4000, 6000, 6000)
        ]
    );
    let area: Area = pat.leftovers.iter().map(Rect::area).sum();
    assert_eq!(6000 * 4000 + area, 10000 * 10000);
}

#[test]
fn waste_and_usable_leftovers_split() {
    // The site's offcutPercent: the share of the work area in leftovers whose shorter side clears
    // a threshold. Computed here from the leftovers, as the UI will.
    let usable = |sol: &Solution, min_side: Len| -> f64 {
        let a: Area = sol
            .patterns
            .iter()
            .flat_map(|p| p.leftovers.iter().map(move |r| (r, p.copies)))
            .filter(|(r, _)| r.w.min(r.h) >= min_side)
            .map(|(r, c)| r.area() * Area::from(c))
            .sum();
        (a as f64 * 1000.0 / sol.totals.work_area as f64).round() / 10.0
    };
    let sol = solve_checked(&site_case("offcuts-hand", Effort::Normal));
    assert_eq!((sol.totals.waste_percent * 10.0).round() / 10.0, 76.0);
    assert_eq!(usable(&sol, 1000), 76.0);
    assert_eq!(usable(&sol, 5000), 36.0);
    let kerf = solve_checked(&site_case("offcut-percent-kerf", Effort::Normal));
    assert!(
        usable(&kerf, 1000) < kerf.totals.waste_percent,
        "kerf dust is waste in no leftover"
    );
}

#[test]
fn exact_fill_leaves_no_offcuts() {
    let sol = solve_checked(&site_case("exact-fill", Effort::Normal));
    assert_eq!(sol.patterns.len(), 1);
    assert!(sol.patterns[0].leftovers.is_empty());
    assert!(sol.patterns[0].cuts.is_empty());
}

#[test]
fn absurd_quantity_is_capped_and_reported() {
    let sol = solve_checked(&site_case("absurd-quantity", Effort::Normal));
    let limited: u64 = sol
        .unplaced
        .iter()
        .filter(|u| u.reason == UnplacedReason::LimitReached)
        .map(|u| u.quantity)
        .sum();
    assert_eq!(limited, 99_999_999 - MAX_PIECES);
    assert!(sol.totals.stock_items > 0);
}

#[test]
fn realistic_quantity_is_not_truncated() {
    let sol = solve_checked(&site_case("realistic-quantity", Effort::Normal));
    assert!(sol.unplaced.is_empty());
}

#[test]
fn many_large_parts_are_bounded_by_item_count() {
    let sol = solve_checked(&site_case("many-large-parts", Effort::Normal));
    assert!(sol.totals.stock_items <= MAX_ITEMS_PER_MATERIAL as u64);
    let limited: u64 = sol
        .unplaced
        .iter()
        .filter(|u| u.reason == UnplacedReason::LimitReached)
        .map(|u| u.quantity)
        .sum();
    assert_eq!(limited, 20_000 - MAX_ITEMS_PER_MATERIAL as u64);
}

#[test]
fn cap_applies_across_all_part_lines() {
    let parts = (0..30)
        .map(|i| part(&format!("p{i}"), "m", 1000, 1000, 1000, Rotation::Free))
        .collect();
    let job = Job {
        materials: vec![material("m", 30)],
        stock: vec![sheet("s", "m", 25000, 12500, Quantity::Unlimited, 100)],
        parts,
        options: Options {
            effort: Effort::Quick,
            ..Options::default()
        },
    };
    let sol = solve_checked(&job);
    let limited: u64 = sol
        .unplaced
        .iter()
        .filter(|u| u.reason == UnplacedReason::LimitReached)
        .map(|u| u.quantity)
        .sum();
    assert_eq!(limited, 30_000 - MAX_PIECES);
}

/// The two maps a buyer printed on 2026-12-15. The trim length differs from the site on purpose:
/// the site counts four full sides (2 x (W + H)); here the second pair of trim passes runs only
/// across what the first pair left (W - trims), as the saw does.
#[test]
fn placed_area_sums_the_parts_on_the_layout() {
    let thin = solve_checked(&site_case("placed-area-thin", Effort::Normal));
    assert!(thin.unplaced.is_empty());
    assert_eq!(thin.totals.stock_items, 1);
    assert_eq!(thin.totals.parts_count, 23);
    assert_eq!(
        thin.totals.parts_area,
        (21 * 320 * 370 + 2 * 1200 * 80) * 100
    );
    assert_eq!((thin.totals.waste_percent * 10.0).round() / 10.0, 7.8);
    assert_eq!(
        thin.totals.cut_count, 28,
        "three rips, seven crosscuts in each row, four around the strips"
    );
    assert_eq!(thin.totals.cut_length, 175_908);
    assert_eq!(thin.totals.trim_length, 2 * 24400 + 2 * (12200 - 200));

    let square = solve_checked(&site_case("placed-area-square", Effort::Normal));
    assert!(square.unplaced.is_empty());
    assert_eq!(square.totals.stock_items, 1);
    assert_eq!(square.totals.parts_count, 7);
    assert_eq!(square.totals.parts_area, 2_069_100 * 100);
    assert_eq!((square.totals.waste_percent * 10.0).round() / 10.0, 8.7);
    assert_eq!(square.totals.cut_count, 13);
    assert_eq!(square.totals.cut_length, 117_636);
    assert_eq!(square.totals.trim_length, 2 * 15250 + 2 * (15250 - 200));
}

#[test]
fn placed_area_leaves_out_unplaced_pieces() {
    let sol = solve_checked(&site_case("placed-area-unplaced", Effort::Normal));
    assert_eq!(sol.totals.unplaced_count, 1);
    assert_eq!(sol.totals.parts_count, 1);
    assert_eq!(sol.totals.parts_area, 6000 * 4000);

    let none = solve_checked(&site_case("placed-area-no-work-area", Effort::Normal));
    assert_eq!(none.totals.unplaced_count, 3);
    assert_eq!(none.totals.parts_count, 0);
    assert_eq!(none.totals.parts_area, 0);
    assert_eq!(none.totals.cut_count, 0);
    assert_eq!(none.totals.cut_length, 0);
    assert_eq!(
        none.totals.trim_length, 0,
        "no sheet is cut, so none is trimmed"
    );
}

#[test]
fn cut_length_by_hand_and_as_listed() {
    let one = solve_checked(&site_case("cut-length-one", Effort::Normal));
    assert_eq!(one.totals.cut_count, 2);
    assert_eq!(one.totals.cut_length, 10000 + 6000);
    assert_eq!(one.totals.trim_length, 0);

    let two = solve_checked(&site_case("cut-length-two-sheets", Effort::Normal));
    assert_eq!(two.totals.stock_items, 2);
    assert_eq!(
        two.patterns.len(),
        1,
        "two identical sheets are one pattern"
    );
    assert_eq!(two.patterns[0].copies, 2);
    assert_eq!(two.totals.trim_length, 2 * (2 * 10000 + 2 * 9800));
    assert_eq!(two.totals.cut_count, 4);
    assert_eq!(two.totals.cut_length, 2 * (9800 + 9000));
    let listed: Len = two
        .patterns
        .iter()
        .map(|p| {
            p.cuts
                .iter()
                .filter(|c| matches!(c.kind, CutKind::Saw { .. }))
                .map(|c| c.length)
                .sum::<Len>()
                * Len::from(p.copies)
        })
        .sum();
    assert_eq!(two.totals.cut_length, listed);
}
