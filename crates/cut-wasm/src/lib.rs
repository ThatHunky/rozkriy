//! `cut-wasm`: the engine for the desktop app and for any web page, compiled to WebAssembly.
//!
//! Every function takes one JSON string and returns one JSON string: `{"ok": …}` on success,
//! `{"error": …}` otherwise. Strings sidestep how 64-bit integers cross into JavaScript (all
//! lengths are `i64` in 0.1 mm, far below 2^53). The shapes are the engine's own serde shapes
//! (`cut_engine::model`), so the TypeScript types mirror them one to one.
//!
//! The plain Rust functions (`*_json`) carry the logic and are tested natively; the
//! `#[wasm_bindgen]` wrappers only forward to them.
//!
//! Errors every function may return besides its own: `{"BadRequest": text}` (unreadable JSON),
//! `{"Input": InputError}` (the job's ids or lengths, [`cut_engine::check_job`]) and, from `solve`
//! and `summarize`, `{"Invalid": [Violation]}`: the independent validator found the solution
//! breaking a rule, so it is not handed out. The validator runs in every build, release included
//! (about 30 ms on 20 000 parts): it is what stands between an engine bug and a sheet cut wrong.

use cut_engine::{CutTree, Job, Len, Pattern, Placement, Solution, Unplaced};
use serde::Deserialize;
use serde_json::json;
use wasm_bindgen::prelude::*;

/// The engine's version, for the about box and for project files.
#[wasm_bindgen]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// `{"job": Job}` → `{"ok": Solution}`.
#[wasm_bindgen]
pub fn solve(request: &str) -> String {
    solve_json(request)
}

/// `{"job": Job, "stock": id, "placements": [Placement], "tree"?: CutTree}` → `{"ok": Layout}` or
/// `{"error": LayoutError}`. `tree`, optional, is the sheet's tree before the edit (see
/// [`cut_engine::rebuild_layout_from`]).
#[wasm_bindgen]
pub fn rebuild_layout(request: &str) -> String {
    rebuild_layout_json(request)
}

/// `{"job", "stock", "placements", "part", "rotated": bool|null, "drop": [x, y], "tree"?}` →
/// `{"ok": Dropped}` or `{"error": PlaceError}`; `tree` as for `rebuild_layout`.
#[wasm_bindgen]
pub fn place_near(request: &str) -> String {
    place_near_json(request)
}

/// `{"job": Job, "solution": Solution}` → `{"ok": [Violation]}` (empty when valid).
#[wasm_bindgen]
pub fn validate(request: &str) -> String {
    validate_json(request)
}

/// `{"job": Job, "patterns": [Pattern], "unplaced": [Unplaced]}` → `{"ok": Solution}` with the
/// pattern figures, stock use and totals recomputed: what the editor calls after a manual move.
/// The result is validated as a whole (each sheet's cuts, group orientation, quantities, stock
/// counts, totals) and refused with `{"Invalid": …}` when it breaks a rule.
#[wasm_bindgen]
pub fn summarize(request: &str) -> String {
    summarize_json(request)
}

fn ok(v: impl serde::Serialize) -> String {
    json!({ "ok": v }).to_string()
}

fn err(v: impl serde::Serialize) -> String {
    json!({ "error": v }).to_string()
}

fn bad_request(e: serde_json::Error) -> String {
    err(json!({ "BadRequest": e.to_string() }))
}

fn input_error(e: cut_engine::InputError) -> String {
    err(json!({ "Input": e }))
}

/// The solution, or `{"Invalid": …}` when the independent validator finds a broken rule.
fn checked(job: &Job, sol: Solution) -> String {
    let violations = cut_engine::validate(job, &sol);
    if violations.is_empty() {
        ok(sol)
    } else {
        err(json!({ "Invalid": violations }))
    }
}

#[derive(Deserialize)]
struct SolveReq {
    job: Job,
}

pub fn solve_json(request: &str) -> String {
    let req: SolveReq = match serde_json::from_str(request) {
        Ok(r) => r,
        Err(e) => return bad_request(e),
    };
    #[cfg(target_arch = "wasm32")]
    let result = cut_engine::solve_with_clock(&req.job, Some(&JsClock));
    #[cfg(not(target_arch = "wasm32"))]
    let result = cut_engine::solve(&req.job);
    match result {
        Ok(sol) => checked(&req.job, sol),
        Err(e) => input_error(e),
    }
}

#[derive(Deserialize)]
struct RebuildReq {
    job: Job,
    stock: String,
    placements: Vec<Placement>,
    #[serde(default)]
    tree: Option<CutTree>,
}

pub fn rebuild_layout_json(request: &str) -> String {
    let req: RebuildReq = match serde_json::from_str(request) {
        Ok(r) => r,
        Err(e) => return bad_request(e),
    };
    if let Err(e) = cut_engine::check_job(&req.job) {
        return input_error(e);
    }
    match cut_engine::rebuild_layout_from(&req.job, &req.stock, &req.placements, req.tree.as_ref())
    {
        Ok(l) => ok(l),
        Err(e) => err(e),
    }
}

#[derive(Deserialize)]
struct PlaceReq {
    job: Job,
    stock: String,
    placements: Vec<Placement>,
    part: String,
    rotated: Option<bool>,
    drop: (Len, Len),
    #[serde(default)]
    tree: Option<CutTree>,
}

pub fn place_near_json(request: &str) -> String {
    let req: PlaceReq = match serde_json::from_str(request) {
        Ok(r) => r,
        Err(e) => return bad_request(e),
    };
    if let Err(e) = cut_engine::check_job(&req.job) {
        return input_error(e);
    }
    match cut_engine::place_near_from(
        &req.job,
        &req.stock,
        &req.placements,
        &req.part,
        req.rotated,
        req.drop,
        req.tree.as_ref(),
    ) {
        Ok(d) => ok(d),
        Err(e) => err(e),
    }
}

#[derive(Deserialize)]
struct ValidateReq {
    job: Job,
    solution: Solution,
}

pub fn validate_json(request: &str) -> String {
    let req: ValidateReq = match serde_json::from_str(request) {
        Ok(r) => r,
        Err(e) => return bad_request(e),
    };
    ok(cut_engine::validate(&req.job, &req.solution))
}

#[derive(Deserialize)]
struct SummarizeReq {
    job: Job,
    patterns: Vec<Pattern>,
    unplaced: Vec<Unplaced>,
}

pub fn summarize_json(request: &str) -> String {
    let req: SummarizeReq = match serde_json::from_str(request) {
        Ok(r) => r,
        Err(e) => return bad_request(e),
    };
    if let Err(e) = cut_engine::check_job(&req.job) {
        return input_error(e);
    }
    let sol = summarize_solution(&req.job, req.patterns, req.unplaced);
    checked(&req.job, sol)
}

/// [`cut_engine::summarize`], kept under this name for the callers that use it.
pub fn summarize_solution(job: &Job, patterns: Vec<Pattern>, unplaced: Vec<Unplaced>) -> Solution {
    cut_engine::summarize(job, patterns, unplaced)
}

/// The page's clock, for the Thorough level's safety stop.
#[cfg(target_arch = "wasm32")]
struct JsClock;

#[cfg(target_arch = "wasm32")]
impl cut_engine::Clock for JsClock {
    fn now_ms(&self) -> u64 {
        js_sys::Date::now() as u64
    }
}
