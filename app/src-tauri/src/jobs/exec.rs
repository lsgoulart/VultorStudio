//! Executores da fila. Cada um lê a entrada do banco, trabalha em pasta privada com cópias
//! conferidas por hash, roda o processo externo sem segurar o banco e grava o resultado numa transação.

use super::{FailKind, JobFail, JobRow};
use crate::blender::{self, Cancel, RunSpec, WorkerError};
use crate::commands::dto::RouteRef;
use crate::core::Core;
use crate::domain::rules::{self, Verdict};
use crate::domain::{AnchorRef, CodeMessage, labels};
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::providers::comfy::{self, Comfy, GenParams, Poll, SubmitError};
use crate::storage::{append_event, blobs};
use crate::store;
use crate::util;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

const T_INSPECT: u64 = 300;
const T_SCALE: u64 = 240;
const T_RENDER: u64 = 600;
const T_QA: u64 = 420;
const T_BUILD: u64 = 600;
pub const DELIVERY_OBJECT: &str = "VS_Sling_LOD0";
const BG_STAGE: &str = "#2A2C34";
const BG_LIGHT: &str = "#E6E7EC";

pub fn execute(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    match job.kind.as_str() {
        "inspect" => inspect(core, job, cancel, started),
        "scale" => scale(core, job, cancel, started),
        "build" => build(core, job, cancel, started),
        "render" => render(core, job, cancel, started),
        "qa_scale" | "qa_create" => qa(core, job, cancel, started),
        "concept" => concept(core, job, cancel, started),
        other => Err(JobFail::technical(AppError::internal("fila", format!("tipo de job desconhecido: {other}")))),
    }
}

// ───────────────────────── Auxiliares ─────────────────────────

fn fresh_dir(core: &Core, job: &JobRow) -> Result<PathBuf, JobFail> {
    let dir = core.paths.job_dir(&job.project_id, &job.id, job.attempt);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(AppError::from)?;
    }
    std::fs::create_dir_all(&dir).map_err(AppError::from)?;
    Ok(dir)
}

fn what(job: &JobRow) -> &'static str {
    labels::job_kind(&job.kind)
}

#[cfg(any(test, feature = "fault-injection"))]
fn apply_report_fault(fault: &super::Fault, out_dir: &Path) {
    use super::Fault;
    let path = out_dir.join("report.json");
    match fault {
        Fault::DropReport { .. } => {
            let _ = std::fs::remove_file(&path);
        }
        Fault::ReplaceReport { report, .. } => {
            let _ = std::fs::write(&path, report.to_string());
        }
        Fault::TamperChecks { how, .. } => {
            if let Ok(bytes) = std::fs::read(&path)
                && let Ok(mut report) = serde_json::from_slice::<Value>(&bytes)
                && let Some(checks) = report.get_mut("checks").and_then(Value::as_array_mut)
            {
                match how.as_str() {
                    "duplicate_rule" => {
                        if let Some(first) = checks.first().cloned() {
                            checks.push(first);
                        }
                    }
                    "omit_rule" => {
                        checks.pop();
                    }
                    _ => {}
                }
                let _ = std::fs::write(&path, report.to_string());
            }
        }
        _ => {}
    }
}

/// Roda um worker embarcado com manifesto selado pelo Rust.
#[allow(clippy::too_many_arguments)]
fn run_script(core: &Core, job: &JobRow, cancel: &Cancel, script: &str, op: &str, mut manifest: Value, out_dir: &Path, timeout_s: u64) -> Result<Value, JobFail> {
    let exe = core.blender_exe().map_err(|e| JobFail::worker(&e, what(job)))?;
    manifest["schemaVersion"] = json!(1);
    manifest["op"] = json!(op);
    manifest["outDir"] = json!(out_dir.to_string_lossy());
    let script_path = core.paths.blender_script(script);
    let tick = || core.heartbeat(&job.id);
    #[allow(unused_mut)]
    let mut timeout = Duration::from_secs(timeout_s);
    #[cfg(any(test, feature = "fault-injection"))]
    let report_fault = {
        use super::Fault;
        if core.take_fault(|f| matches!(f, Fault::Panic { kind } if kind == &job.kind)).is_some() {
            panic!("estímulo de teste: pânico no executor");
        }
        if core.take_fault(|f| matches!(f, Fault::KillWorker { kind } if kind == &job.kind)).is_some() {
            timeout = Duration::from_millis(150);
        }
        core.take_fault(|f| match f {
            Fault::DropReport { kind } | Fault::ReplaceReport { kind, .. } | Fault::TamperChecks { kind, .. } => kind == &job.kind,
            _ => false,
        })
    };
    #[cfg(any(test, feature = "fault-injection"))]
    let hook = |dir: &Path| {
        if let Some(fault) = &report_fault {
            apply_report_fault(fault, dir);
        }
    };
    #[cfg(any(test, feature = "fault-injection"))]
    let after_exit: Option<&dyn Fn(&Path)> = Some(&hook);
    #[cfg(not(any(test, feature = "fault-injection")))]
    let after_exit: Option<&dyn Fn(&Path)> = None;
    let spec = RunSpec { exe: &exe, script: &script_path, manifest: &manifest, out_dir, timeout, threads: core.threads(), cancel: Some(cancel), tick: Some(&tick), after_exit };
    blender::run_worker(&spec).map_err(|e| JobFail::worker(&e, what(job)))
}

/// O worker nunca pode alterar a cópia de entrada. Se alterou, a tentativa é descartada.
fn ensure_unchanged(path: &Path, digest: &str) -> Result<(), JobFail> {
    let (actual, _) = util::sha256_file(path).map_err(AppError::from)?;
    if actual != digest {
        return Err(JobFail::technical(AppError::new("input_modified", "O processo externo alterou um arquivo de entrada. A tentativa foi descartada.").with_action("Tente de novo. A base guardada continua intacta.").retry()));
    }
    Ok(())
}

fn output(report: &Value, dir: &Path, keys: &[&str], fallback: &str) -> Result<PathBuf, JobFail> {
    for key in keys {
        if report.pointer(&format!("/files/{key}")).is_some() {
            return blender::report_file(report, dir, key).map_err(|e| JobFail::worker(&e, "A etapa"));
        }
    }
    let path = dir.join(fallback);
    if path.is_file() { Ok(path) } else { Err(JobFail::worker(&WorkerError::BadReport(format!("saída {fallback} ausente")), "A etapa")) }
}

fn copy_in(core: &Core, project_id: &str, digest: &str, dest: &Path) -> Result<(), JobFail> {
    blobs::copy_out(&core.paths, &core.db, project_id, digest, dest).map_err(|e| match e.code.as_str() {
        "integrity_mismatch" | "file_missing" => JobFail::refused(e),
        _ => JobFail::technical(e),
    })
}

fn required<'a>(value: &'a Option<String>, what: &str) -> Result<&'a str, JobFail> {
    value.as_deref().ok_or_else(|| JobFail::technical(AppError::internal("fila", format!("{what} ausente"))))
}

fn asset_name(c: &Connection, project_id: &str, asset_id: &str) -> String {
    c.query_row("SELECT name FROM assets WHERE project_id = ?1 AND id = ?2", [project_id, asset_id], |r| r.get(0)).unwrap_or_else(|_| "peça".to_string())
}

