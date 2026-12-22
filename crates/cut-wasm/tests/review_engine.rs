//! Regression tests for the second review of the engine, through the JSON bindings: dense sheets
//! with a minimum strip that the rebuild's search used to give up on (saved from the reviewer's
//! fuzzing), the optional `tree` hint, and the errors the app now gets: `Invalid` when the
//! validator refuses a solution, `Input` for a length above the limit.

use cut_engine::*;
use cut_wasm::{place_near_json, rebuild_layout_json, solve_json, summarize_json};
use serde_json::{Value, json};

/// A saved sheet: the job, the stock row and the placements of one of its packed patterns, with
/// the job's quantities set to what the sheet holds so the sheet alone is a whole solution.
fn fixture(name: &str) -> (Job, String, Vec<Placement>) {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut job: Job = serde_json::from_value(v["job"].clone()).unwrap();
    let stock: String = serde_json::from_value(v["stock"].clone()).unwrap();
    let placements: Vec<Placement> = serde_json::from_value(v["placements"].clone()).unwrap();
    for p in &mut job.parts {
        p.quantity = placements.iter().filter(|q| q.part == p.id).count() as u32;
    }
    (job, stock, placements)
}

const FIXTURES: [&str; 2] = [
    "dense-min-strip-104-parts.json",
    "dense-min-strip-83-parts.json",
];

fn pattern(job: &Job, stock: &str, layout: &Layout) -> Pattern {
    let row = job.stock.iter().find(|s| s.id == stock).unwrap();
    Pattern {
        stock: stock.into(),
        material: row.material.clone(),
        copies: 1,
        sheet_width: row.width,
        sheet_height: row.height,
        work_area: layout.work_area,
        placements: layout.placements.clone(),
        tree: layout.tree.clone(),
        cuts: layout.cuts.clone(),
        leftovers: layout.leftovers.clone(),
        stats: layout.stats.clone(),
    }
}

fn ok(s: &str) -> Value {
    let v: Value = serde_json::from_str(s).unwrap();
    assert!(v.get("error").is_none(), "error: {v}");
    v["ok"].clone()
}

/// The saved sheets (2500 x 1250 mm, 4–4.4 mm blade, 30 and 100 mm minimum strip, 83 and 104
/// parts) used to come back `TooComplex` from the rebuild: every hand move on them was refused.
#[test]
fn dense_sheets_with_a_minimum_strip_rebuild() {
    for name in FIXTURES {
        let (job, stock, placements) = fixture(name);
        let layout =
            rebuild_layout(&job, &stock, &placements).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let sol = summarize(&job, vec![pattern(&job, &stock, &layout)], vec![]);
        let v = validate(&job, &sol);
        assert!(v.is_empty(), "{name}: {v:#?}");

        // Through the binding, without the hint (as before) and with it.
        let req = json!({ "job": job, "stock": stock, "placements": placements });
        ok(&rebuild_layout_json(&req.to_string()));
        let mut hinted = req.clone();
        hinted["tree"] = serde_json::to_value(&layout.tree).unwrap();
        ok(&rebuild_layout_json(&hinted.to_string()));
    }
}

/// On those sheets, a part at least the minimum strip both ways is taken off and dropped back
/// with the sheet's own tree as the hint, whatever the search would have needed; every result
/// passes the validator.
#[test]
fn parts_of_a_dense_sheet_come_off_and_go_back() {
    for name in FIXTURES {
        let (job, stock, placements) = fixture(name);
        let full = rebuild_layout(&job, &stock, &placements).unwrap();
        let min = job.options.min_strip;
        let mut tried = 0;
        for (k, moved) in placements.iter().enumerate() {
            if moved.w < min || moved.h < min {
                continue;
            }
            tried += 1;
            let mut rest = placements.clone();
            rest.remove(k);
            let off = rebuild_layout_from(&job, &stock, &rest, Some(&full.tree))
                .unwrap_or_else(|e| panic!("{name}: taking off {moved:?}: {e:?}"));
            let unplaced = vec![Unplaced {
                part: moved.part.clone(),
                quantity: 1,
                reason: UnplacedReason::StockExhausted,
            }];
            let sol = summarize(&job, vec![pattern(&job, &stock, &off)], unplaced);
            assert!(validate(&job, &sol).is_empty(), "{name}: off {moved:?}");

            let req = json!({
                "job": job, "stock": stock, "placements": rest, "part": moved.part,
                "rotated": moved.rotated, "drop": [moved.x, moved.y], "tree": off.tree,
            });
            let back: Dropped = serde_json::from_value(ok(&place_near_json(&req.to_string())))
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            let sol = summarize(&job, vec![pattern(&job, &stock, &back.layout)], vec![]);
            assert!(validate(&job, &sol).is_empty(), "{name}: back {moved:?}");
        }
        assert!(tried > 40, "{name}: {tried}");
    }
}

