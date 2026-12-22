//! Benchmark: cut-engine's three effort levels against the site's JavaScript packer (run through
//! node on the same inputs) and, with the default `bin-packing` feature, the `bin-packing` crate.
//!
//! Job sets: the site suite's cases (`crates/cut-engine/tests/fixtures/site-cases.json`) and
//! generated furniture-like jobs. Every job is one material with one sheet size, unlimited count
//! and the same trim on all sides, because that is all the site packer takes; the engine runs in
//! the site's reading (trim includes the kerf, no minimum strip, any first cut).
//!
//! The headline is a workshop's real jobs (`bench/jobs/real-*.json`, transcribed from its printed
//! cutting maps): our sheet count against that of the reference layout, with every part
//! locked as listed and with every part free to turn (some were turned on the maps, so the truth
//! lies between), each next to the area lower bound.
//!
//! Run from the repository root:
//! `cargo run -p cut-bench --release [-- --generated N --seed S --budget NODES --real-budget NODES]`.
//! `--budget` sets Thorough's node budget on the site and generated sets (the engine's default
//! when left out), to weigh a longer search against the sheets it saves.
//! Writes `target/bench/report.md` and `target/bench/jobs.csv`, and prints the report.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::process::Command;
use std::time::Instant;

use cut_engine::*;
use serde_json::{Value, json};

/// A job in the site's own input format (mm), kept as JSON so the node runner reads it as is.
struct BenchJob {
    set: &'static str,
    name: String,
    input: Value,
}

#[derive(Clone, Default)]
struct Run {
    sheets: u64,
    waste: f64,
    /// mm².
    largest: f64,
    unplaced: u64,
    ms: f64,
    valid: bool,
    ran: bool,
    /// The first rule a layout broke, reduced to its kind.
    issue: Option<String>,
}

const ENGINES: [&str; 5] = ["site JS", "Quick", "Normal", "Thorough", "bin-packing 0.4"];

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |name: &str, default: u64| {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .and_then(|v| v.parse().ok())
            .unwrap_or(default)
    };
    let generated = arg("--generated", 200) as usize;
    let seed = arg("--seed", 20261218);
    let thorough_budget = arg("--real-budget", 4_000_000);
    let budget = args.iter().position(|a| a == "--budget").map(|i| {
        args.get(i + 1)
            .and_then(|v| v.parse::<u64>().ok())
            .expect("--budget takes a number of nodes")
    });

    let mut jobs = site_jobs();
    jobs.extend(generated_jobs(generated, seed));

    let out_dir = PathBuf::from("target").join("bench");
    std::fs::create_dir_all(&out_dir).expect("target/bench");
    let js = run_js(&jobs, &out_dir);

    let mut results: Vec<[Run; 5]> = Vec::with_capacity(jobs.len());
    for (i, job) in jobs.iter().enumerate() {
        let mut row: [Run; 5] = Default::default();
        row[0] = js.get(i).cloned().unwrap_or_default();
        for (k, effort) in [Effort::Quick, Effort::Normal, Effort::Thorough]
            .into_iter()
            .enumerate()
        {
            row[k + 1] = run_engine(&job.input, effort, budget);
        }
        row[4] = run_bin_packing(&job.input);
        results.push(row);
        if (i + 1) % 50 == 0 {
            eprintln!("{} / {} jobs", i + 1, jobs.len());
        }
    }

    let real = real_report(thorough_budget);
    let report = format!("{}\n{real}", report(&jobs, &results, generated, seed));
    println!("{report}");
    std::fs::write(out_dir.join("report.md"), &report).expect("report");
    let mut csv = String::from(
        "set,job,engine,sheets,waste_percent,largest_leftover_mm2,unplaced,ms,valid\n",
    );
    for (job, row) in jobs.iter().zip(&results) {
        for (e, r) in ENGINES.iter().zip(row) {
            if r.ran {
                let _ = writeln!(
                    csv,
                    "{},{},{},{},{:.2},{:.0},{},{:.3},{}",
                    job.set, job.name, e, r.sheets, r.waste, r.largest, r.unplaced, r.ms, r.valid
                );
            }
        }
    }
    std::fs::write(out_dir.join("jobs.csv"), csv).expect("csv");
}