fn set_work_state(c: &Connection, project_id: &str, work_id: &str, state: &str, reason: Option<&str>, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    let changed =
        c.execute("UPDATE works SET state = ?1, block_reason = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5 AND state NOT IN ('approved', 'stale', 'cancelled')", rusqlite::params![state, reason, util::now(), project_id, work_id])?;
    if changed > 0 {
        events.push(append_event(c, project_id, "work", work_id, 0, state, "")?);
    }
    Ok(())
}

fn set_revision_state(c: &Connection, project_id: &str, revision_id: &str, from: &[&str], to: &str, events: &mut Vec<ChangeEvent>) -> AppResult<bool> {
    let list = from.iter().map(|s| format!("'{s}'")).collect::<Vec<_>>().join(",");
    let changed = c.execute(&format!("UPDATE revisions SET state = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND state IN ({list})"), rusqlite::params![to, util::now(), project_id, revision_id])?;
    if changed > 0 {
        events.push(append_event(c, project_id, "revision", revision_id, 0, to, "")?);
    }
    Ok(changed > 0)
}

fn finish(core: &Core, f: impl FnOnce(&rusqlite::Transaction<'_>) -> AppResult<Vec<ChangeEvent>>) -> Result<(), JobFail> {
    let events = core.db.tx(f)?;
    core.emit(events);
    Ok(())
}

// ───────────────────────── Inspeção ─────────────────────────

const BLOCKING_IMPEDIMENTS: [&str; 5] = ["external_library", "missing_image", "python_driver", "registered_script", "unit_undeclared"];

fn inspect(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let asset_id = required(&job.asset_id, "peça")?.to_string();
    let digest = job.input.get("digest").and_then(Value::as_str).ok_or_else(|| JobFail::technical(AppError::internal("fila", "digest ausente")))?.to_string();
    let dir = fresh_dir(core, job)?;
    let scene = dir.join("scene.blend");
    copy_in(core, &job.project_id, &digest, &scene)?;
    let report = run_script(core, job, cancel, "inspect.py", "inspect", json!({"scene": scene.to_string_lossy(), "thumbnails": true, "thumbSize": 256, "samples": 8}), &dir.join("out"), T_INSPECT)?;
    ensure_unchanged(&scene, &digest)?;
    let out_dir = dir.join("out");

    let anchors: Vec<Value> = report
        .get("anchors")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|a| {
                    let name = a.get("name")?.as_str()?;
                    let world = store::vec3(a.get("worldMm"))?;
                    Some(json!({
                        "name": name,
                        "worldMm": world,
                        "nearestMesh": a.get("nearestMesh").and_then(Value::as_str),
                        "distanceMm": a.get("distanceMm").and_then(Value::as_f64).filter(|v| v.is_finite()).unwrap_or(0.0),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let mm_per_unit = report.pointer("/unit/mmPerUnit").and_then(Value::as_f64).filter(|v| v.is_finite() && *v > 0.0).unwrap_or(1000.0);
    let mut objects = Vec::new();
    for o in report.get("objects").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = o.get("name").and_then(Value::as_str) else { continue };
        let editable = o.get("editable").and_then(Value::as_bool).unwrap_or(false);
        let reasons: Vec<Value> = o.get("reasons").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(|code| json!({"code": code, "message": labels::reason(code)})).collect()).unwrap_or_default();
        let thumb_key = format!("thumb:{name}");
        let thumb_digest = match blender::report_file(&report, &out_dir, &thumb_key) {
            Ok(path) => {
                let bytes = std::fs::read(&path).map_err(AppError::from)?;
                comfy::validate_image(&bytes).ok().and_then(|_| blobs::put_bytes(&core.paths, &core.db, &job.project_id, "thumb", &bytes).ok()).map(|b| b.digest)
            }
            Err(_) => None,
        };
        objects.push(json!({
            "name": name,
            "type": o.get("type").and_then(Value::as_str).unwrap_or(""),
            "parent": o.get("parent").and_then(Value::as_str),
            "editable": editable,
            "reasons": reasons,
            "materials": o.get("materials").cloned().unwrap_or_else(|| json!([])),
            "triangles": o.get("triangles").and_then(Value::as_i64).unwrap_or(0),
            "vertices": o.get("vertices").and_then(Value::as_i64).unwrap_or(0),
            "dimensionsMm": store::vec3(o.get("dimensionsMm")).unwrap_or([0.0; 3]),
            "bboxMm": o.get("bboxMm").cloned().unwrap_or(Value::Null),
            // `matrixWorld` vem por linhas, em unidades da cena: a translação está nos índices 3, 7 e 11.
            "originMm": o.get("matrixWorld").and_then(Value::as_array).filter(|m| m.len() == 16).and_then(|m| Some([m[3].as_f64()? * mm_per_unit, m[7].as_f64()? * mm_per_unit, m[11].as_f64()? * mm_per_unit])),
            "thumbDigest": thumb_digest,
            "role": if editable { "candidate" } else { "protected" },
        }));
    }
    let impediments: Vec<Value> =
        report.get("impediments").and_then(Value::as_array).map(|list| list.iter().filter_map(|i| i.get("code").and_then(Value::as_str)).map(|code| json!({"code": code, "message": labels::impediment(code)})).collect()).unwrap_or_default();
    let blocked = impediments.iter().any(|i| BLOCKING_IMPEDIMENTS.contains(&i["code"].as_str().unwrap_or("")));
    let inspection = json!({
        "blender": report.get("blender").and_then(Value::as_str).unwrap_or(""),
        "unit": report.get("unit").cloned().unwrap_or(Value::Null),
        "frame": report.get("frame").and_then(Value::as_i64).unwrap_or(0),
        "camera": report.get("camera").and_then(Value::as_str),
        "objects": objects,
        "anchors": anchors,
        "impediments": impediments,
        "digest": digest,
    });
    let state = if blocked { "blocked" } else { "ready" };
    finish(core, |tx| {
        let mut events = Vec::new();
        // Só grava se a cena inspecionada ainda é a versão atual da peça.
        let head = store::head(tx, &job.project_id, &asset_id)?;
        let current = match &head.approved_revision_id {
            Some(rev) => store::revision(tx, &job.project_id, rev)?.blend_digest,
            None => store::asset(tx, &job.project_id, &asset_id)?.source_digest,
        };
        if current.as_deref() == Some(digest.as_str()) {
            tx.execute("UPDATE assets SET inspection = ?1, inspection_state = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5", rusqlite::params![inspection.to_string(), state, util::now(), job.project_id, asset_id])?;
            events.push(append_event(tx, &job.project_id, "asset", &asset_id, 0, state, "inspeção")?);
        }
        events.push(Core::succeed_job(tx, job, &json!({"state": state}), started)?);
        Ok(events)
    })
}

// ───────────────────────── Escala e construção ─────────────────────────

fn scale(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let revision_id = job.input.get("revisionId").and_then(Value::as_str).unwrap_or("").to_string();
    let (rev, brief, base_digest) = core.db.with(|c| {
        let rev = store::revision(c, &job.project_id, &revision_id)?;
        let brief = store::brief(c, &job.project_id, rev.brief_id.as_deref().unwrap_or(""))?;
        let base = store::revision(c, &job.project_id, rev.parent_revision_id.as_deref().unwrap_or(""))?;
        Ok((rev, brief, base.blend_digest))
    })?;
    if rev.state != "building" {
        return Err(JobFail::cancelled());
    }
    let base_digest = required(&base_digest, "base")?.to_string();
    let target = brief.payload.get("target").and_then(Value::as_str).unwrap_or("").to_string();
    let anchor: AnchorRef = serde_json::from_value(brief.payload.get("anchor").cloned().unwrap_or(Value::Null)).map_err(|e| AppError::internal("briefing", e))?;
    let factor = brief.payload.get("factor").and_then(Value::as_f64).unwrap_or(1.0);

    let dir = fresh_dir(core, job)?;
    let base = dir.join("base.blend");
    copy_in(core, &job.project_id, &base_digest, &base)?;
    core.set_progress(job, 0.2, "Blender aplicando a escala em uma cópia");
    let out_dir = dir.join("out");
    let report = run_script(core, job, cancel, "scale.py", "scale_about_anchor", json!({"scene": base.to_string_lossy(), "target": target, "anchor": anchor.to_worker(), "factor": factor}), &out_dir, T_SCALE)?;
    ensure_unchanged(&base, &base_digest)?;
    blobs::verify(&core.paths, &core.db, &job.project_id, &base_digest).map_err(JobFail::refused)?;
    #[allow(unused_mut)]
    let mut candidate = output(&report, &out_dir, &["candidate", "blend"], "candidate.blend")?;
    #[allow(unused_mut)]
    let mut glb = output(&report, &out_dir, &["glb"], "candidate.glb")?;

    #[cfg(any(test, feature = "fault-injection"))]
    {
        use super::Fault;
        if let Some(Fault::MutateCandidate { script, mutation, args }) = core.take_fault(|f| matches!(f, Fault::MutateCandidate { .. })) {
            let exe = core.blender_exe().map_err(|e| JobFail::worker(&e, what(job)))?;
            let mutate_dir = dir.join("mutate");
            let mut manifest = json!({"schemaVersion": 1, "op": "mutate", "outDir": mutate_dir.to_string_lossy(), "scene": candidate.to_string_lossy(), "target": target, "mutation": mutation});
            if let Some(map) = args.as_object() {
                for (k, v) in map {
                    manifest[k] = v.clone();
                }
            }
            let spec = RunSpec { exe: &exe, script: &script, manifest: &manifest, out_dir: &mutate_dir, timeout: Duration::from_secs(T_SCALE), threads: core.threads(), cancel: Some(cancel), tick: None, after_exit: None };
            let mutated = blender::run_worker(&spec).map_err(|e| JobFail::worker(&e, "Estímulo de teste"))?;
            candidate = output(&mutated, &mutate_dir, &["scene", "candidate", "blend"], "mutated.blend")?;
            if let Ok(new_glb) = output(&mutated, &mutate_dir, &["glb"], "mutated.glb") {
                glb = new_glb;
            }
        }
        if core.take_fault(|f| matches!(f, Fault::CorruptGlb)).is_some() {
            let bytes = std::fs::read(&glb).map_err(AppError::from)?;
            std::fs::write(&glb, &bytes[..bytes.len() / 3]).map_err(AppError::from)?;
        }
    }

    let blend_blob = blobs::put_file(&core.paths, &core.db, &job.project_id, "candidate_blend", &candidate, 1 << 30)?;
    let glb_blob = blobs::put_file(&core.paths, &core.db, &job.project_id, "candidate_glb", &glb, 1 << 30)?;
    let measurements = json!({
        "factor": factor,
        "beforeHeightMm": report.pointer("/before/dimensionsMm/2").and_then(Value::as_f64),
        "afterHeightMm": report.pointer("/after/dimensionsMm/2").and_then(Value::as_f64),
    });
    finish(core, |tx| {
        let mut events = Vec::new();
        tx.execute(
            "UPDATE revisions SET blend_digest = ?1, glb_digest = ?2, build_report = ?3, measurements = ?4, updated_at = ?5 WHERE project_id = ?6 AND id = ?7",
            rusqlite::params![blend_blob.digest, glb_blob.digest, report.to_string(), measurements.to_string(), util::now(), job.project_id, revision_id],
        )?;
        set_revision_state(tx, &job.project_id, &revision_id, &["building"], "candidate", &mut events)?;
        events.push(Core::succeed_job(tx, job, &json!({"blend": blend_blob.digest, "glb": glb_blob.digest}), started)?);
        Ok(events)
    })
}

fn build(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let revision_id = job.input.get("revisionId").and_then(Value::as_str).unwrap_or("").to_string();
    let (rev, sheet, head) = core.db.with(|c| {
        let rev = store::revision(c, &job.project_id, &revision_id)?;
        let sheet = store::sheet(c, &job.project_id, rev.sheet_id.as_deref().unwrap_or(""))?;
        let head = store::head(c, &job.project_id, &rev.asset_id)?;
        Ok((rev, sheet, head))
    })?;
    if rev.state != "building" {
        return Err(JobFail::cancelled());
    }
    // Leitura em Modelagem: a aprovação, o hash do registro e o hash dos bytes da imagem precisam conferir.
    crate::commands::art::verify_approved_sheet(core, &job.project_id, &sheet, &head).map_err(JobFail::refused)?;

    let dir = fresh_dir(core, job)?;
    let out_dir = dir.join("out");
    core.set_progress(job, 0.2, "Blender construindo o estilingue a partir da ficha");
    let report = run_script(core, job, cancel, "build_slingshot.py", "build_slingshot", json!({"brief": sheet.payload.to_brief()}), &out_dir, T_BUILD)?;
    let source = output(&report, &out_dir, &["source", "blend"], "source.blend")?;
    #[allow(unused_mut)]
    let mut glb = output(&report, &out_dir, &["glb", "prop"], "prop.glb")?;
    #[cfg(any(test, feature = "fault-injection"))]
    {
        if core.take_fault(|f| matches!(f, super::Fault::CorruptGlb)).is_some() {
            let bytes = std::fs::read(&glb).map_err(AppError::from)?;
            let broken = dir.join("broken.glb");
            std::fs::write(&broken, &bytes[..bytes.len() / 3]).map_err(AppError::from)?;
            glb = broken;
        }
    }
    let blend_blob = blobs::put_file(&core.paths, &core.db, &job.project_id, "source_blend", &source, 1 << 30)?;
    let glb_blob = blobs::put_file(&core.paths, &core.db, &job.project_id, "delivery_glb", &glb, 1 << 30)?;
    let measurements = report.get("measured").cloned().unwrap_or_else(|| json!({}));
    finish(core, |tx| {
        let mut events = Vec::new();
        tx.execute(
            "UPDATE revisions SET blend_digest = ?1, glb_digest = ?2, build_report = ?3, measurements = ?4, updated_at = ?5 WHERE project_id = ?6 AND id = ?7",
            rusqlite::params![blend_blob.digest, glb_blob.digest, report.to_string(), measurements.to_string(), util::now(), job.project_id, revision_id],
        )?;
        set_revision_state(tx, &job.project_id, &revision_id, &["building"], "candidate", &mut events)?;
        events.push(Core::succeed_job(tx, job, &json!({"blend": blend_blob.digest, "glb": glb_blob.digest}), started)?);
        Ok(events)
    })
}

// ───────────────────────── Render ─────────────────────────

#[allow(clippy::too_many_arguments)]
fn ortho(name: &str, center: [f64; 3], direction: [f64; 3], extent_mm: f64, style: &str, width: u32, height: u32, background: &str) -> Value {
    json!({
        "name": name, "kind": "ortho", "width": width, "height": height,
        "centerMm": center, "direction": direction, "up": [0, 0, 1],
        "orthoScaleMm": extent_mm, "distanceMm": extent_mm * 3.0 + 500.0,
        "style": style, "background": background, "viewTransform": "Standard",
    })
}

const DIR_FRONT: [f64; 3] = [0.0, -1.0, 0.0];
const DIR_SIDE: [f64; 3] = [1.0, 0.0, 0.0];
const DIR_THREE_QUARTER: [f64; 3] = [0.55, -0.72, 0.42];
const DIR_GAME: [f64; 3] = [0.577, -0.577, 0.577];

fn bbox_of(object: &Value) -> Option<([f64; 3], [f64; 3])> {
    Some((store::vec3(object.pointer("/bboxMm/min"))?, store::vec3(object.pointer("/bboxMm/max"))?))
}

/// Enquadramento comum para base e candidata: une a caixa original com a caixa escalada em torno do apoio.
fn pair_framing(inspection: &Value, target: &str, anchor: &AnchorRef, factor: f64) -> Option<([f64; 3], f64)> {
    let (min, max) = bbox_of(store::inspected_object(inspection, target)?)?;
    let a = match anchor {
        AnchorRef::World { point_mm, .. } => *point_mm,
        AnchorRef::Object { name } => {
            let from_anchor = inspection.get("anchors").and_then(Value::as_array).and_then(|list| list.iter().find(|x| x["name"].as_str() == Some(name))).and_then(|x| store::vec3(x.get("worldMm")));
            from_anchor.unwrap_or([(min[0] + max[0]) / 2.0, (min[1] + max[1]) / 2.0, (min[2] + max[2]) / 2.0])
        }
    };
    let mut lo = min;
    let mut hi = max;
    for i in 0..3 {
        let (p, q) = (a[i] + factor * (min[i] - a[i]), a[i] + factor * (max[i] - a[i]));
        lo[i] = lo[i].min(p.min(q));
        hi[i] = hi[i].max(p.max(q));
    }
    let center = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0];
    let extent = (hi[0] - lo[0]).max(hi[1] - lo[1]).max(hi[2] - lo[2]) * 1.25;
    (extent.is_finite() && extent > 0.0).then_some((center, extent))
}

fn scene_framing(inspection: &Value) -> Option<([f64; 3], f64)> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for object in inspection.get("objects")?.as_array()? {
        if object["editable"].as_bool() != Some(true) {
            continue;
        }
        if let Some((min, max)) = bbox_of(object) {
            for i in 0..3 {
                lo[i] = lo[i].min(min[i]);
                hi[i] = hi[i].max(max[i]);
            }
        }
    }
    let extent = (hi[0] - lo[0]).max(hi[1] - lo[1]).max(hi[2] - lo[2]) * 1.25;
    (extent.is_finite() && extent > 0.0).then_some(([(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0], extent))
}

fn render_once(core: &Core, job: &JobRow, cancel: &Cancel, scene: &Path, views: &[Value], samples: u32, out_dir: &Path) -> Result<BTreeMap<String, String>, JobFail> {
    let report = run_script(core, job, cancel, "render.py", "render_views", json!({"scene": scene.to_string_lossy(), "samples": samples, "views": views}), out_dir, T_RENDER)?;
    let mut out = BTreeMap::new();
    for view in views {
        let name = view["name"].as_str().unwrap_or("");
        let path = blender::report_file(&report, out_dir, &format!("view:{name}")).map_err(|e| JobFail::worker(&e, what(job)))?;
        let bytes = std::fs::read(&path).map_err(AppError::from)?;
        comfy::validate_image(&bytes).map_err(|_| JobFail::worker(&WorkerError::BadReport(format!("render {name} ilegível")), what(job)))?;
        let blob = blobs::put_bytes(&core.paths, &core.db, &job.project_id, "render", &bytes)?;
        out.insert(name.to_string(), blob.digest);
    }
    Ok(out)
}

fn render(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let revision_id = job.input.get("revisionId").and_then(Value::as_str).unwrap_or("").to_string();
    let mode = job.input.get("mode").and_then(Value::as_str).unwrap_or("pair").to_string();
    let (rev, asset, settings) = core.db.with(|c| {
        let rev = store::revision(c, &job.project_id, &revision_id)?;
        let asset = store::asset(c, &job.project_id, &rev.asset_id)?;
        Ok((rev, asset, Core::project_settings(c, &job.project_id)?))
    })?;
    let samples = settings.get("renderSamples").and_then(Value::as_u64).unwrap_or(24).clamp(4, 512) as u32;
    let size = settings.get("renderSize").and_then(Value::as_u64).unwrap_or(640).clamp(256, 2048) as u32;
    let dir = fresh_dir(core, job)?;
    let blend_digest = required(&rev.blend_digest, "candidata")?.to_string();
    let scene = dir.join("candidate.blend");
    copy_in(core, &job.project_id, &blend_digest, &scene)?;

    let (views, base_views) = match mode.as_str() {
        "create" => {
            let sheet = core.db.with(|c| store::sheet(c, &job.project_id, rev.sheet_id.as_deref().unwrap_or("")))?;
            let derived = sheet.payload.derive().ok_or_else(|| JobFail::technical(AppError::internal("render", "ficha sem medidas")))?;
            let frame = &sheet.payload.annotation_frame;
            let grip = sheet.payload.points.get("grip").copied().unwrap_or([0.5, 0.5]);
            let (w_mm, h_mm) = (frame.width as f64 * derived.mm_per_px, frame.height as f64 * derived.mm_per_px);
            // Quadro da imagem do conceito no plano Y=0, com a origem na empunhadura.
            let frame_center = [(0.5 - grip[0]) * w_mm, 0.0, (grip[1] - 0.5) * h_mm];
            let (fw, fh) = if frame.width >= frame.height {
                (size, ((size as f64) * frame.height as f64 / frame.width as f64).round().max(8.0) as u32)
            } else {
                (((size as f64) * frame.width as f64 / frame.height as f64).round().max(8.0) as u32, size)
            };
            let pm = &derived.points_mm;
            let body_center = [(pm["leftTip"][0] + pm["rightTip"][0]) / 2.0, 0.0, (pm["top"][1] + pm["bottom"][1]) / 2.0];
            let extent = (pm["top"][1] - pm["bottom"][1]).max(derived.span_mm) * 1.3;
            let list = vec![
                ortho("front", frame_center, DIR_FRONT, w_mm.max(h_mm), "material", fw, fh, BG_STAGE),
                ortho("side", body_center, DIR_SIDE, extent, "material", size, size, BG_STAGE),
                ortho("three_quarter", body_center, DIR_THREE_QUARTER, extent, "material", size, size, BG_STAGE),
                ortho("clay_front", frame_center, DIR_FRONT, w_mm.max(h_mm), "clay", fw, fh, BG_STAGE),
                ortho("clay_side", body_center, DIR_SIDE, extent, "clay", size, size, BG_STAGE),
                ortho("clay_three_quarter", body_center, DIR_THREE_QUARTER, extent, "clay", size, size, BG_STAGE),
                ortho("flat_front", frame_center, DIR_FRONT, w_mm.max(h_mm), "flat", fw, fh, BG_STAGE),
                ortho("silhouette", frame_center, DIR_FRONT, w_mm.max(h_mm), "silhouette", fw, fh, BG_LIGHT),
                ortho("game_iso", body_center, DIR_GAME, extent * 1.15, "material", 256, 256, BG_STAGE),
            ];
            core.set_progress(job, 0.3, "Blender renderizando as vistas do modelo");
            let views = render_once(core, job, cancel, &scene, &list, samples, &dir.join("out"))?;
            (views, BTreeMap::new())
        }
        "baseline" => {
            let inspection = asset.inspection.clone().unwrap_or(Value::Null);
            let (center, extent) = scene_framing(&inspection).ok_or_else(|| JobFail::technical(AppError::internal("render", "inspeção sem caixa")))?;
            let mut list = Vec::new();
            if inspection.get("camera").and_then(Value::as_str).is_some() {
                list.push(json!({"name": "camera", "kind": "scene_camera", "width": size, "height": size}));
            }
            list.push(ortho("front", center, DIR_FRONT, extent, "material", size, size, BG_STAGE));
            list.push(ortho("side", center, DIR_SIDE, extent, "material", size, size, BG_STAGE));
            list.push(ortho("three_quarter", center, DIR_THREE_QUARTER, extent, "material", size, size, BG_STAGE));
            core.set_progress(job, 0.3, "Blender renderizando a peça importada");
            let views = render_once(core, job, cancel, &scene, &list, samples, &dir.join("out"))?;
            (views, BTreeMap::new())
        }
        _ => {
            let brief = core.db.with(|c| store::brief(c, &job.project_id, rev.brief_id.as_deref().unwrap_or("")))?;
            let target = brief.payload.get("target").and_then(Value::as_str).unwrap_or("");
            let anchor: AnchorRef = serde_json::from_value(brief.payload.get("anchor").cloned().unwrap_or(Value::Null)).map_err(|e| AppError::internal("briefing", e))?;
            let factor = brief.payload.get("factor").and_then(Value::as_f64).unwrap_or(1.0);
            let inspection = brief.payload.get("inspection").cloned().or(asset.inspection.clone()).unwrap_or(Value::Null);
            let (center, extent) = pair_framing(&inspection, target, &anchor, factor).ok_or_else(|| JobFail::technical(AppError::internal("render", "inspeção sem caixa do alvo")))?;
            let mut list = Vec::new();
            if inspection.get("camera").and_then(Value::as_str).is_some() {
                list.push(json!({"name": "camera", "kind": "scene_camera", "width": size, "height": size}));
            }
            list.push(ortho("front", center, DIR_FRONT, extent, "material", size, size, BG_STAGE));
            list.push(ortho("side", center, DIR_SIDE, extent, "material", size, size, BG_STAGE));
            list.push(ortho("three_quarter", center, DIR_THREE_QUARTER, extent, "material", size, size, BG_STAGE));
            let base_digest = core.db.with(|c| Ok(store::revision(c, &job.project_id, rev.parent_revision_id.as_deref().unwrap_or(""))?.blend_digest))?;
            let base_digest = required(&base_digest, "base")?.to_string();
            let base_scene = dir.join("base.blend");
            copy_in(core, &job.project_id, &base_digest, &base_scene)?;
            core.set_progress(job, 0.2, "Blender renderizando a base com a mesma câmera");
            let base_views = render_once(core, job, cancel, &base_scene, &list, samples, &dir.join("base"))?;
            ensure_unchanged(&base_scene, &base_digest)?;
            core.set_progress(job, 0.6, "Blender renderizando a candidata com a mesma câmera");
            let views = render_once(core, job, cancel, &scene, &list, samples, &dir.join("candidate"))?;
            (views, base_views)
        }
    };
    ensure_unchanged(&scene, &blend_digest)?;
    finish(core, |tx| {
        let mut events = Vec::new();
        tx.execute(
            "UPDATE revisions SET views = ?1, base_views = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5",
            rusqlite::params![serde_json::to_string(&views)?, serde_json::to_string(&base_views)?, util::now(), job.project_id, revision_id],
        )?;
        events.push(append_event(tx, &job.project_id, "revision", &revision_id, 0, &rev.state, "vistas")?);
        events.push(Core::succeed_job(tx, job, &json!({"views": views.len()}), started)?);
        Ok(events)
    })
}

// ───────────────────────── QA independente ─────────────────────────

fn numeric_entries(value: &Value) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    if let Some(map) = value.as_object() {
        for (k, v) in map {
            if v.as_f64().map(f64::is_finite).unwrap_or(false) {
                out.insert(k.clone(), v.clone());
            }
        }
    }
    out
}

fn qa(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let revision_id = job.input.get("revisionId").and_then(Value::as_str).unwrap_or("").to_string();
    let (rev, brief) = core.db.with(|c| {
        let rev = store::revision(c, &job.project_id, &revision_id)?;
        let brief = store::brief(c, &job.project_id, rev.brief_id.as_deref().unwrap_or(""))?;
        Ok((rev, brief))
    })?;
    let blend_digest = required(&rev.blend_digest, "candidata")?.to_string();
    let glb_digest = required(&rev.glb_digest, "GLB")?.to_string();
    let dir = fresh_dir(core, job)?;
    let out_dir = dir.join("out");
    let candidate = dir.join("candidate.blend");
    let glb = dir.join("candidate.glb");
    copy_in(core, &job.project_id, &blend_digest, &candidate)?;
    copy_in(core, &job.project_id, &glb_digest, &glb)?;
    core.set_progress(job, 0.2, "Vega reabrindo os arquivos em outro processo");

    let scale_mode = job.kind == "qa_scale";
    let report = if scale_mode {
        let base_digest = core.db.with(|c| Ok(store::revision(c, &job.project_id, rev.parent_revision_id.as_deref().unwrap_or(""))?.blend_digest))?;
        let base_digest = required(&base_digest, "base")?.to_string();
        let base = dir.join("base.blend");
        copy_in(core, &job.project_id, &base_digest, &base)?;
        let anchor: AnchorRef = serde_json::from_value(brief.payload.get("anchor").cloned().unwrap_or(Value::Null)).map_err(|e| AppError::internal("briefing", e))?;
        let manifest = json!({
            "base": base.to_string_lossy(), "candidate": candidate.to_string_lossy(), "glb": glb.to_string_lossy(),
            "target": brief.payload.get("target"), "anchor": anchor.to_worker(), "factor": brief.payload.get("factor"),
            "limits": rules::scale_limits(),
        });
        let report = run_script(core, job, cancel, "qa_scale.py", "qa_scale", manifest, &out_dir, T_QA)?;
        ensure_unchanged(&base, &base_digest)?;
        report
    } else {
        let sheet = core.db.with(|c| store::sheet(c, &job.project_id, rev.sheet_id.as_deref().unwrap_or("")))?;
        let manifest = json!({
            "source": candidate.to_string_lossy(), "glb": glb.to_string_lossy(), "brief": sheet.payload.to_brief(),
            "deliveryObject": DELIVERY_OBJECT, "limits": rules::create_limits(),
        });
        run_script(core, job, cancel, "qa_create.py", "qa_create", manifest, &out_dir, T_QA)?
    };
    ensure_unchanged(&candidate, &blend_digest)?;
    ensure_unchanged(&glb, &glb_digest)?;

    // O Rust recalcula cada veredito. Laudo incompleto, duplicado ou incoerente é falha técnica.
    let results = rules::evaluate(&brief.rules, report.get("checks").unwrap_or(&Value::Null)).map_err(|e| JobFail::worker(&WorkerError::BadReport(e.to_string()), what(job)))?;
    let verdict = rules::overall(&results);
    let report_blob = blobs::put_bytes(&core.paths, &core.db, &job.project_id, "qa_report", report.to_string().as_bytes())?;
    let measurements = report.get("measurements").cloned().unwrap_or_else(|| json!({}));
    let notes: Vec<String> = report.get("notes").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(|s| crate::providers::sanitize(s, 300)).collect()).unwrap_or_default();
    let candidate_hash = util::hash_json(&json!({"blend": blend_digest, "glb": glb_digest}));
    let run_id = util::new_id();
    let ms = started.elapsed().as_millis() as i64;

    finish(core, |tx| {
        let mut events = Vec::new();
        // Enquanto o Blender media, a versão pode ter recebido uma decisão ou sido substituída por outra
        // tentativa. O laudo tardio não altera nenhuma das duas, nem o estado do trabalho.
        let now = store::revision(tx, &job.project_id, &revision_id)?;
        if !matches!(now.state.as_str(), "candidate" | "qa_failed" | "qa_error" | "in_review") || !crate::commands::modeling::is_current_attempt(tx, &job.project_id, &now)? {
            Core::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&job.id), &job.kind, job.attempt, "laudo descartado", Some(ms), "", &format!("a versão já estava em “{}”", labels::revision_state(&now.state)))?;
            events.push(Core::succeed_job(tx, job, &json!({"discarded": true, "revisionState": now.state}), started)?);
            return Ok(events);
        }
        tx.execute(
            "INSERT INTO qa_runs (project_id, id, revision_id, job_id, mode, candidate_hash, rules_hash, blender, verdict, report_digest, measurements, notes, duration_ms, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            rusqlite::params![
                job.project_id,
                run_id,
                revision_id,
                job.id,
                if scale_mode { "scale" } else { "create" },
                candidate_hash,
                brief.rules_hash,
                report.get("blender").and_then(Value::as_str),
                verdict.as_str(),
                report_blob.digest,
                measurements.to_string(),
                serde_json::to_string(&notes)?,
                ms,
                util::now()
            ],
        )?;
        for r in &results {
            tx.execute(
                "INSERT INTO qa_checks (project_id, run_id, rule_id, label, expected, measured, unit, limit_value, mandatory, verdict, evidence, action) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                rusqlite::params![job.project_id, run_id, r.rule_id, r.label, r.expected, r.measured, r.unit, r.limit, r.mandatory as i64, r.verdict.as_str(), r.evidence, r.action],
            )?;
        }
        // Medidas numéricas do QA entram na versão para o comparador.
        let mut merged = numeric_entries(&rev.measurements);
        merged.extend(numeric_entries(&measurements));
        let mut warnings: Vec<CodeMessage> = Vec::new();
        if scale_mode {
            warnings.push(CodeMessage::new("anchor_reference_only", "O apoio medido é um ponto de referência. Esta cena não tem malha de mão: o encaixe na mão do personagem não foi verificado."));
        } else {
            warnings.push(CodeMessage::new("back_estimated", "A ficha tem só a vista frontal. Verso, profundidade e espessuras foram estimados."));
            let origin: Option<String> = tx
                .query_row("SELECT c.origin FROM sheets s JOIN concepts c ON c.project_id = s.project_id AND c.id = s.concept_id WHERE s.project_id = ?1 AND s.id = ?2", rusqlite::params![job.project_id, rev.sheet_id], |r| r.get(0))
                .optional()?;
            if origin.as_deref() != Some("comfyui") {
                warnings.push(CodeMessage::new("concept_not_ai", "A referência desta peça é uma importação ou um esboço geométrico, não uma imagem gerada por IA."));
            }
        }
        tx.execute(
            "UPDATE revisions SET measurements = ?1, warnings = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5",
            rusqlite::params![Value::Object(merged).to_string(), serde_json::to_string(&warnings)?, util::now(), job.project_id, revision_id],
        )?;
        let passed = verdict == Verdict::Pass;
        let next = if passed { "in_review" } else { "qa_failed" };
        let moved = set_revision_state(tx, &job.project_id, &revision_id, &["candidate", "qa_failed", "qa_error", "in_review"], next, &mut events)?;
        if moved && let Some(work_id) = &rev.work_id {
            set_work_state(tx, &job.project_id, work_id, next, None, &mut events)?;
            let name = asset_name(tx, &job.project_id, &rev.asset_id);
            let (text, area) = if passed {
                (format!("Vega aprovou todas as verificações obrigatórias de “{name}” v{}. A decisão é sua: compare e aprove, rejeite ou peça ajuste.", rev.version), "comparador")
            } else {
                let failed: Vec<String> = results.iter().filter(|r| r.verdict != Verdict::Pass).map(|r| format!("{} ({})", r.label, labels::qa_verdict(r.verdict.as_str()).to_lowercase())).collect();
                (format!("Vega reprovou “{name}” v{}: {}. A aprovação está bloqueada. Veja o laudo antes de corrigir; a base não foi alterada.", rev.version, failed.join(", ")), "qualidade")
            };
            let route = RouteRef { area: area.into(), asset_id: Some(rev.asset_id.clone()), work_id: Some(work_id.clone()), revision_id: Some(revision_id.clone()) };
            let message = Core::manager_say(tx, &job.project_id, "status", &text, &json!({"route": route}), Some(work_id), Some(&rev.asset_id))?;
            events.push(append_event(tx, &job.project_id, "message", &message, 0, "created", "")?);
        }
        events.push(append_event(tx, &job.project_id, "qa", &run_id, 0, verdict.as_str(), "")?);
        events.push(Core::succeed_job(tx, job, &json!({"qaRunId": run_id, "verdict": verdict.as_str()}), started)?);
        Ok(events)
    })
}

