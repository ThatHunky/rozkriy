//! Regression tests for the independent review of the engine (PR #6): the manual drop's candidate
//! spots, duplicate ids, the one meaning of a cut's offset.

mod common;

use common::*;
use cut_engine::*;

fn drop_job(side: Len, kerf: Len) -> Job {
    Job {
        materials: vec![material("m", kerf)],
        stock: vec![sheet("s", "m", side, side, Quantity::Fixed(1), 0)],
        parts: vec![
            part("a", "m", side * 2 / 5, side * 2 / 5, 1, Rotation::Locked),
            part("b", "m", side * 14 / 25 - 1, side, 1, Rotation::Locked),
        ],
        options: Options::default(),
    }
}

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

/// `place_near` used to look only at the leftovers of the one tree `rebuild_layout` chose: a spot
/// that is cuttable under another tree was refused with `NoRoom`.
#[test]
fn place_near_finds_a_spot_cuttable_under_another_tree() {
    // 1000 x 1000 (0.1 mm units), 4 mm blade: A is 400 x 400 at the origin; B is 560 x 1000 right
    // of it, one blade away. The rebuilt tree of A alone cuts across at 400 first, leaving no
    // leftover B fits, but a vertical cut at 400 first works.
    for side in [1000, 10_000] {
        let job = drop_job(side, 40);
        let (a_side, kerf) = (side * 2 / 5, 40);
        let a = placement("a", 0, 0, a_side, a_side);
        let b_w = side * 14 / 25 - 1;
        let b = placement("b", a_side + kerf, 0, b_w, side);
        // Sanity: both together are cuttable.
        assert!(
            rebuild_layout(&job, "s", &[a.clone(), b.clone()]).is_ok(),
            "side {side}"
        );
        let dropped = place_near(&job, "s", &[a], "b", None, (a_side + kerf, 0))
            .unwrap_or_else(|e| panic!("side {side}: {e:?}"));
        assert_eq!(dropped.placement, b, "side {side}");
        assert_eq!(dropped.layout.placements.len(), 2);
    }
}

/// A drop that overlaps a part is moved to the nearest clear, cuttable position.
#[test]
fn place_near_moves_a_drop_off_a_part() {
    let job = drop_job(10_000, 40);
    let a = placement("a", 0, 0, 4000, 4000);
    let dropped = place_near(&job, "s", &[a], "b", None, (100, 100)).unwrap();
    let (a_rect, b_rect) = (Rect::new(0, 0, 4000, 4000), dropped.placement.rect());
    assert!(
        b_rect.x >= a_rect.right() + 40 || b_rect.y >= a_rect.bottom() + 40,
        "{b_rect:?} must clear the blade"
    );
}

/// No clear position at all is `NoRoom`, quickly.
#[test]
fn place_near_reports_no_room_when_nothing_is_clear() {
    let job = Job {
        materials: vec![material("m", 40)],
        stock: vec![sheet("s", "m", 1000, 1000, Quantity::Fixed(1), 0)],
        parts: vec![
            part("a", "m", 1000, 1000, 1, Rotation::Locked),
            part("b", "m", 100, 100, 1, Rotation::Locked),
        ],
        options: Options::default(),
    };
    let a = placement("a", 0, 0, 1000, 1000);
    assert_eq!(
        place_near(&job, "s", &[a], "b", None, (0, 0)).unwrap_err(),
        PlaceError::NoRoom
    );
}

fn dup_job() -> Job {
    Job {
        materials: vec![material("m", 40)],
        stock: vec![sheet("s", "m", 10_000, 10_000, Quantity::Unlimited, 0)],
        parts: vec![
            part("x", "m", 1000, 1000, 1, Rotation::Locked),
            part("y", "m", 2000, 500, 1, Rotation::Locked),
        ],
        options: Options::default(),
    }
}

#[test]
fn duplicate_ids_are_refused() {
    let mut j = dup_job();
    j.parts[1].id = "x".into();
    assert_eq!(
        solve(&j).unwrap_err(),
        InputError::DuplicatePartId("x".into())
    );
    assert_eq!(
        solve_with_clock(&j, None).unwrap_err(),
        InputError::DuplicatePartId("x".into())
    );

    let mut j = dup_job();
    j.stock
        .push(sheet("s", "m", 5000, 5000, Quantity::Unlimited, 0));
    assert_eq!(
        solve(&j).unwrap_err(),
        InputError::DuplicateStockId("s".into())
    );

    let mut j = dup_job();
    j.materials.push(material("m", 0));
    assert_eq!(
        solve(&j).unwrap_err(),
        InputError::DuplicateMaterialId("m".into())
    );

    assert!(solve(&dup_job()).is_ok());
}

/// Every cut reports where its blade starts, measured from the piece's own edge, trims included;
/// `blade` is the width, so the blade ends at `at + blade`.
#[test]
fn every_cut_offset_is_where_the_blade_starts() {
    for includes_kerf in [true, false] {
        let mut j = dup_job();
        j.stock[0].trim = Trim {
            left: 100,
            top: 100,
            right: 150,
            bottom: 150,
        };
        j.options.trim_includes_kerf = includes_kerf;
        let sol = solve_checked(&j);
        let pat = &sol.patterns[0];
        let trims: Vec<_> = pat.cuts.iter().filter(|c| c.stage == 0).collect();
        assert_eq!(trims.len(), 4);
        for c in &pat.cuts {
            let edge = if c.line == Line::Vertical {
                c.piece.x
            } else {
                c.piece.y
            };
            assert_eq!(c.blade, 40);
            assert_eq!(c.offset, c.at - edge, "{c:?}");
        }
        let w = pat.work_area;
        for c in trims {
            let CutKind::Trim { side } = c.kind else {
                unreachable!()
            };
            // The blade lies on the waste side: it ends at the work area's edge on the left and
            // top, starts at it on the right and bottom.
            match side {
                Side::Left => assert_eq!(c.at + c.blade, w.x),
                Side::Top => assert_eq!(c.at + c.blade, w.y),
                Side::Right => assert_eq!(c.at, w.right()),
                Side::Bottom => assert_eq!(c.at, w.bottom()),
            }
        }
    }
}