fn site_jobs() -> Vec<BenchJob> {
    let text = include_str!("../../cut-engine/tests/fixtures/site-cases.json");
    let all: Value = serde_json::from_str(text).expect("fixtures");
    all.as_array()
        .expect("array")
        .iter()
        .map(|c| BenchJob {
            set: "site suite",
            name: c["name"].as_str().unwrap_or("?").to_string(),
            input: c["input"].clone(),
        })
        .collect()
}

/// Furniture-like jobs: carcass sides, shelves, doors, backs and drawer parts, 80–2000 mm, mostly
/// locked against turning, on usual sheet sizes, with the saws' kerfs.
fn generated_jobs(n: usize, seed: u64) -> Vec<BenchJob> {
    let mut rng = SplitMix(seed);
    let sheets = [(2440, 1220), (2500, 1250), (2800, 2070), (1525, 1525)];
    let kerfs = [3.2, 4.0, 4.4];
    (0..n)
        .map(|i| {
            let (w, h) = sheets[rng.below(sheets.len())];
            let kerf = kerfs[rng.below(kerfs.len())];
            let trim = 10;
            let (ww, wh) = (w - 2 * trim, h - 2 * trim);
            let lines = 3 + rng.below(12);
            let parts: Vec<Value> = (0..lines)
                .map(|k| {
                    let free = rng.below(5) == 0;
                    // A mix of long narrow parts and panels.
                    let (a, b) = match rng.below(3) {
                        0 => (80 + rng.below(1921), 80 + rng.below(520)),
                        1 => (200 + rng.below(1001), 200 + rng.below(801)),
                        _ => (300 + rng.below(1701), 250 + rng.below(1051)),
                    };
                    let (a, b) = if rng.below(2) == 0 { (a, b) } else { (b, a) };
                    let (pw, ph) = (a.min(ww as usize), b.min(wh as usize));
                    json!({
                        "id": format!("p{k}"),
                        "width": pw,
                        "height": ph,
                        "qty": 1 + rng.below(if pw * ph > 600_000 { 4 } else { 10 }),
                        "grain": if free { "any" } else { "fixed" },
                    })
                })
                .collect();
            BenchJob {
                set: "generated",
                name: format!("gen-{i}"),
                input: json!({ "sheet": { "width": w, "height": h, "trim": trim }, "kerf": kerf, "parts": parts }),
            }
        })
        .collect()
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
    fn below(&mut self, n: usize) -> usize {
        ((u128::from(self.next()) * n as u128) >> 64) as usize
    }
}

fn mm(v: &Value) -> Len {
    (v.as_f64().unwrap_or(0.0) * 10.0).round() as Len
}

/// The same conversion as the ported site suite: one material, one unlimited sheet row.
fn to_job(input: &Value, effort: Effort) -> Job {
    let parts = input["parts"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|p| Part {
                    id: p["id"].as_str().unwrap_or("?").to_string(),
                    material: "m".into(),
                    width: mm(if p["width"].is_null() {
                        &p["w"]
                    } else {
                        &p["width"]
                    }),
                    height: mm(if p["height"].is_null() {
                        &p["h"]
                    } else {
                        &p["height"]
                    }),
                    quantity: p["qty"].as_f64().unwrap_or(0.0) as u32,
                    rotation: if p["grain"] == "any" {
                        Rotation::Free
                    } else {
                        Rotation::Locked
                    },
                    edges: Edges::default(),
                    label: String::new(),
                })
                .collect()
        })
        .unwrap_or_default();
    let s = &input["sheet"];
    Job {
        materials: vec![Material {
            id: "m".into(),
            kerf: mm(&input["kerf"]),
            has_grain: true,
        }],
        stock: vec![StockRow {
            id: "s".into(),
            material: "m".into(),
            width: mm(&s["width"]),
            height: mm(&s["height"]),
            quantity: Quantity::Unlimited,
            trim: Trim::uniform(mm(&s["trim"])),
            priority: 0,
            origin: Origin::Sheet,
        }],
        parts,
        options: Options {
            effort,
            ..Options::default()
        },
    }
}