// ───────────────────────── Imagem por ComfyUI ─────────────────────────

fn sleep_cancellable(cancel: &Cancel, total: Duration) -> bool {
    let end = Instant::now() + total;
    while Instant::now() < end {
        if cancel.load(Ordering::SeqCst) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    cancel.load(Ordering::SeqCst)
}

fn set_handle(core: &Core, job: &JobRow, handle: Option<&str>) -> AppResult<()> {
    core.db.with(|c| {
        c.execute("UPDATE jobs SET external_handle = ?1 WHERE id = ?2", rusqlite::params![handle, job.id])?;
        Ok(())
    })
}

fn concept(core: &Core, job: &JobRow, cancel: &Cancel, started: Instant) -> Result<(), JobFail> {
    let input = &job.input;
    let text = |key: &str| input.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let concept_id = text("conceptId");
    let asset_id = required(&job.asset_id, "peça")?.to_string();
    let base = text("base");
    let params = GenParams {
        checkpoint: text("checkpoint"),
        positive: text("positive"),
        negative: text("negative"),
        seed: text("seed").parse::<u64>().unwrap_or(0),
        width: input.get("width").and_then(Value::as_u64).unwrap_or(512) as u32,
        height: input.get("height").and_then(Value::as_u64).unwrap_or(512) as u32,
        steps: input.get("steps").and_then(Value::as_u64).unwrap_or(20) as u32,
        cfg: input.get("cfg").and_then(Value::as_f64).unwrap_or(7.0),
        sampler: text("sampler"),
        scheduler: text("scheduler"),
        prefix: text("prefix"),
    };
    let comfy = Comfy::new(&base)?;
    let template: Value = serde_json::from_slice(&std::fs::read(core.paths.art_workflow()).map_err(AppError::from)?).map_err(|e| AppError::internal("grafo de referência", e))?;
    let graph = comfy::build_graph(&template, &params)?;
    let graph_hash = util::hash_json(&graph);

    let uncertain = || JobFail {
        kind: FailKind::Interrupted,
        error: AppError::new("submit_uncertain", "Não foi possível confirmar se o ComfyUI recebeu este pedido. Nada foi reenviado.").with_action("Confira a fila do ComfyUI e use “Repetir” se o pedido não estiver lá."),
    };
    let handle = job.external_handle.clone().unwrap_or_default();
    let prompt_id = if let Some(id) = handle.strip_prefix("prompt:") {
        id.to_string()
    } else if handle.starts_with("pending:") {
        // O app caiu entre o envio e o registro do retorno: reconciliar, nunca reenviar.
        match comfy.find_by_prefix(&params.prefix) {
            Ok(Some(id)) => {
                set_handle(core, job, Some(&format!("prompt:{id}")))?;
                id
            }
            _ => return Err(uncertain()),
        }
    } else {
        let client_id = util::new_id();
        // Persistir antes do POST e gravar o prompt_id logo depois.
        core.db.tx(|tx| {
            tx.execute("UPDATE jobs SET external_handle = ?1 WHERE id = ?2", rusqlite::params![format!("pending:{client_id}"), job.id])?;
            tx.execute("UPDATE concepts SET state = 'generating', updated_at = ?1 WHERE project_id = ?2 AND id = ?3 AND state = 'queued'", rusqlite::params![util::now(), job.project_id, concept_id])?;
            Ok(())
        })?;
        core.set_progress(job, 0.05, "Enviando o pedido ao ComfyUI local");
        match comfy.submit(&graph, &client_id) {
            Ok(id) => {
                set_handle(core, job, Some(&format!("prompt:{id}")))?;
                id
            }
            Err(SubmitError::Rejected(error)) => {
                set_handle(core, job, None)?;
                return Err(if error.code == "comfy_unreachable" { JobFail::technical(error) } else { JobFail::refused(error) });
            }
            Err(SubmitError::Uncertain(why)) => {
                tracing::warn!(job = %job.id, why = %why, "envio incerto ao ComfyUI");
                let mut found = None;
                for _ in 0..3 {
                    if sleep_cancellable(cancel, Duration::from_millis(core.env.comfy_poll_ms.min(1000))) {
                        break;
                    }
                    if let Ok(Some(id)) = comfy.find_by_prefix(&params.prefix) {
                        found = Some(id);
                        break;
                    }
                }
                match found {
                    Some(id) => {
                        set_handle(core, job, Some(&format!("prompt:{id}")))?;
                        id
                    }
                    None => return Err(uncertain()),
                }
            }
        }
    };

    let deadline = Instant::now() + Duration::from_secs(core.env.comfy_timeout_s);
    let mut network_errors = 0;
    let mut last_progress = Instant::now();
    let images = loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(JobFail::cancelled());
        }
        match comfy.poll(&prompt_id) {
            Ok(Poll::Done(images)) => break images,
            Ok(Poll::Failed(why)) => {
                return Err(JobFail::technical(AppError::new("comfy_exec_error", format!("O ComfyUI falhou ao gerar esta imagem: {why}.")).with_action("Confira checkpoint e memória de vídeo. As outras imagens foram preservadas.").retry()));
            }
            Ok(Poll::Pending) => network_errors = 0,
            Err(error) => {
                network_errors += 1;
                if network_errors >= 5 {
                    return Err(JobFail::technical(error));
                }
            }
        }
        if Instant::now() >= deadline {
            return Err(JobFail::technical(
                AppError::new("comfy_timeout", format!("A imagem não ficou pronta em {} s. O pedido pode ainda terminar no servidor; o resultado tardio não será usado.", core.env.comfy_timeout_s))
                    .with_action("Use “Repetir” ou reduza as dimensões.")
                    .retry(),
            ));
        }
        if last_progress.elapsed() >= Duration::from_secs(2) {
            core.set_progress(job, 0.5, "Aguardando o ComfyUI gerar a imagem");
            last_progress = Instant::now();
        }
        if sleep_cancellable(cancel, Duration::from_millis(core.env.comfy_poll_ms.clamp(50, 5000))) {
            return Err(JobFail::cancelled());
        }
    };

    let image = images.into_iter().next().ok_or_else(|| JobFail::technical(AppError::new("image_unavailable", "O ComfyUI concluiu sem imagem.")))?;
    let bytes = comfy.collect(&image)?;
    let info = comfy::validate_image(&bytes)?;
    if info.mime != "image/png" || info.width != params.width || info.height != params.height {
        return Err(JobFail::technical(AppError::new("image_unexpected", "O ComfyUI devolveu uma imagem com formato ou dimensões diferentes do pedido.")));
    }
    let digest = util::sha256_hex(&bytes);
    let duplicate: bool = core.db.with(|c| {
        let found: Option<i64> = c
            .query_row(
                "SELECT 1 FROM concepts WHERE project_id = ?1 AND batch_id = (SELECT batch_id FROM concepts WHERE project_id = ?1 AND id = ?2) AND digest = ?3 AND id <> ?2",
                rusqlite::params![job.project_id, concept_id, digest],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    })?;
    if duplicate {
        return Err(JobFail::technical(AppError::new("duplicate_output", "O servidor devolveu a mesma imagem de outra variante deste lote. A variante íntegra foi preservada.").with_action("Use “Repetir” com outra semente.")));
    }
    let blob = blobs::put_bytes(&core.paths, &core.db, &job.project_id, "concept_image", &bytes)?;
    let ms = started.elapsed().as_millis() as i64;
    let provenance = json!({
        "provider": "ComfyUI local", "version": input.get("comfyVersion"), "checkpoint": params.checkpoint, "graphSha256": graph_hash,
        "seed": params.seed.to_string(), "width": params.width, "height": params.height, "steps": params.steps, "cfg": params.cfg,
        "sampler": params.sampler, "scheduler": params.scheduler, "promptId": prompt_id, "durationMs": ms, "cost": "desconhecido",
        "generatedAt": util::now(), "imageSha256": blob.digest, "origin": "texto para imagem",
    });
    finish(core, |tx| {
        let mut events = Vec::new();
        tx.execute(
            "UPDATE concepts SET state = 'ready', digest = ?1, width = ?2, height = ?3, provenance = ?4, duration_ms = ?5, error = NULL, updated_at = ?6 WHERE project_id = ?7 AND id = ?8",
            rusqlite::params![blob.digest, info.width, info.height, provenance.to_string(), ms, util::now(), job.project_id, concept_id],
        )?;
        events.push(append_event(tx, &job.project_id, "concept", &concept_id, 0, "ready", "")?);
        events.push(Core::succeed_job(tx, job, &json!({"digest": blob.digest}), started)?);
        crate::commands::art::refresh_concept_work(tx, &job.project_id, &asset_id, &mut events)?;
        crate::commands::art::announce_batch(tx, &job.project_id, &asset_id, &concept_id, &mut events)?;
        Ok(events)
    })
}

