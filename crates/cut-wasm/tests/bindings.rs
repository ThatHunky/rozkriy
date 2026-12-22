//! The JSON bindings natively: the same functions the WebAssembly build exports. A real job is
//! solved, edited by hand the way the editor does it (a part moved to another sheet, a part taken
//! off), re-summed, and every edited solution must pass the engine's own validator.

use cut_engine::*;
use cut_wasm::{
    place_near_json, rebuild_layout_json, solve_json, summarize_json, summarize_solution,
    validate_json,
};
use serde_json::{Value, json};

fn kerfed_job() -> Job {
    let material = Material {
        id: "ply9".into(),
        kerf: DEFAULT_KERF,
        has_grain: true,
    };
    let stock = vec![StockRow {
        id: "full".into(),
        material: "ply9".into(),
        width: 25000,
        height: 12500,
        quantity: Quantity::Unlimited,
        trim: Trim::FACTORY_EDGES,
        priority: 0,
        origin: Origin::Sheet,
    }];
    let part = |id: &str, w: Len, h: Len, q: u32| Part {
        id: id.into(),
        material: "ply9".into(),
        width: w,
        height: h,
        quantity: q,
        rotation: Rotation::Free,
        edges: Edges {
            top: Some("pvc".into()),
            ..Edges::default()
        },
        label: String::new(),
    };
    Job {
        materials: vec![material],
        stock,
        parts: vec![
            part("a", 6750, 5500, 4),
            part("b", 5900, 1200, 8),
            part("c", 3260, 5900, 12),
            part("d", 25000, 9000, 1),
        ],
        options: Options::default(),
    }
}

fn ok(s: &str) -> Value {
    let v: Value = serde_json::from_str(s).unwrap();
    assert!(v.get("error").is_none(), "error: {v}");
    v["ok"].clone()
}

#[test]
fn solve_round_trips_and_validates() {
    let job = kerfed_job();
    let sol = ok(&solve_json(&json!({ "job": job_json(&job) }).to_string()));
    let violations = ok(&validate_json(
        &json!({ "job": job_json(&job), "solution": sol }).to_string(),
    ));
    assert_eq!(violations, json!([]));
    // The shapes the TypeScript side relies on.
    assert_eq!(job_json(&job)["stock"][0]["quantity"], json!("Unlimited"));
    assert_eq!(job_json(&job)["parts"][0]["rotation"], json!("Free"));
    assert!(sol["patterns"][0]["cuts"][0]["kind"]["Trim"]["side"].is_string());
}

fn job_json(job: &Job) -> Value {
    serde_json::to_value(job).unwrap()
}

#[test]
fn a_bad_request_is_an_error_not_a_panic() {
    let v: Value = serde_json::from_str(&solve_json("{not json")).unwrap();
    assert!(v["error"]["BadRequest"].is_string());
    let v: Value = serde_json::from_str(&rebuild_layout_json(r#"{"job":{}}"#)).unwrap();
    assert!(v["error"]["BadRequest"].is_string());
}

#[test]
fn manual_edits_stay_valid_after_summarize() {
    let job = kerfed_job();
    let sol = solve(&job).unwrap();
    assert!(sol.patterns.len() >= 2);

    // Take the last placement of the first pattern off its sheet (to the unplaced list).
    let mut patterns = sol.patterns.clone();
    let first = patterns[0].clone();
    let moved = first.placements.last().unwrap().clone();
    let remaining: Vec<Placement> = first.placements[..first.placements.len() - 1].to_vec();
    let rebuilt = ok(&rebuild_layout_json(
        &json!({ "job": job_json(&job), "stock": first.stock, "placements": remaining })
            .to_string(),
    ));
    let layout: Layout = serde_json::from_value(rebuilt).unwrap();
    // A «×N» pattern: one copy is split off and edited, the rest stay.
    if first.copies > 1 {
        patterns[0].copies -= 1;
        patterns.push(edited(&first, &layout));
    } else {
        patterns[0] = edited(&first, &layout);
    }
    let mut unplaced = sol.unplaced.clone();
    unplaced.push(Unplaced {
        part: moved.part.clone(),
        quantity: 1,
        reason: UnplacedReason::StockExhausted,
    });
    let edited_sol = ok(&summarize_json(
        &json!({ "job": job_json(&job), "patterns": patterns, "unplaced": unplaced }).to_string(),
    ));
    let edited_sol: Solution = serde_json::from_value(edited_sol).unwrap();
    assert_eq!(validate(&job, &edited_sol), vec![]);
    assert_eq!(
        edited_sol.totals.unplaced_count,
        sol.totals.unplaced_count + 1
    );

    // Put it back onto the last sheet near its top-left corner.
    let target = edited_sol.patterns.len() - 1;
    let t = &edited_sol.patterns[target];
    let dropped = ok(&place_near_json(
        &json!({
            "job": job_json(&job),
            "stock": t.stock,
            "placements": t.placements,
            "part": moved.part,
            "rotated": null,
            "drop": [t.work_area.x, t.work_area.y],
        })
        .to_string(),
    ));
    let dropped: Dropped = serde_json::from_value(dropped).unwrap();
    let mut patterns = edited_sol.patterns.clone();
    let tp = patterns[target].clone();
    if tp.copies > 1 {
        patterns[target].copies -= 1;
        patterns.push(edited(&tp, &dropped.layout));
    } else {
        patterns[target] = edited(&tp, &dropped.layout);
    }
    let unplaced: Vec<Unplaced> = edited_sol.unplaced[..edited_sol.unplaced.len() - 1].to_vec();
    let back = summarize_solution(&job, patterns, unplaced);
    assert_eq!(validate(&job, &back), vec![]);
    assert_eq!(back.totals.parts_count, sol.totals.parts_count);
}

#[test]
fn a_refused_drop_is_reported() {
    let job = kerfed_job();
    let sol = solve(&job).unwrap();
    // The full-length 2500 × 900 part cannot go onto a sheet that already holds other parts and
    // has a 10 mm trim (it needs the whole length).
    let p = sol
        .patterns
        .iter()
        .find(|p| !p.placements.iter().any(|pl| pl.part == "d"))
        .unwrap();
    let v: Value = serde_json::from_str(&place_near_json(
        &json!({
            "job": job_json(&job),
            "stock": p.stock,
            "placements": p.placements,
            "part": "d",
            "rotated": false,
            "drop": [0, 0],
        })
        .to_string(),
    ))
    .unwrap();
    assert!(v["error"].is_string() || v["error"].is_object(), "{v}");
}

fn edited(base: &Pattern, l: &Layout) -> Pattern {
    Pattern {
        copies: 1,
        work_area: l.work_area,
        placements: l.placements.clone(),
        tree: l.tree.clone(),
        cuts: l.cuts.clone(),
        leftovers: l.leftovers.clone(),
        stats: l.stats.clone(),
        ..base.clone()
    }
}
