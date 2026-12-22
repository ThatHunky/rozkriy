#![allow(dead_code)]

pub mod oracle;

use cut_engine::*;
use serde_json::Value;

/// mm (as the site takes them) to 0.1 mm.
pub fn mm(v: f64) -> Len {
    (v * 10.0).round() as Len
}

pub fn material(id: &str, kerf: Len) -> Material {
    Material {
        id: id.into(),
        kerf,
        has_grain: true,
    }
}

pub fn sheet(id: &str, mat: &str, w: Len, h: Len, quantity: Quantity, trim: Len) -> StockRow {
    StockRow {
        id: id.into(),
        material: mat.into(),
        width: w,
        height: h,
        quantity,
        trim: Trim::uniform(trim),
        priority: 0,
        origin: Origin::Sheet,
    }
}

pub fn part(id: &str, mat: &str, w: Len, h: Len, qty: u32, rotation: Rotation) -> Part {
    Part {
        id: id.into(),
        material: mat.into(),
        width: w,
        height: h,
        quantity: qty,
        rotation,
        edges: Edges::default(),
        label: String::new(),
    }
}

/// One site-suite case.
pub struct SiteCase {
    pub name: String,
    pub job: Job,
    pub site: Value,
}

/// A site input (`{sheet: {width, height, trim}, kerf, parts: [...]}`, mm) as a job: one material,
/// one unlimited sheet row, uniform trim, the site's trim reading, no minimum strip.
pub fn site_job(input: &Value, effort: Effort) -> Job {
    let n = |v: &Value| v.as_f64().unwrap_or(0.0);
    let sheet_v = &input["sheet"];
    let kerf = mm(n(&input["kerf"]));
    let parts = input["parts"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|p| {
                    let w = if p["width"].is_null() {
                        &p["w"]
                    } else {
                        &p["width"]
                    };
                    let h = if p["height"].is_null() {
                        &p["h"]
                    } else {
                        &p["height"]
                    };
                    let rotation = if p["grain"] == "any" {
                        Rotation::Free
                    } else {
                        Rotation::Locked
                    };
                    part(
                        p["id"].as_str().unwrap(),
                        "m",
                        mm(n(w)),
                        mm(n(h)),
                        n(&p["qty"]) as u32,
                        rotation,
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    Job {
        materials: vec![material("m", kerf)],
        stock: vec![sheet(
            "s",
            "m",
            mm(n(&sheet_v["width"])),
            mm(n(&sheet_v["height"])),
            Quantity::Unlimited,
            mm(n(&sheet_v["trim"])),
        )],
        parts,
        options: Options {
            effort,
            ..Options::default()
        },
    }
}

pub fn site_cases(effort: Effort) -> Vec<SiteCase> {
    let text = include_str!("../fixtures/site-cases.json");
    let all: Value = serde_json::from_str(text).unwrap();
    all.as_array()
        .unwrap()
        .iter()
        .map(|c| SiteCase {
            name: c["name"].as_str().unwrap().to_string(),
            job: site_job(&c["input"], effort),
            site: c["site"].clone(),
        })
        .collect()
}

pub fn site_case(name: &str, effort: Effort) -> Job {
    site_cases(effort)
        .into_iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no case {name}"))
        .job
}

/// Solves and checks with the validator (which `solve` also runs in debug builds).
pub fn solve_checked(job: &Job) -> Solution {
    let sol = solve(job).expect("job ids are unique");
    let v = validate(job, &sol);
    assert!(v.is_empty(), "validator: {v:#?}");
    sol
}

pub fn unplaced_of(sol: &Solution, part: &str) -> u64 {
    sol.unplaced
        .iter()
        .filter(|u| u.part == part)
        .map(|u| u.quantity)
        .sum()
}

pub fn placements(sol: &Solution) -> Vec<(Placement, u32)> {
    sol.patterns
        .iter()
        .flat_map(|p| p.placements.iter().map(move |x| (x.clone(), p.copies)))
        .collect()
}
