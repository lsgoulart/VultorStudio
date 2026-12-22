//! Projeção completa de um projeto e construtores de DTO usados pelos demais comandos.
//! A UI relê esta projeção depois de cada evento: aqui não há estado que só a tela conheça.

use super::dto::*;
use crate::core::Core;
use crate::domain::labels;
use crate::error::{AppError, AppResult};
use crate::store::{self, AssetRow, ConceptRow, HeadRow, RevisionRow, SheetRow, WorkRow};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

pub const MAX_CORRECTIONS: i64 = 2;

fn parse_error(text: Option<String>) -> Option<AppError> {
    text.and_then(|t| serde_json::from_str(&t).ok())
}

// ───────────────────────── Projeto ─────────────────────────

pub fn project_summary(c: &Connection, project_id: &str) -> AppResult<ProjectSummary> {
    let mut s = c
        .query_row("SELECT id, name, kind, created_at, updated_at, opened_at, lock_version FROM projects WHERE id = ?1", [project_id], |r| {
            Ok(ProjectSummary { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, created_at: r.get(3)?, updated_at: r.get(4)?, opened_at: r.get(5)?, lock_version: r.get(6)?, asset_count: 0, pending_decisions: 0, active_jobs: 0 })
        })
        .optional()?
        .ok_or_else(|| AppError::not_found("Projeto"))?;
    s.asset_count = c.query_row("SELECT COUNT(*) FROM assets WHERE project_id = ?1", [project_id], |r| r.get(0))?;
    s.active_jobs = c.query_row("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND status IN ('queued', 'running')", [project_id], |r| r.get(0))?;
    let loaded = load(c, project_id)?;
    s.pending_decisions = pending(c, project_id, &loaded)?.len() as i64;
    Ok(s)
}