fn run_engine(input: &Value, effort: Effort, budget: Option<u64>) -> Run {
    let mut job = to_job(input, effort);
    job.options.node_budget = budget;
    let t0 = Instant::now();
    let sol = solve(&job).expect("job ids are unique");
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    Run {
        sheets: sol.totals.stock_items,
        waste: sol.totals.waste_percent,
        largest: sol.totals.largest_leftover as f64 / 100.0,
        unplaced: sol.totals.unplaced_count,
        ms,
        valid: validate(&job, &sol).is_empty(),
        ran: true,
        issue: None,
    }
}

fn run_js(jobs: &[BenchJob], dir: &std::path::Path) -> Vec<Run> {
    let inputs: Vec<&Value> = jobs.iter().map(|j| &j.input).collect();
    let in_file = dir.join("jobs.json");
    let out_file = dir.join("site-js.json");
    std::fs::write(&in_file, serde_json::to_string(&inputs).expect("json")).expect("jobs.json");
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("js")
        .join("run-site.js");
    let status = Command::new("node")
        .arg(script)
        .arg(&in_file)
        .arg(&out_file)
        .status();
    if !matches!(status, Ok(s) if s.success()) {
        eprintln!(
            "the site's packer did not run ({status:?}; it is not in the public repository): no JS column"
        );
        return Vec::new();
    }
    let out: Value =
        serde_json::from_str(&std::fs::read_to_string(&out_file).expect("out")).expect("json");
    out.as_array()
        .expect("array")
        .iter()
        .map(|r| Run {
            sheets: r["sheets"].as_u64().unwrap_or(0),
            waste: r["wastePercent"].as_f64().unwrap_or(0.0),
            largest: r["largestLeftover"].as_f64().unwrap_or(0.0),
            unplaced: r["unplaced"].as_u64().unwrap_or(0),
            ms: r["ms"].as_f64().unwrap_or(0.0),
            valid: true,
            ran: true,
            issue: None,
        })
        .collect()
}