// ───────────────────────── Efeitos de falha ─────────────────────────

/// Efeitos de domínio de um job que não terminou. Roda na transação que registra a falha.
pub fn failure_effects(c: &Connection, job: &JobRow, fail: &JobFail, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    let project = job.project_id.as_str();
    let revision_id = job.input.get("revisionId").and_then(Value::as_str);
    let cancelled = fail.kind == FailKind::Cancelled;
    match job.kind.as_str() {
        "inspect" => {
            if let Some(asset_id) = &job.asset_id {
                let state = if fail.kind == FailKind::Refused { "blocked" } else { "failed" };
                c.execute("UPDATE assets SET inspection_state = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND inspection_state = 'pending'", rusqlite::params![state, util::now(), project, asset_id])?;
                events.push(append_event(c, project, "asset", asset_id, 0, state, "inspeção")?);
            }
        }
        "scale" | "build" | "render" => {
            let baseline = job.input.get("mode").and_then(Value::as_str) == Some("baseline");
            if let Some(rev) = revision_id
                && !baseline
            {
                set_revision_state(c, project, rev, &["building", "candidate"], if cancelled { "cancelled" } else { "failed" }, events)?;
            }
            if let Some(work_id) = &job.work_id {
                let (state, reason) = match fail.kind {
                    FailKind::Cancelled => ("cancelled", None),
                    FailKind::Refused => ("blocked", Some(fail.error.message.as_str())),
                    _ => ("failed", Some(fail.error.message.as_str())),
                };
                set_work_state(c, project, work_id, state, reason, events)?;
                if !cancelled {
                    let text = format!("{}: a etapa não terminou. {} {}", labels::job_kind(&job.kind), fail.error.message, fail.error.action.clone().unwrap_or_default());
                    let route = RouteRef { area: "modelagem".into(), asset_id: job.asset_id.clone(), work_id: Some(work_id.clone()), revision_id: revision_id.map(String::from) };
                    let message = Core::manager_say(c, project, if fail.kind == FailKind::Refused { "limit" } else { "error" }, text.trim(), &json!({"route": route}), Some(work_id), job.asset_id.as_deref())?;
                    events.push(append_event(c, project, "message", &message, 0, "created", "")?);
                }
            }
        }
        "qa_scale" | "qa_create" => {
            if cancelled {
                // Cancelar a primeira verificação encerra a tentativa. Cancelar uma nova verificação de
                // versão já julgada não mexe na versão nem no trabalho: o laudo anterior continua valendo.
                if let (Some(work_id), Some(rev_id)) = (&job.work_id, revision_id)
                    && set_revision_state(c, project, rev_id, &["building", "candidate"], "cancelled", events)?
                {
                    set_work_state(c, project, work_id, "cancelled", None, events)?;
                }
            } else if let Some(rev_id) = revision_id {
                // Falha técnica do QA fica no histórico de tentativas, distinta de reprovação.
                let rev = store::revision(c, project, rev_id)?;
                // Versão já decidida ou tentativa substituída: a falha fica só no job.
                if !matches!(rev.state.as_str(), "candidate" | "qa_failed" | "qa_error" | "in_review") || !crate::commands::modeling::is_current_attempt(c, project, &rev)? {
                    return Ok(());
                }
                let rules_hash = match &rev.brief_id {
                    Some(b) => store::brief(c, project, b)?.rules_hash,
                    None => String::new(),
                };
                let candidate_hash = util::hash_json(&json!({"blend": rev.blend_digest, "glb": rev.glb_digest}));
                let run_id = util::new_id();
                c.execute(
                    "INSERT INTO qa_runs (project_id, id, revision_id, job_id, mode, candidate_hash, rules_hash, verdict, error, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'error', ?8, ?9)",
                    rusqlite::params![project, run_id, rev_id, job.id, if job.kind == "qa_scale" { "scale" } else { "create" }, candidate_hash, rules_hash, serde_json::to_string(&fail.error)?, util::now()],
                )?;
                events.push(append_event(c, project, "qa", &run_id, 0, "error", "")?);
                set_revision_state(c, project, rev_id, &["candidate", "qa_failed", "qa_error", "in_review"], "qa_error", events)?;
                if let Some(work_id) = &job.work_id {
                    set_work_state(c, project, work_id, "failed", Some(&fail.error.message), events)?;
                    let text = format!("A verificação de Vega teve uma falha técnica (não é reprovação): {} A aprovação continua bloqueada até uma verificação completa.", fail.error.message);
                    let route = RouteRef { area: "qualidade".into(), asset_id: Some(rev.asset_id.clone()), work_id: Some(work_id.clone()), revision_id: Some(rev_id.to_string()) };
                    let message = Core::manager_say(c, project, "error", &text, &json!({"route": route}), Some(work_id), Some(&rev.asset_id))?;
                    events.push(append_event(c, project, "message", &message, 0, "created", "")?);
                }
            }
        }
        "concept" => {
            let concept_id = job.input.get("conceptId").and_then(Value::as_str).unwrap_or("");
            let state = match fail.kind {
                FailKind::Cancelled => "cancelled",
                FailKind::Interrupted => "interrupted",
                _ => "failed",
            };
            c.execute(
                "UPDATE concepts SET state = ?1, error = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5 AND state IN ('queued', 'generating')",
                rusqlite::params![state, serde_json::to_string(&fail.error)?, util::now(), project, concept_id],
            )?;
            events.push(append_event(c, project, "concept", concept_id, 0, state, "")?);
            if let Some(asset_id) = &job.asset_id {
                crate::commands::art::refresh_concept_work(c, project, asset_id, events)?;
                crate::commands::art::announce_batch(c, project, asset_id, concept_id, events)?;
            }
        }
        _ => {}
    }
    Ok(())
}