pub fn project_detail(c: &Connection, project_id: &str) -> AppResult<ProjectDetail> {
    let summary = project_summary(c, project_id)?;
    let (style, exclusions, export_dir): (String, String, Option<String>) = c.query_row("SELECT style, exclusions, export_dir FROM projects WHERE id = ?1", [project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let settings = Core::project_settings(c, project_id)?;
    let planner = serde_json::from_value(settings.get("planner").cloned().unwrap_or(Value::Null)).unwrap_or(PlannerSetting { mode: "guided".into(), model: None });
    Ok(ProjectDetail { summary, style, exclusions, export_dir_label: export_dir, planner, checkpoint: settings.get("checkpoint").and_then(Value::as_str).map(String::from) })
}

// ───────────────────────── Carga ─────────────────────────

pub struct Loaded {
    pub assets: Vec<AssetRow>,
    pub heads: HashMap<String, HeadRow>,
    pub works: Vec<WorkRow>,
    pub revisions: Vec<RevisionRow>,
    pub sheets: Vec<SheetRow>,
    pub concepts: Vec<ConceptRow>,
}

pub fn load(c: &Connection, project_id: &str) -> AppResult<Loaded> {
    let assets = store::assets(c, project_id)?;
    let mut heads = HashMap::new();
    for asset in &assets {
        heads.insert(asset.id.clone(), store::head(c, project_id, &asset.id)?);
    }
    Ok(Loaded { assets, heads, works: store::works(c, project_id)?, revisions: store::revisions(c, project_id)?, sheets: store::sheets(c, project_id)?, concepts: store::concepts(c, project_id)? })
}

impl Loaded {
    fn asset_name(&self, asset_id: &str) -> String {
        self.assets.iter().find(|a| a.id == asset_id).map(|a| a.name.clone()).unwrap_or_else(|| "peça".into())
    }
    fn current_revision(&self, work_id: &str) -> Option<&RevisionRow> {
        self.revisions.iter().filter(|r| r.work_id.as_deref() == Some(work_id)).max_by_key(|r| r.version)
    }
}

// ───────────────────────── Peças ─────────────────────────

pub fn head_view(h: &HeadRow) -> AssetHead {
    AssetHead { active_sheet_id: h.active_sheet_id.clone(), approved_revision_id: h.approved_revision_id.clone(), version_counter: h.version_counter, lock_version: h.lock_version }
}

fn best_view(views: &BTreeMap<String, String>) -> Option<String> {
    ["camera", "three_quarter", "front"].iter().find_map(|k| views.get(*k).cloned()).or_else(|| views.values().next().cloned())
}

fn asset_view(d: &Loaded, a: &AssetRow) -> AssetView {
    let head = d.heads.get(&a.id).cloned().unwrap_or_default();
    let from_revision = head.approved_revision_id.as_ref().and_then(|id| d.revisions.iter().find(|r| &r.id == id)).and_then(|r| best_view(&r.views));
    let from_sheet = head.active_sheet_id.as_ref().and_then(|id| d.sheets.iter().find(|s| &s.id == id)).map(|s| s.image_digest.clone());
    let from_concept = d.concepts.iter().rev().find(|c| c.asset_id == a.id && c.state == "ready").and_then(|c| c.digest.clone());
    let from_inspection = a.inspection.as_ref().and_then(|i| {
        let objects = i.get("objects")?.as_array()?;
        let target = a.target_object.as_deref();
        objects.iter().find(|o| target.is_some() && o["name"].as_str() == target).or_else(|| objects.iter().find(|o| o["role"] == "candidate")).and_then(|o| o["thumbDigest"].as_str()).map(String::from)
    });
    AssetView {
        id: a.id.clone(),
        name: a.name.clone(),
        family: a.family.clone(),
        origin: a.origin.clone(),
        origin_note: a.origin_note.clone(),
        source_name: a.source_name.clone(),
        source_digest: a.source_digest.clone(),
        inspection_state: a.inspection_state.clone(),
        inspection: a.inspection.clone(),
        target: a.target_object.clone(),
        anchor: a.anchor.clone(),
        head: head_view(&head),
        thumb_digest: from_revision.or(from_sheet).or(from_concept).or(from_inspection),
        created_at: a.created_at.clone(),
        updated_at: a.updated_at.clone(),
    }
}

pub fn asset_view_by_id(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<AssetView> {
    let d = load(c, project_id)?;
    let asset = d.assets.iter().find(|a| a.id == asset_id).ok_or_else(|| AppError::not_found("Peça"))?;
    Ok(asset_view(&d, asset))
}

// ───────────────────────── Arte ─────────────────────────

pub fn sheet_view(s: &SheetRow) -> SheetView {
    SheetView {
        id: s.id.clone(),
        asset_id: s.asset_id.clone(),
        revision: s.revision,
        concept_id: s.concept_id.clone(),
        state: s.state.clone(),
        state_label: labels::sheet_state(&s.state).into(),
        payload: s.payload.clone(),
        image_digest: s.image_digest.clone(),
        package_hash: s.package_hash.clone(),
        derived: s.payload.derive(),
        missing: s.payload.missing(),
        author: s.author.clone(),
        lock_version: s.lock_version,
        created_at: s.created_at.clone(),
        updated_at: s.updated_at.clone(),
        approved_at: s.approved_at.clone(),
    }
}

type Batches = HashMap<String, (String, String, String)>;

fn batches(c: &Connection, project_id: &str) -> AppResult<Batches> {
    let mut stmt = c.prepare("SELECT id, prompt_original, prompt_effective, negative FROM concept_batches WHERE project_id = ?1")?;
    let rows = stmt.query_map([project_id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn concept_view(row: &ConceptRow, batches: &Batches) -> ConceptView {
    let (prompt_original, prompt_effective, negative) = row.batch_id.as_ref().and_then(|b| batches.get(b)).cloned().unwrap_or_default();
    ConceptView {
        id: row.id.clone(),
        asset_id: row.asset_id.clone(),
        batch_id: row.batch_id.clone(),
        variant_index: row.variant_index,
        origin: row.origin.clone(),
        origin_label: labels::concept_origin(&row.origin).into(),
        state: row.state.clone(),
        state_label: labels::concept_state(&row.state).into(),
        digest: row.digest.clone(),
        width: row.width,
        height: row.height,
        seed: row.seed.clone(),
        prompt_original,
        prompt_effective,
        negative,
        provenance: if row.provenance.is_object() { row.provenance.clone() } else { json!({}) },
        error: serde_json::from_value(row.error.clone()).ok(),
        job_id: row.job_id.clone(),
        parent_concept_id: row.parent_concept_id.clone(),
        duration_ms: row.duration_ms,
        created_at: row.created_at.clone(),
    }
}

pub fn concept_views(c: &Connection, project_id: &str, asset_id: Option<&str>) -> AppResult<Vec<ConceptView>> {
    let batches = batches(c, project_id)?;
    Ok(store::concepts(c, project_id)?.iter().filter(|r| asset_id.is_none_or(|a| r.asset_id == a)).map(|r| concept_view(r, &batches)).collect())
}

pub fn concept_view_by_id(c: &Connection, project_id: &str, concept_id: &str) -> AppResult<ConceptView> {
    Ok(concept_view(&store::concept(c, project_id, concept_id)?, &batches(c, project_id)?))
}

// ───────────────────────── Versões e QA ─────────────────────────

fn latest_qa_run(c: &Connection, project_id: &str, revision_id: &str) -> AppResult<Option<String>> {
    Ok(c.query_row("SELECT id FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1", [project_id, revision_id], |r| r.get(0)).optional()?)
}

pub fn revision_view(c: &Connection, project_id: &str, rev: &RevisionRow, head: &HeadRow) -> AppResult<RevisionView> {
    let blockers = if matches!(rev.state.as_str(), "approved" | "rejected" | "stale" | "cancelled" | "changes_requested") { Vec::new() } else { super::review::approval_blockers(c, project_id, rev, head)? };
    let report = &rev.build_report;
    let mut provenance = Vec::new();
    for item in report.get("provenance").and_then(Value::as_array).into_iter().flatten() {
        let value = match item.get("value") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => String::new(),
        };
        provenance.push(json!({"param": item.get("param").and_then(Value::as_str).unwrap_or(""), "value": value, "source": item.get("source").and_then(Value::as_str).unwrap_or("")}));
    }
    let mut limitations: Vec<String> = report.get("limitations").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
    if rev.kind == "scale"
        && let Some(brief_id) = &rev.brief_id
    {
        let brief = store::brief(c, project_id, brief_id)?;
        let factor = brief.payload.get("factor").and_then(Value::as_f64).unwrap_or(1.0);
        provenance.push(json!({"param": "fator de escala", "value": crate::domain::planner::factor_text(factor), "source": "pedido"}));
        provenance.push(json!({"param": "alvo", "value": brief.payload.get("target").and_then(Value::as_str).unwrap_or(""), "source": "cena"}));
        if let Ok(anchor) = serde_json::from_value::<crate::domain::AnchorRef>(brief.payload.get("anchor").cloned().unwrap_or(Value::Null)) {
            provenance.push(json!({"param": "apoio", "value": anchor.describe(), "source": "cena"}));
        }
        limitations.push("O apoio é um ponto de referência medido na cena. O encaixe na mão do personagem não foi verificado.".into());
    }
    let measurements: serde_json::Map<String, Value> = rev.measurements.as_object().map(|m| m.iter().filter(|(_, v)| v.as_f64().is_some_and(f64::is_finite)).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
    Ok(RevisionView {
        id: rev.id.clone(),
        asset_id: rev.asset_id.clone(),
        work_id: rev.work_id.clone(),
        kind: rev.kind.clone(),
        version: rev.version,
        attempt: rev.attempt,
        state: rev.state.clone(),
        state_label: labels::revision_state(&rev.state).into(),
        parent_revision_id: rev.parent_revision_id.clone(),
        sheet_id: rev.sheet_id.clone(),
        blend_digest: rev.blend_digest.clone(),
        glb_digest: rev.glb_digest.clone(),
        views: rev.views.clone(),
        base_views: rev.base_views.clone(),
        camera_label: if rev.views.contains_key("camera") { "Câmera do projeto".into() } else { "Estúdio (câmera temporária idêntica)".into() },
        measurements: Value::Object(measurements),
        parts: report.get("parts").filter(|p| p.is_array()).cloned().unwrap_or_else(|| json!([])),
        provenance: Value::Array(provenance),
        limitations,
        warnings: rev.warnings.clone(),
        acknowledged: rev.acknowledged.clone(),
        stale_reason: rev.stale_reason.clone(),
        manifest_hash: rev.manifest_hash.clone(),
        latest_qa_run_id: latest_qa_run(c, project_id, &rev.id)?,
        is_current: head.approved_revision_id.as_deref() == Some(rev.id.as_str()),
        can_approve: rev.state == "in_review" && blockers.is_empty(),
        blockers,
        note: rev.note.clone(),
        created_at: rev.created_at.clone(),
        approved_at: rev.approved_at.clone(),
    })
}

pub fn revision_view_by_id(c: &Connection, project_id: &str, revision_id: &str) -> AppResult<RevisionView> {
    let rev = store::revision(c, project_id, revision_id)?;
    let head = store::head(c, project_id, &rev.asset_id)?;
    revision_view(c, project_id, &rev, &head)
}

fn qa_run_from_row(c: &Connection, project_id: &str, row: &rusqlite::Row<'_>, attempt: i64) -> AppResult<QaRunView> {
    let id: String = row.get("id")?;
    let verdict: String = row.get("verdict")?;
    let measurements: String = row.get("measurements")?;
    let notes: String = row.get("notes")?;
    let mut stmt = c.prepare("SELECT rule_id, label, expected, measured, unit, limit_value, mandatory, verdict, evidence, action FROM qa_checks WHERE project_id = ?1 AND run_id = ?2 ORDER BY rowid")?;
    let checks = stmt
        .query_map([project_id, id.as_str()], |r| {
            let verdict: String = r.get(7)?;
            Ok(QaCheckView {
                rule_id: r.get(0)?,
                label: r.get(1)?,
                expected: r.get(2)?,
                measured: r.get(3)?,
                unit: r.get(4)?,
                limit: r.get(5)?,
                mandatory: r.get::<_, i64>(6)? != 0,
                verdict_label: labels::qa_verdict(&verdict).into(),
                verdict,
                evidence: r.get(8)?,
                action: r.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(QaRunView {
        id,
        revision_id: row.get("revision_id")?,
        attempt,
        mode: row.get("mode")?,
        verdict_label: labels::qa_verdict(&verdict).into(),
        verdict,
        candidate_hash: row.get("candidate_hash")?,
        rules_hash: row.get("rules_hash")?,
        blender: row.get("blender")?,
        error: parse_error(row.get("error")?),
        checks,
        measurements: serde_json::from_str(&measurements).unwrap_or_else(|_| json!({})),
        notes: serde_json::from_str(&notes).unwrap_or_default(),
        duration_ms: row.get("duration_ms")?,
        created_at: row.get("created_at")?,
    })
}

pub fn qa_runs(c: &Connection, project_id: &str) -> AppResult<Vec<QaRunView>> {
    let mut stmt = c.prepare("SELECT * FROM qa_runs WHERE project_id = ?1 ORDER BY created_at, rowid")?;
    let mut rows = stmt.query([project_id])?;
    let mut counters: HashMap<String, i64> = HashMap::new();
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let revision: String = row.get("revision_id")?;
        let attempt = counters.entry(revision).or_insert(0);
        *attempt += 1;
        out.push(qa_run_from_row(c, project_id, row, *attempt)?);
    }
    Ok(out)
}

pub fn qa_run_view(c: &Connection, project_id: &str, run_id: &str) -> AppResult<QaRunView> {
    qa_runs(c, project_id)?.into_iter().find(|r| r.id == run_id).ok_or_else(|| AppError::not_found("Laudo"))
}

fn decision_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DecisionView> {
    let kind: String = row.get("kind")?;
    let region: Option<String> = row.get("region")?;
    Ok(DecisionView {
        id: row.get("id")?,
        asset_id: row.get("asset_id")?,
        revision_id: row.get("revision_id")?,
        sheet_id: row.get("sheet_id")?,
        kind_label: labels::decision_kind(&kind).into(),
        kind,
        comment: row.get("comment")?,
        region: region.and_then(|t| serde_json::from_str(&t).ok()),
        actor: row.get("actor")?,
        created_at: row.get("created_at")?,
    })
}

pub fn decisions(c: &Connection, project_id: &str) -> AppResult<Vec<DecisionView>> {
    let mut stmt = c.prepare("SELECT * FROM decisions WHERE project_id = ?1 ORDER BY created_at DESC, rowid DESC")?;
    Ok(stmt.query_map([project_id], decision_from_row)?.collect::<Result<_, _>>()?)
}

pub fn decision_view(c: &Connection, project_id: &str, decision_id: &str) -> AppResult<DecisionView> {
    c.query_row("SELECT * FROM decisions WHERE project_id = ?1 AND id = ?2", [project_id, decision_id], decision_from_row).optional()?.ok_or_else(|| AppError::not_found("Decisão"))
}

fn export_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ExportView> {
    let state: String = row.get("state")?;
    Ok(ExportView {
        id: row.get("id")?,
        revision_id: row.get("revision_id")?,
        state_label: labels::export_state(&state).into(),
        state,
        dest_label: row.get("dest_dir")?,
        manifest_hash: row.get("manifest_hash")?,
        error: parse_error(row.get("error")?),
        created_at: row.get("created_at")?,
        finished_at: row.get("finished_at")?,
    })
}

pub fn exports(c: &Connection, project_id: &str) -> AppResult<Vec<ExportView>> {
    let mut stmt = c.prepare("SELECT * FROM exports WHERE project_id = ?1 ORDER BY created_at DESC, rowid DESC")?;
    Ok(stmt.query_map([project_id], export_from_row)?.collect::<Result<_, _>>()?)
}

pub fn export_view(c: &Connection, project_id: &str, export_id: &str) -> AppResult<ExportView> {
    c.query_row("SELECT * FROM exports WHERE project_id = ?1 AND id = ?2", [project_id, export_id], export_from_row).optional()?.ok_or_else(|| AppError::not_found("Exportação"))
}

// ───────────────────────── Fila ─────────────────────────

struct JobRec {
    view: JobView,
    key: String,
}

fn jobs(c: &Connection, project_id: &str) -> AppResult<Vec<JobRec>> {
    let mut stmt = c.prepare("SELECT id, work_id, asset_id, kind, attempt, status, progress, progress_label, error, created_at, started_at, finished_at, input FROM jobs WHERE project_id = ?1 ORDER BY ord")?;
    let rows = stmt.query_map([project_id], |r| {
        let kind: String = r.get(3)?;
        let status: String = r.get(5)?;
        let input: Value = serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or(Value::Null);
        let work_id: Option<String> = r.get(1)?;
        let asset_id: Option<String> = r.get(2)?;
        let started_at: Option<String> = r.get(10)?;
        let finished_at: Option<String> = r.get(11)?;
        let duration_ms = match (&started_at, &finished_at) {
            (Some(a), Some(b)) => match (chrono::DateTime::parse_from_rfc3339(a), chrono::DateTime::parse_from_rfc3339(b)) {
                (Ok(a), Ok(b)) => Some((b - a).num_milliseconds().max(0)),
                _ => None,
            },
            _ => None,
        };
        let subject = input.get("revisionId").or_else(|| input.get("conceptId")).and_then(Value::as_str).map(String::from).or_else(|| asset_id.clone()).unwrap_or_default();
        Ok(JobRec {
            key: format!("{kind}|{}|{subject}", work_id.clone().unwrap_or_default()),
            view: JobView {
                id: r.get(0)?,
                work_id,
                asset_id,
                agent: labels::job_agent(&kind).into(),
                label: labels::job_kind(&kind).into(),
                attempt: r.get(4)?,
                status_label: labels::job_status(&status).into(),
                progress: r.get(6)?,
                progress_label: r.get(7)?,
                error: parse_error(r.get(8)?),
                cancellable: matches!(status.as_str(), "queued" | "running"),
                retryable: false,
                created_at: r.get(9)?,
                started_at,
                finished_at,
                duration_ms,
                kind,
                status,
            },
        })
    })?;
    let mut list: Vec<JobRec> = rows.collect::<Result<_, _>>()?;
    // Só a tentativa mais recente de cada etapa pode ser repetida.
    let mut latest: HashMap<String, usize> = HashMap::new();
    for (index, job) in list.iter().enumerate() {
        latest.insert(job.key.clone(), index);
    }
    for (index, job) in list.iter_mut().enumerate() {
        job.view.retryable = latest.get(&job.key) == Some(&index) && matches!(job.view.status.as_str(), "failed" | "cancelled" | "interrupted");
    }
    Ok(list)
}

// ───────────────────────── Trabalhos ─────────────────────────

/// Quem está com a peça agora.
fn work_agent(w: &WorkRow, current: Option<&RevisionRow>) -> &'static str {
    match (w.kind.as_str(), w.state.as_str()) {
        ("concept", _) => "arte",
        (_, "awaiting_info") => "gestor",
        (_, "validating" | "in_review" | "qa_failed") => "qa",
        (_, "failed" | "interrupted") if current.is_some_and(|r| r.state == "qa_error") => "qa",
        (_, "approved" | "rejected" | "cancelled" | "stale") => "gestor",
        _ => "modelagem",
    }
}

fn work_route(w: &WorkRow, current: Option<&RevisionRow>) -> RouteRef {
    let area = match (w.kind.as_str(), w.state.as_str()) {
        ("concept", _) => "arte",
        (_, "in_review") => "comparador",
        (_, "validating" | "qa_failed") => "qualidade",
        (_, "failed" | "interrupted") if current.is_some_and(|r| r.state == "qa_error") => "qualidade",
        (_, "approved") => "biblioteca",
        _ => "modelagem",
    };
    RouteRef { area: area.into(), asset_id: Some(w.asset_id.clone()), work_id: Some(w.id.clone()), revision_id: current.map(|r| r.id.clone()) }
}

fn work_actions(w: &WorkRow, current: Option<&RevisionRow>) -> Vec<ActionRef> {
    let route = work_route(w, current);
    let mut out = Vec::new();
    match (w.kind.as_str(), w.state.as_str()) {
        ("concept", "in_review") => out.push(ActionRef::route("Escolher e marcar o conceito", route)),
        ("concept", "blocked" | "failed") => {
            out.push(ActionRef::route("Importar referência ou esboçar em Arte", route));
            out.push(ActionRef::route("Testar o ComfyUI em Conectores", RouteRef::area("conectores")));
        }
        ("concept", _) => out.push(ActionRef::route("Abrir em Arte", route)),
        (_, "ready" | "running" | "validating") => {
            out.push(ActionRef::route("Acompanhar", route));
            out.push(ActionRef::command("Cancelar", "cancel_work"));
        }
        (_, "in_review") => out.push(ActionRef::route("Comparar e decidir", route)),
        (_, "qa_failed") => {
            out.push(ActionRef::route("Ver laudo", route));
            if w.corrections < MAX_CORRECTIONS {
                out.push(ActionRef::command("Corrigir e revalidar", "retry_work"));
            }
        }
        (_, "failed" | "interrupted" | "cancelled" | "rejected") => {
            out.push(ActionRef::route("Ver detalhes", route));
            out.push(ActionRef::command("Nova tentativa", "retry_work"));
        }
        // Bloqueado é recusa do próprio pedido (arquivo alterado, limite da receita): repetir daria a mesma
        // recusa. A saída é cancelar e pedir de novo com a entrada corrigida; sem ela o pedido ficaria preso.
        (_, "blocked") => {
            out.push(ActionRef::route("Ver detalhes", route));
            out.push(ActionRef::command("Cancelar", "cancel_work"));
        }
        (_, "approved") => out.push(ActionRef::route("Abrir na biblioteca", route)),
        _ => out.push(ActionRef::route("Ver detalhes", route)),
    }
    out
}

fn work_view(d: &Loaded, w: &WorkRow, job_ids: Vec<String>) -> WorkView {
    let current = d.current_revision(&w.id);
    WorkView {
        id: w.id.clone(),
        asset_id: w.asset_id.clone(),
        kind: w.kind.clone(),
        title: w.title.clone(),
        state: w.state.clone(),
        state_label: labels::work_state(&w.state).into(),
        agent: work_agent(w, current).into(),
        block_reason: w.block_reason.clone(),
        actions: work_actions(w, current),
        attempts: w.attempts,
        corrections: w.corrections,
        corrections_left: (MAX_CORRECTIONS - w.corrections).max(0),
        plan: serde_json::from_value(w.plan.clone()).ok(),
        current_revision_id: current.map(|r| r.id.clone()),
        job_ids,
        created_at: w.created_at.clone(),
        updated_at: w.updated_at.clone(),
    }
}

// ───────────────────────── Decisões pendentes e mapa ─────────────────────────

pub fn pending(c: &Connection, project_id: &str, d: &Loaded) -> AppResult<Vec<PendingDecision>> {
    let mut out = Vec::new();
    let mut stmt = c.prepare("SELECT id, payload, asset_id, work_id FROM messages WHERE project_id = ?1 AND kind = 'question' ORDER BY created_at, rowid")?;
    let questions: Vec<(String, String, Option<String>, Option<String>)> = stmt.query_map([project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<_, _>>()?;
    for (id, payload, asset_id, work_id) in questions {
        let payload: Value = serde_json::from_str(&payload).unwrap_or(Value::Null);
        let question = &payload["question"];
        if question["answered"].as_bool() != Some(false) || question["superseded"].as_bool() == Some(true) {
            continue;
        }
        out.push(PendingDecision {
            id: format!("q:{id}"),
            kind: "answer_question".into(),
            title: "O Gestor precisa de uma resposta".into(),
            detail: question["prompt"].as_str().unwrap_or("").to_string(),
            agent: "gestor".into(),
            asset_id,
            work_id,
            route: RouteRef::area("gestor"),
        });
    }
    for asset in &d.assets {
        let head = d.heads.get(&asset.id).cloned().unwrap_or_default();
        let ready = d.concepts.iter().filter(|c| c.asset_id == asset.id && c.state == "ready").count();
        let draft = d.sheets.iter().filter(|s| s.asset_id == asset.id && s.state == "draft").max_by_key(|s| s.revision);
        let route = RouteRef::asset("arte", &asset.id);
        if let Some(draft) = draft {
            let missing = draft.payload.missing();
            if missing.is_empty() {
                out.push(PendingDecision {
                    id: format!("s:{}", draft.id),
                    kind: "approve_concept".into(),
                    title: format!("Aprovar o conceito de “{}”", asset.name),
                    detail: "A ficha está completa. Confira o resumo e envie à Modelagem.".into(),
                    agent: "arte".into(),
                    asset_id: Some(asset.id.clone()),
                    work_id: None,
                    route,
                });
            } else {
                out.push(PendingDecision {
                    id: format!("s:{}", draft.id),
                    kind: "choose_concept".into(),
                    title: format!("Completar a ficha de “{}”", asset.name),
                    detail: format!("Faltam {} itens. Primeiro: {}", missing.len(), missing[0].message),
                    agent: "arte".into(),
                    asset_id: Some(asset.id.clone()),
                    work_id: None,
                    route,
                });
            }
        } else if ready > 0 && head.active_sheet_id.is_none() {
            out.push(PendingDecision {
                id: format!("c:{}", asset.id),
                kind: "choose_concept".into(),
                title: format!("Escolher uma opção de “{}”", asset.name),
                detail: format!("{ready} {} para ampliar, comparar e marcar.", if ready == 1 { "opção disponível" } else { "opções disponíveis" }),
                agent: "arte".into(),
                asset_id: Some(asset.id.clone()),
                work_id: None,
                route,
            });
        }
    }
    for work in &d.works {
        let current = d.current_revision(&work.id);
        let name = d.asset_name(&work.asset_id);
        let version = current.map(|r| format!(" v{}", r.version)).unwrap_or_default();
        let (kind, title, detail) = match (work.kind.as_str(), work.state.as_str()) {
            ("concept", "blocked" | "failed") => ("blocked", format!("Arte de “{name}” está parada"), work.block_reason.clone().unwrap_or_default()),
            ("concept", _) => continue,
            (_, "in_review") => ("review_revision", format!("Revisar “{name}”{version}"), "Vega aprovou as verificações obrigatórias. Compare e decida.".to_string()),
            (_, "qa_failed") => ("qa_failed", format!("Vega reprovou “{name}”{version}"), "A aprovação está bloqueada. Veja o laudo antes de corrigir.".to_string()),
            (_, "blocked" | "failed" | "interrupted") => ("blocked", format!("“{name}”{version}: {}", labels::work_state(&work.state).to_lowercase()), work.block_reason.clone().unwrap_or_default()),
            _ => continue,
        };
        out.push(PendingDecision {
            id: format!("w:{}", work.id),
            kind: kind.into(),
            title,
            detail,
            agent: work_agent(work, current).into(),
            asset_id: Some(work.asset_id.clone()),
            work_id: Some(work.id.clone()),
            route: work_route(work, current),
        });
    }
    // Uma cópia concluída depois, da mesma versão, encerra a pendência da que falhou: um disco que não volta
    // mais não vira aviso permanente. A exportação que falhou continua na biblioteca, ainda repetível.
    let mut stmt = c.prepare(
        "SELECT e.id, e.revision_id, r.asset_id, r.version FROM exports e JOIN revisions r ON r.project_id = e.project_id AND r.id = e.revision_id
          WHERE e.project_id = ?1 AND e.state = 'failed'
            AND NOT EXISTS (SELECT 1 FROM exports d WHERE d.project_id = e.project_id AND d.revision_id = e.revision_id AND d.state = 'done' AND d.created_at >= e.created_at)
          ORDER BY e.created_at",
    )?;
    let failed: Vec<(String, String, String, i64)> = stmt.query_map([project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<_, _>>()?;
    for (id, revision_id, asset_id, version) in failed {
        out.push(PendingDecision {
            id: format!("e:{id}"),
            kind: "export_pending".into(),
            title: format!("Exportação pendente de “{}” v{version}", d.asset_name(&asset_id)),
            detail: "A cópia não terminou. A versão aprovada continua na biblioteca; repita só a cópia.".into(),
            agent: "gestor".into(),
            asset_id: Some(asset_id.clone()),
            work_id: None,
            route: RouteRef::revision("biblioteca", &asset_id, &revision_id),
        });
    }
    Ok(out)
}

fn rank(state: &str) -> u8 {
    match state {
        "blocked" => 4,
        "waiting" => 3,
        "working" => 2,
        "done" => 1,
        _ => 0,
    }
}

fn map(d: &Loaded, decisions: &[PendingDecision]) -> (Vec<MapNode>, Vec<MapEdge>) {
    let mut items: BTreeMap<&'static str, Vec<MapItem>> = BTreeMap::new();
    for decision in decisions.iter().filter(|x| x.kind == "answer_question") {
        items.entry("gestor").or_default().push(MapItem {
            asset_id: decision.asset_id.clone().unwrap_or_default(),
            work_id: decision.work_id.clone(),
            state: "waiting".into(),
            label: decision.detail.clone(),
            block_reason: None,
            route: decision.route.clone(),
        });
    }
    // Só o trabalho mais recente de cada peça e tipo aparece como concluído; o resto é histórico.
    let mut newest_done: HashMap<(String, String), String> = HashMap::new();
    for work in d.works.iter().filter(|w| w.state == "approved") {
        newest_done.insert((work.asset_id.clone(), work.kind.clone()), work.id.clone());
    }
    for work in &d.works {
        let current = d.current_revision(&work.id);
        let name = d.asset_name(&work.asset_id);
        let version = current.map(|r| format!(" v{}", r.version)).unwrap_or_default();
        let (state, label) = match (work.kind.as_str(), work.state.as_str()) {
            ("concept", "running") => ("working", format!("Gerando opções de “{name}”")),
            ("concept", "in_review") => ("waiting", format!("“{name}”: escolha e marque um conceito")),
            ("concept", "blocked" | "failed") => ("blocked", format!("“{name}”: arte parada")),
            ("concept", "approved") => ("done", format!("“{name}”: conceito aprovado")),
            ("concept", _) => continue,
            (_, "awaiting_info") => ("waiting", format!("“{name}”: aguardando informação")),
            ("scale", "ready" | "running") => ("working", format!("“{name}”{version}: ajustando a escala em uma cópia")),
            (_, "ready" | "running") => ("working", format!("“{name}”{version}: construindo a peça")),
            (_, "validating") => ("working", format!("“{name}”{version}: verificando em outro processo")),
            (_, "in_review") => ("waiting", format!("“{name}”{version}: laudo aprovado, aguardando sua decisão")),
            (_, "qa_failed") => ("blocked", format!("“{name}”{version}: reprovada, aprovação bloqueada")),
            (_, "blocked" | "failed" | "interrupted") => ("blocked", format!("“{name}”{version}: {}", labels::work_state(&work.state).to_lowercase())),
            (_, "approved") => ("done", format!("“{name}”{version}: aprovada, na biblioteca")),
            _ => continue,
        };
        if state == "done" && newest_done.get(&(work.asset_id.clone(), work.kind.clone())) != Some(&work.id) {
            continue;
        }
        items.entry(work_agent(work, current)).or_default().push(MapItem {
            asset_id: work.asset_id.clone(),
            work_id: Some(work.id.clone()),
            state: state.into(),
            label,
            block_reason: if state == "blocked" { work.block_reason.clone() } else { None },
            route: work_route(work, current),
        });
    }
    let meta = [("gestor", "Gestor", "Coordena pedidos e decisões"), ("arte", "Iris", "Direção de Arte"), ("modelagem", "Atlas", "Modelagem 3D"), ("qa", "Vega", "Qualidade")];
    let nodes = meta
        .iter()
        .map(|(id, name, role)| {
            let mut list = items.remove(id).unwrap_or_default();
            list.sort_by_key(|i| std::cmp::Reverse(rank(&i.state)));
            let state = list.first().map(|i| i.state.clone()).unwrap_or_else(|| "idle".into());
            let activity = list.first().map(|i| i.label.clone()).unwrap_or_else(|| "Nada em aberto neste projeto.".into());
            MapNode { id: (*id).into(), name: (*name).into(), role: (*role).into(), state_label: labels::node_state(&state).into(), state, activity, items: list }
        })
        .collect();

    let assets_of = |f: &dyn Fn(&WorkRow) -> bool| -> Vec<String> {
        let mut out: Vec<String> = d.works.iter().filter(|w| f(w)).map(|w| w.asset_id.clone()).collect();
        out.sort();
        out.dedup();
        out
    };
    let live = |w: &WorkRow| !matches!(w.state.as_str(), "cancelled" | "stale" | "rejected");
    let edge = |from: &str, to: &str, kind: &str, label: &str, active: &dyn Fn(&WorkRow) -> bool, member: &dyn Fn(&WorkRow) -> bool| MapEdge {
        from: from.into(),
        to: to.into(),
        kind: kind.into(),
        label: label.into(),
        active: d.works.iter().any(active),
        asset_ids: assets_of(member),
    };
    let edges = vec![
        edge("gestor", "arte", "flow", "Pedido de conceito", &|w| w.kind == "concept" && w.state == "running", &|w| w.kind == "concept" && live(w)),
        edge("arte", "modelagem", "flow", "Conceito aprovado e ficha", &|w| w.kind == "create" && matches!(w.state.as_str(), "ready" | "running"), &|w| w.kind == "create" && live(w)),
        edge("gestor", "modelagem", "reuse", "Ajuste reutiliza a arte existente", &|w| w.kind == "scale" && matches!(w.state.as_str(), "ready" | "running"), &|w| w.kind == "scale" && live(w)),
        edge("modelagem", "qa", "flow", "Candidata para verificação", &|w| w.state == "validating", &|w| w.kind != "concept" && live(w)),
        edge("qa", "gestor", "return", "Laudo e decisão", &|w| matches!(w.state.as_str(), "in_review" | "qa_failed") && w.kind != "concept", &|w| w.kind != "concept" && matches!(w.state.as_str(), "in_review" | "qa_failed" | "approved")),
        edge("qa", "modelagem", "return", "Corrigir a partir da base", &|w| w.corrections > 0 && matches!(w.state.as_str(), "ready" | "running"), &|w| w.corrections > 0 && live(w)),
    ];
    (nodes, edges)
}

// ───────────────────────── Conversa ─────────────────────────

fn attachment_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AttachmentView> {
    Ok(AttachmentView { id: row.get("id")?, name: row.get("name")?, mime: row.get("mime")?, bytes: row.get("bytes")?, width: row.get("width")?, height: row.get("height")?, digest: row.get("digest")?, message_id: row.get("message_id")? })
}

pub fn attachment_view(c: &Connection, project_id: &str, attachment_id: &str) -> AppResult<AttachmentView> {
    c.query_row("SELECT * FROM attachments WHERE project_id = ?1 AND id = ?2", [project_id, attachment_id], attachment_from_row).optional()?.ok_or_else(|| AppError::not_found("Anexo"))
}

fn thread(c: &Connection, project_id: &str) -> AppResult<ThreadView> {
    let thread_id = Core::thread_id(c, project_id)?;
    let mut stmt = c.prepare("SELECT * FROM attachments WHERE project_id = ?1 ORDER BY created_at, rowid")?;
    let all: Vec<AttachmentView> = stmt.query_map([project_id], attachment_from_row)?.collect::<Result<_, _>>()?;
    let mut by_message: HashMap<String, Vec<AttachmentView>> = HashMap::new();
    let mut pending_attachments = Vec::new();
    for attachment in all {
        match attachment.message_id.clone() {
            Some(message) => by_message.entry(message).or_default().push(attachment),
            None => pending_attachments.push(attachment),
        }
    }
    let mut stmt = c.prepare("SELECT id, author, kind, text, mentions, payload, work_id, asset_id, created_at FROM messages WHERE project_id = ?1 AND thread_id = ?2 ORDER BY created_at, rowid")?;
    let messages = stmt
        .query_map([project_id, thread_id.as_str()], |r| {
            let id: String = r.get(0)?;
            let payload: Value = serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or(Value::Null);
            Ok(MessageView {
                attachments: by_message.remove(&id).unwrap_or_default(),
                id,
                author: r.get(1)?,
                kind: r.get(2)?,
                text: r.get(3)?,
                mentions: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
                plan: serde_json::from_value(payload.get("plan").cloned().unwrap_or(Value::Null)).ok(),
                question: serde_json::from_value(payload.get("question").cloned().unwrap_or(Value::Null)).ok(),
                work_id: r.get(6)?,
                asset_id: r.get(7)?,
                route: serde_json::from_value(payload.get("route").cloned().unwrap_or(Value::Null)).ok(),
                created_at: r.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let draft = c
        .query_row("SELECT text, updated_at FROM drafts WHERE project_id = ?1 AND thread_id = ?2", [project_id, thread_id.as_str()], |r| Ok(DraftView { text: r.get(0)?, updated_at: r.get(1)? }))
        .optional()?
        .unwrap_or(DraftView { text: String::new(), updated_at: None });
    Ok(ThreadView { id: thread_id, messages, draft, pending_attachments })
}

fn journal(c: &Connection, project_id: &str) -> AppResult<Vec<JournalRow>> {
    let mut stmt = c.prepare("SELECT id, work_id, job_id, step, attempt, outcome, duration_ms, consumption, error_code, detail, created_at FROM journal WHERE project_id = ?1 ORDER BY id DESC LIMIT 300")?;
    Ok(stmt
        .query_map([project_id], |r| {
            Ok(JournalRow {
                id: r.get(0)?,
                work_id: r.get(1)?,
                job_id: r.get(2)?,
                step: r.get(3)?,
                attempt: r.get(4)?,
                outcome: r.get(5)?,
                duration_ms: r.get(6)?,
                consumption: r.get(7)?,
                error_code: r.get(8)?,
                detail: r.get(9)?,
                created_at: r.get(10)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

// ───────────────────────── Snapshot ─────────────────────────

pub fn build(core: &Arc<Core>, project_id: &str) -> AppResult<Snapshot> {
    core.db.with(|c| {
        Core::require_project(c, project_id)?;
        let d = load(c, project_id)?;
        let last_seq: i64 = c.query_row("SELECT last_seq FROM projects WHERE id = ?1", [project_id], |r| r.get(0))?;
        let job_list = jobs(c, project_id)?;
        let mut jobs_by_work: HashMap<String, Vec<String>> = HashMap::new();
        for job in &job_list {
            if let Some(work) = &job.view.work_id {
                jobs_by_work.entry(work.clone()).or_default().push(job.view.id.clone());
            }
        }
        let decisions = pending(c, project_id, &d)?;
        let (nodes, edges) = map(&d, &decisions);
        let batches = batches(c, project_id)?;
        let mut revisions = Vec::with_capacity(d.revisions.len());
        for rev in &d.revisions {
            let head = d.heads.get(&rev.asset_id).cloned().unwrap_or_default();
            revisions.push(revision_view(c, project_id, rev, &head)?);
        }
        let skip = job_list.len().saturating_sub(200);
        Ok(Snapshot {
            project: project_detail(c, project_id)?,
            last_seq,
            assets: d.assets.iter().map(|a| asset_view(&d, a)).collect(),
            works: d.works.iter().map(|w| work_view(&d, w, jobs_by_work.remove(&w.id).unwrap_or_default())).collect(),
            jobs: job_list.into_iter().skip(skip).map(|j| j.view).collect(),
            nodes,
            edges,
            decisions,
            thread: thread(c, project_id)?,
            concepts: d.concepts.iter().map(|r| concept_view(r, &batches)).collect(),
            sheets: d.sheets.iter().map(sheet_view).collect(),
            revisions,
            qa_runs: qa_runs(c, project_id)?,
            history: self::decisions(c, project_id)?,
            exports: exports(c, project_id)?,
            connectors: super::connectors::stored_views(core, c)?,
            pilot: super::pilot::view(c, project_id)?,
            journal: journal(c, project_id)?,
        })
    })
}