#[cfg(feature = "bin-packing")]
fn run_bin_packing(input: &Value) -> Run {
    use bin_packing::two_d::{RectDemand2D, Sheet2D, TwoDOptions, TwoDProblem, solve_2d};
    let job = to_job(input, Effort::Normal);
    let row = &job.stock[0];
    let kerf = job.materials[0].kerf;
    let work = Rect::new(
        row.trim.left,
        row.trim.top,
        row.width - 2 * row.trim.left,
        row.height - 2 * row.trim.top,
    );
    let demands: Vec<RectDemand2D> = job
        .parts
        .iter()
        .filter(|p| p.width > 0 && p.height > 0 && p.quantity > 0)
        .map(|p| RectDemand2D {
            name: p.id.clone(),
            width: p.width as u32,
            height: p.height as u32,
            quantity: p.quantity as usize,
            can_rotate: p.rotation == Rotation::Free,
        })
        .collect();
    if work.w <= 0
        || work.h <= 0
        || demands.is_empty()
        || demands.iter().map(|d| d.quantity).sum::<usize>() > 2000
    {
        return Run::default();
    }
    let problem = TwoDProblem {
        // The work area as the sheet: the crate has no trim. Edge relief (a part may end at the
        // edge with no blade after it, as in our model) is off: in 0.4.0 it let parts run past the
        // trimmed edge on 9 of the first 128 jobs. Without it the crate keeps one blade before the
        // far edges, a little stricter than our model.
        sheets: vec![Sheet2D {
            name: "s".into(),
            width: work.w as u32,
            height: work.h as u32,
            cost: 1.0,
            quantity: None,
            kerf: kerf as u32,
            edge_kerf_relief: false,
        }],
        demands,
    };
    let options = TwoDOptions {
        guillotine_required: true,
        seed: Some(1),
        ..TwoDOptions::default()
    };
    let t0 = Instant::now();
    let Ok(sol) = solve_2d(problem, options) else {
        return Run::default();
    };
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    let mut valid = sol.guillotine;
    let mut issue = (!sol.guillotine).then(|| "reported as not guillotine".to_string());
    let mut parts_area = 0i64;
    for layout in &sol.layouts {
        let rects: Vec<Rect> = layout
            .placements
            .iter()
            .map(|p| {
                Rect::new(
                    work.x + i64::from(p.x),
                    work.y + i64::from(p.y),
                    i64::from(p.width),
                    i64::from(p.height),
                )
            })
            .collect();
        parts_area += rects.iter().map(Rect::area).sum::<i64>();
        let v = validate::check_placements(work, &rects, kerf);
        if let Some(first) = v.first() {
            valid = false;
            let kind = if first.message.contains("leaves the work area") {
                "a part past the trimmed edge"
            } else if first.message.contains("closer than the kerf") {
                "two parts closer than the kerf"
            } else {
                "not a guillotine partition"
            };
            issue.get_or_insert_with(|| kind.to_string());
        }
    }
    let sheets = sol.sheet_count as u64;
    let work_total = sheets as f64 * work.area() as f64;
    Run {
        sheets,
        waste: if work_total > 0.0 {
            (1.0 - parts_area as f64 / work_total) * 100.0
        } else {
            0.0
        },
        largest: sol.max_usable_drop_area as f64 / 100.0,
        unplaced: sol.unplaced.iter().map(|d| d.quantity as u64).sum(),
        ms,
        valid,
        ran: true,
        issue,
    }
}

#[cfg(not(feature = "bin-packing"))]
fn run_bin_packing(_: &Value) -> Run {
    Run::default()
}

/// The workshop's real jobs, in the order the report lists them.
const REAL_JOBS: [(&str, &str); 6] = [
    (
        "real-plywood-4mm",
        include_str!("../../../bench/jobs/real-plywood-4mm.json"),
    ),
    (
        "real-plywood-6mm",
        include_str!("../../../bench/jobs/real-plywood-6mm.json"),
    ),
    (
        "real-plywood-9mm",
        include_str!("../../../bench/jobs/real-plywood-9mm.json"),
    ),
    (
        "real-okoume",
        include_str!("../../../bench/jobs/real-okoume.json"),
    ),
    (
        "real-blockboard",
        include_str!("../../../bench/jobs/real-blockboard.json"),
    ),
    (
        "real-plywood-4mm-500x800",
        include_str!("../../../bench/jobs/real-plywood-4mm-500x800.json"),
    ),
];

/// A real job as an engine job, with the app's defaults: the kerf read from the map, trim on the
/// two factory edges as listed, trim includes the kerf, no minimum strip. A second stock row is
/// added when the reference used one (the 9 mm job's untrimmed sheet, see its `note`).
fn real_job(text: &str, rotation: Rotation, effort: Effort, budget: Option<u64>) -> (Job, u64) {
    let d: Value = serde_json::from_str(text).expect("real job");
    let n = |v: &Value| (v.as_f64().unwrap_or(0.0) * 10.0).round() as Len;
    let t = &d["trim"];
    let trim = Trim {
        left: n(&t["left"]),
        top: n(&t["top"]),
        right: n(&t["right"]),
        bottom: n(&t["bottom"]),
    };
    let (w, h) = (n(&d["sheet"]["x"]), n(&d["sheet"]["y"]));
    let mut stock = vec![StockRow {
        id: "1".into(),
        material: "m".into(),
        width: w,
        height: h,
        quantity: Quantity::Unlimited,
        trim,
        priority: 0,
        origin: Origin::Sheet,
    }];
    if let Some(extra) = d["reference"]["sheets_by_stock_row"]["2"].as_u64() {
        stock.push(StockRow {
            id: "2".into(),
            quantity: Quantity::Fixed(extra as u32),
            trim: Trim::default(),
            ..stock[0].clone()
        });
    }
    let parts = d["parts"]
        .as_array()
        .expect("parts")
        .iter()
        .map(|p| Part {
            id: format!("r{}", p["row"]),
            material: "m".into(),
            width: n(&p["x"]),
            height: n(&p["y"]),
            quantity: p["qty"].as_u64().unwrap_or(0) as u32,
            rotation: rotation.clone(),
            edges: Edges::default(),
            label: String::new(),
        })
        .collect();
    let job = Job {
        materials: vec![Material {
            id: "m".into(),
            kerf: n(&d["kerf_assumed"]),
            has_grain: true,
        }],
        stock,
        parts,
        options: Options {
            effort,
            node_budget: budget,
            ..Options::default()
        },
    };
    (job, d["reference"]["sheets_used"].as_u64().unwrap_or(0))
}