/// A `tree` that does not fit the placements (another sheet's, an index out of range, a cycle) is
/// set aside and the sheet is searched as before: never a panic, never a wrong layout.
#[test]
fn a_broken_tree_falls_back_to_the_search() {
    let (job, stock, placements) = fixture(FIXTURES[0]);
    let own = rebuild_layout(&job, &stock, &placements).unwrap();
    let (other_job, other_stock, other_placements) = fixture(FIXTURES[1]);
    let other = rebuild_layout(&other_job, &other_stock, &other_placements).unwrap();

    let mut out_of_range = own.tree.clone();
    let mut cycle = own.tree.clone();
    for n in out_of_range.nodes.iter_mut() {
        if let NodeKind::Split { first, .. } = &mut n.kind {
            *first = 10_000;
            break;
        }
    }
    // The last split listed points back at the root.
    let root = cycle.root;
    for n in cycle.nodes.iter_mut().rev() {
        if let NodeKind::Split { first, .. } = &mut n.kind {
            *first = root;
            break;
        }
    }
    let empty = CutTree {
        nodes: vec![],
        root: 0,
    };
    for tree in [other.tree, out_of_range, cycle, empty] {
        let req = json!({ "job": job, "stock": stock, "placements": placements, "tree": tree });
        let layout: Layout =
            serde_json::from_value(ok(&rebuild_layout_json(&req.to_string()))).unwrap();
        let sol = summarize(&job, vec![pattern(&job, &stock, &layout)], vec![]);
        assert!(validate(&job, &sol).is_empty());
    }
}

/// `summarize` validates the edited solution as a whole and refuses a broken one with the
/// violations, instead of handing it to the screen.
#[test]
fn a_broken_edit_is_refused_as_invalid() {
    let (job, stock, placements) = fixture(FIXTURES[0]);
    let layout = rebuild_layout(&job, &stock, &placements).unwrap();
    let mut pat = pattern(&job, &stock, &layout);
    let good = json!({ "job": job, "patterns": [pat], "unplaced": [] });
    ok(&summarize_json(&good.to_string()));

    // A part nudged onto its neighbour's blade.
    pat.placements[0].x += 1;
    let bad = json!({ "job": job, "patterns": [pat], "unplaced": [] });
    let v: Value = serde_json::from_str(&summarize_json(&bad.to_string())).unwrap();
    let list = v["error"]["Invalid"].as_array().expect("an Invalid error");
    assert!(!list.is_empty());
    assert!(list[0]["message"].is_string());

    // A placed part that is also listed unplaced: the quantities no longer add up.
    let pat = pattern(&job, &stock, &layout);
    let unplaced = [Unplaced {
        part: job.parts[0].id.clone(),
        quantity: 1,
        reason: UnplacedReason::StockExhausted,
    }];
    let twice = json!({ "job": job, "patterns": [pat], "unplaced": unplaced });
    let v: Value = serde_json::from_str(&summarize_json(&twice.to_string())).unwrap();
    assert!(v["error"]["Invalid"].is_array(), "{v}");
}

/// A length above the limit is an `Input` error from every binding that takes a job.
#[test]
fn a_length_above_the_limit_is_an_input_error() {
    let (mut job, stock, placements) = fixture(FIXTURES[0]);
    job.stock[0].trim.left = MAX_LEN + 1;
    let reqs = [
        solve_json(&json!({ "job": job }).to_string()),
        rebuild_layout_json(
            &json!({ "job": job, "stock": stock, "placements": placements }).to_string(),
        ),
        place_near_json(
            &json!({
                "job": job, "stock": stock, "placements": placements[1..],
                "part": placements[0].part, "rotated": null, "drop": [0, 0],
            })
            .to_string(),
        ),
        summarize_json(&json!({ "job": job, "patterns": [], "unplaced": [] }).to_string()),
    ];
    for out in reqs {
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(
            v["error"]["Input"]["LengthTooLarge"]["field"],
            json!("stock.trim"),
            "{v}"
        );
    }
}
