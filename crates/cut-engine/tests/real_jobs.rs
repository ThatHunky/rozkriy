//! A workshop's real jobs (`bench/jobs/real-*.json`, transcribed from its printed cutting maps)
//! with the app's defaults: 4 mm kerf, 10 mm trim on the two factory edges (left and top), trim
//! includes the kerf, no minimum strip. Every level must give a valid layout, and with the parts
//! free to turn (some were turned on the maps) Normal must not need more sheets than the
//! reference layout. The sixth job was entered in v0.1.1 (five 500 × 800 parts, one sheet by
//! hand where every level answered two).

use cut_engine::*;
use serde_json::Value;

const JOBS: [&str; 6] = [
    include_str!("../../../bench/jobs/real-plywood-4mm.json"),
    include_str!("../../../bench/jobs/real-plywood-6mm.json"),
    include_str!("../../../bench/jobs/real-plywood-9mm.json"),
    include_str!("../../../bench/jobs/real-okoume.json"),
    include_str!("../../../bench/jobs/real-blockboard.json"),
    include_str!("../../../bench/jobs/real-plywood-4mm-500x800.json"),
];

fn real_job(text: &str, rotation: Rotation, effort: Effort) -> (Job, u64) {
    let d: Value = serde_json::from_str(text).unwrap();
    let n = |v: &Value| (v.as_f64().unwrap_or(0.0) * 10.0).round() as Len;
    let t = &d["trim"];
    let trim = Trim {
        left: n(&t["left"]),
        top: n(&t["top"]),
        right: n(&t["right"]),
        bottom: n(&t["bottom"]),
    };
    assert_eq!(
        trim,
        Trim::FACTORY_EDGES,
        "the maps use the app's default trim"
    );
    let kerf = n(&d["kerf_assumed"]);
    assert_eq!(kerf, DEFAULT_KERF);
    let row = StockRow {
        id: "1".into(),
        material: "m".into(),
        width: n(&d["sheet"]["x"]),
        height: n(&d["sheet"]["y"]),
        quantity: Quantity::Unlimited,
        trim,
        priority: 0,
        origin: Origin::Sheet,
    };
    let mut stock = vec![row.clone()];
    // The 9 mm job's 2500 x 900 part came off a second, untrimmed sheet (see the file's note).
    if let Some(extra) = d["reference"]["sheets_by_stock_row"]["2"].as_u64() {
        stock.push(StockRow {
            id: "2".into(),
            quantity: Quantity::Fixed(extra as u32),
            trim: Trim::default(),
            ..row
        });
    }
    let parts = d["parts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| Part {
            id: format!("r{}", p["row"]),
            material: "m".into(),
            width: n(&p["x"]),
            height: n(&p["y"]),
            quantity: p["qty"].as_u64().unwrap() as u32,
            rotation: rotation.clone(),
            edges: Edges::default(),
            label: String::new(),
        })
        .collect();
    let options = Options {
        effort,
        node_budget: Some(100_000),
        ..Options::default()
    };
    assert!(
        options.trim_includes_kerf && options.min_strip == 0,
        "the app's defaults"
    );
    let job = Job {
        materials: vec![Material {
            id: "m".into(),
            kerf,
            has_grain: true,
        }],
        stock,
        parts,
        options,
    };
    (job, d["reference"]["sheets_used"].as_u64().unwrap())
}

#[test]
fn real_jobs_are_valid_on_every_level() {
    for text in JOBS {
        for rotation in [Rotation::Locked, Rotation::Free] {
            for effort in [Effort::Quick, Effort::Normal, Effort::Thorough] {
                let (job, _) = real_job(text, rotation.clone(), effort);
                let sol = solve(&job).unwrap();
                let v = validate(&job, &sol);
                assert!(v.is_empty(), "{v:#?}");
                for pat in &sol.patterns {
                    if pat.stock == "1" {
                        assert_eq!(
                            (pat.work_area.x, pat.work_area.y),
                            (100, 100),
                            "parts start at the trim line"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn real_jobs_need_no_more_sheets_than_the_reference() {
    for text in JOBS {
        let (job, reference) = real_job(text, Rotation::Free, Effort::Normal);
        let sol = solve(&job).unwrap();
        assert_eq!(sol.totals.unplaced_count, 0);
        assert!(
            sol.totals.stock_items <= reference,
            "{}: {} sheets, the reference {reference}",
            job.parts.len(),
            sol.totals.stock_items
        );
    }
}

/// The 9 mm job: the reference used 14 trimmed sheets plus the untrimmed one; the area bound is
/// 13 + 1. Thorough reaches the bound with its default budget when the parts may turn.
#[test]
fn thorough_beats_the_reference_on_the_9mm_job() {
    let (mut job, reference) = real_job(JOBS[2], Rotation::Free, Effort::Thorough);
    job.options.node_budget = None;
    let sol = solve(&job).unwrap();
    assert_eq!(sol.totals.unplaced_count, 0);
    assert_eq!(reference, 15);
    assert_eq!(sol.totals.stock_items, 14);
}