/// Area lower bound: the parts that fit the first row (either way) by area, plus one item for
/// parts that only fit another row.
fn lower_bound(job: &Job) -> u64 {
    let row = &job.stock[0];
    let ww = row.width - row.trim.left - row.trim.right;
    let wh = row.height - row.trim.top - row.trim.bottom;
    let fits = |p: &Part| (p.width <= ww && p.height <= wh) || (p.height <= ww && p.width <= wh);
    let area: i128 = job
        .parts
        .iter()
        .filter(|p| fits(p))
        .map(|p| i128::from(p.width * p.height) * i128::from(p.quantity))
        .sum();
    let work = i128::from(ww * wh);
    let others = job.parts.iter().any(|p| !fits(p) && p.quantity > 0);
    ((area + work - 1) / work) as u64 + u64::from(others)
}

fn real_report(budget: u64) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "## A workshop's real jobs (headline)\n");
    let _ = writeln!(
        out,
        "Five jobs transcribed from a workshop's printed cutting maps, and a job entered in v0.1.1 (five 500x800 \
         parts on a 2500x1250 sheet). \"ref\" is the sheet count of the reference layout (for the last job, \
         the one made by hand in the app); \"LB\" the area lower bound. Each cell is sheets (unplaced parts in brackets when any), waste % of the \
         work area, and time. Thorough+ is Thorough with a {budget}-node budget. The engine runs with the app's defaults: \
         4 mm kerf, 10 mm trim on the left and top edges only, trim includes the kerf, no minimum strip. \
         \"All locked\" is not feasible for the 4 mm job: three parts are taller than the sheet as listed. \
         Its area bound of 4 is out of reach: the 820x1680, 425x1680 and 980x1430 parts need a sheet each, \
         none leaves room for a 1000x1070 (1430 + 4 + 1000 = 2434 > 2430), and those go two to a sheet, so 5 \
         is optimal.\n"
    );
    let _ = writeln!(
        out,
        "| job | rotation | LB | ref | Quick | Normal | Thorough | Thorough+ |"
    );
    let _ = writeln!(out, "|---|---|---:|---:|---|---|---|---|");
    for (name, text) in REAL_JOBS {
        for (label, rot) in [
            ("all locked", Rotation::Locked),
            ("all free", Rotation::Free),
        ] {
            let (base, reference) = real_job(text, rot.clone(), Effort::Quick, None);
            let mut cells = Vec::new();
            for (effort, b) in [
                (Effort::Quick, None),
                (Effort::Normal, None),
                (Effort::Thorough, None),
                (Effort::Thorough, Some(budget)),
            ] {
                let (job, _) = real_job(text, rot.clone(), effort, b);
                let t0 = Instant::now();
                let sol = solve(&job).expect("job ids are unique");
                let ms = t0.elapsed().as_secs_f64() * 1000.0;
                assert!(validate(&job, &sol).is_empty(), "{name}: invalid layout");
                let un = if sol.totals.unplaced_count > 0 {
                    format!(" ({} unplaced)", sol.totals.unplaced_count)
                } else {
                    String::new()
                };
                cells.push(format!(
                    "**{}**{un}, {:.1} %, {ms:.0} ms",
                    sol.totals.stock_items, sol.totals.waste_percent
                ));
            }
            let _ = writeln!(
                out,
                "| {name} | {label} | {} | {reference} | {} |",
                lower_bound(&base),
                cells.join(" | ")
            );
            eprintln!("{name} {label}: {}", cells.join(" | "));
        }
    }
    out
}

fn report(jobs: &[BenchJob], results: &[[Run; 5]], generated: usize, seed: u64) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "# cut-engine benchmark\n");
    let _ = writeln!(
        out,
        "Site suite cases plus {generated} generated jobs (seed {seed}). Sheets, waste and the largest leftover are summed or \
         averaged over the jobs every engine in the row completed; \"vs JS\" counts jobs with fewer / more sheets than the \
         site's packer; \"invalid\" counts jobs whose layout fails our validator (bin-packing: its placements, checked for \
         bounds, kerf spacing and the guillotine property). The site suite's unplaced figure is its \
         piece-cap case: 100 000 000 parts, all but the first 20 000 over the limit in both engines.\n"
    );
    // Without the site's packer the engines are compared with each other only.
    let js = results.iter().any(|r| r[0].ran);
    for set in ["site suite", "generated"] {
        let idx: Vec<usize> = (0..jobs.len()).filter(|&i| jobs[i].set == set).collect();
        let _ = writeln!(out, "## {set} ({} jobs)\n", idx.len());
        let _ = writeln!(
            out,
            "| engine | jobs run | sheets | vs JS (fewer / more) | waste % (mean) | largest leftover m² (mean) | unplaced | time ms (total) | time ms (max) | invalid |"
        );
        let _ = writeln!(out, "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
        for (e, name) in ENGINES.iter().enumerate() {
            let ran: Vec<usize> = idx
                .iter()
                .copied()
                .filter(|&i| results[i][e].ran && (results[i][0].ran || !js))
                .collect();
            if ran.is_empty() {
                let _ = writeln!(out, "| {name} | 0 | | | | | | | | |");
                continue;
            }
            let n = ran.len() as f64;
            let sheets: u64 = ran.iter().map(|&i| results[i][e].sheets).sum();
            let js_sheets: u64 = ran.iter().map(|&i| results[i][0].sheets).sum();
            let fewer = ran
                .iter()
                .filter(|&&i| results[i][e].sheets < results[i][0].sheets)
                .count();
            let more = ran
                .iter()
                .filter(|&&i| results[i][e].sheets > results[i][0].sheets)
                .count();
            let waste = ran.iter().map(|&i| results[i][e].waste).sum::<f64>() / n;
            let largest = ran.iter().map(|&i| results[i][e].largest).sum::<f64>() / n / 1e6;
            let unplaced: u64 = ran.iter().map(|&i| results[i][e].unplaced).sum();
            let total_ms: f64 = ran.iter().map(|&i| results[i][e].ms).sum();
            let max_ms = ran.iter().map(|&i| results[i][e].ms).fold(0.0, f64::max);
            let invalid = ran.iter().filter(|&&i| !results[i][e].valid).count();
            let (of_js, versus) = if js {
                (format!(" (JS {js_sheets})"), format!("{fewer} / {more}"))
            } else {
                (String::new(), "–".to_string())
            };
            let _ = writeln!(
                out,
                "| {name} | {} | {sheets}{of_js} | {versus} | {waste:.1} | {largest:.3} | {unplaced} | {total_ms:.0} | {max_ms:.1} | {invalid} |",
                ran.len()
            );
        }
        let mut kinds: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
        for &i in &idx {
            for r in &results[i] {
                if let Some(k) = &r.issue {
                    *kinds.entry(k.as_str()).or_default() += 1;
                }
            }
        }
        for (k, n) in kinds {
            let _ = writeln!(out, "- invalid layouts: {n} with {k} (first fault per job)");
        }
        let _ = writeln!(out);
    }
    out
}
