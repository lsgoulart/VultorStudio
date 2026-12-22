//! Produção: trabalhos de escala e de criação, tentativas a partir da base intacta, cancelamento e revalidação.

use super::dto::{PlanReference, PlanStep, PlanTest, PlanView, RouteRef};
use super::snapshot::MAX_CORRECTIONS;
use super::{assets, check_id};
use crate::core::Core;
use crate::domain::planner::{FACTOR_MAX, FACTOR_MIN, factor_text};
use crate::domain::rules::{self, Rule};
use crate::domain::sheet::RECIPE_SLINGSHOT;
use crate::domain::{AnchorRef, labels};
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::storage::append_event;
use crate::{store, util};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;

/// Estados em que um trabalho ainda ocupa a intenção: repetir o mesmo pedido não cria outro.
const OPEN_STATES: &str = "'awaiting_info','ready','running','validating','in_review','qa_failed','failed','blocked','interrupted'";
/// Estados de versão que ainda podem virar a atual.
pub const PENDING_REVISION_STATES: &str = "'building','candidate','qa_failed','qa_error','in_review'";

pub fn plan_tests(rules: &[Rule]) -> Vec<PlanTest> {
    rules.iter().map(|r| PlanTest { rule_id: r.id.clone(), label: r.label.clone(), unit: r.unit.clone(), expected: r.expected, limit: r.limit }).collect()
}

fn step(agent: &str, label: &str) -> PlanStep {
    PlanStep { agent: agent.into(), label: label.into() }
}

pub fn find_open_work(c: &Connection, project_id: &str, prefix: &str) -> AppResult<Option<String>> {
    Ok(c.query_row(&format!("SELECT id FROM works WHERE project_id = ?1 AND intent_key LIKE ?2 AND state IN ({OPEN_STATES}) ORDER BY created_at DESC LIMIT 1"), params![project_id, format!("{prefix}:%")], |r| r.get(0)).optional()?)
}

fn next_intent_key(c: &Connection, project_id: &str, prefix: &str) -> AppResult<String> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM works WHERE project_id = ?1 AND intent_key LIKE ?2", params![project_id, format!("{prefix}:%")], |r| r.get(0))?;
    Ok(format!("{prefix}:{}", n + 1))
}

#[allow(clippy::too_many_arguments)]
fn new_revision(
    tx: &Connection,
    project_id: &str,
    asset_id: &str,
    work_id: &str,
    brief_id: &str,
    kind: &str,
    sheet_id: Option<&str>,
    parent: Option<&str>,
    attempt: i64,
    note: &str,
    events: &mut Vec<ChangeEvent>,
) -> AppResult<(String, i64)> {
    let now = util::now();
    tx.execute("UPDATE asset_heads SET version_counter = version_counter + 1, updated_at = ?1 WHERE project_id = ?2 AND asset_id = ?3", params![now, project_id, asset_id])?;
    let version: i64 = tx.query_row("SELECT version_counter FROM asset_heads WHERE project_id = ?1 AND asset_id = ?2", [project_id, asset_id], |r| r.get(0))?;
    let id = util::new_id();
    tx.execute(
        "INSERT INTO revisions (project_id, id, asset_id, work_id, brief_id, sheet_id, parent_revision_id, attempt, version, kind, baseline, state, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 'building', ?11, ?12, ?12)",
        params![project_id, id, asset_id, work_id, brief_id, sheet_id, parent, attempt, version, kind, note, now],
    )?;
    events.push(append_event(tx, project_id, "revision", &id, version, "building", "")?);
    Ok((id, version))
}

/// Jobs encadeados da tentativa: produzir → renderizar → verificar em outro processo.
#[allow(clippy::too_many_arguments)]
fn enqueue_pipeline(tx: &Connection, project_id: &str, work_id: &str, asset_id: &str, revision_id: &str, kind: &str, attempt: i64, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    let (first, mode, qa) = if kind == "scale" { ("scale", "pair", "qa_scale") } else { ("build", "create", "qa_create") };
    let a = Core::enqueue_job(tx, project_id, Some(work_id), Some(asset_id), first, attempt, &json!({"revisionId": revision_id}), &[])?;
    let b = Core::enqueue_job(tx, project_id, Some(work_id), Some(asset_id), "render", attempt, &json!({"revisionId": revision_id, "mode": mode}), std::slice::from_ref(&a))?;
    let c = Core::enqueue_job(tx, project_id, Some(work_id), Some(asset_id), qa, attempt, &json!({"revisionId": revision_id}), std::slice::from_ref(&b))?;
    for (id, kind) in [(a, first), (b, "render"), (c, qa)] {
        events.push(append_event(tx, project_id, "job", &id, attempt, "queued", kind)?);
    }
    Ok(())
}

/// Marca como desatualizadas as versões pendentes da peça e cancela o que ainda está na fila.
/// Devolve os jobs em execução, para o chamador sinalizar o cancelamento depois do commit.
pub fn stale_pending(tx: &Connection, project_id: &str, asset_id: &str, keep_revision: Option<&str>, only_kind: Option<&str>, reason: &str, events: &mut Vec<ChangeEvent>) -> AppResult<Vec<String>> {
    let mut stmt = tx.prepare(&format!("SELECT id, work_id, kind FROM revisions WHERE project_id = ?1 AND asset_id = ?2 AND state IN ({PENDING_REVISION_STATES})"))?;
    let rows: Vec<(String, Option<String>, String)> = stmt.query_map([project_id, asset_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    drop(stmt);
    let mut running = Vec::new();
    let now = util::now();
    for (revision_id, work_id, kind) in rows {
        if keep_revision == Some(revision_id.as_str()) || only_kind.is_some_and(|k| k != kind) {
            continue;
        }
        tx.execute("UPDATE revisions SET state = 'stale', stale_reason = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4", params![reason, now, project_id, revision_id])?;
        events.push(append_event(tx, project_id, "revision", &revision_id, 0, "stale", "")?);
        let Some(work_id) = work_id else { continue };
        tx.execute("UPDATE works SET state = 'stale', block_reason = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND state NOT IN ('approved', 'cancelled')", params![reason, now, project_id, work_id])?;
        events.push(append_event(tx, project_id, "work", &work_id, 0, "stale", "")?);
        let error = AppError::new("stale", "A base ou o conceito desta tentativa mudou. O resultado ficou só no histórico.");
        tx.execute("UPDATE jobs SET status = 'cancelled', error = ?1, finished_at = ?2 WHERE project_id = ?3 AND work_id = ?4 AND status = 'queued'", params![serde_json::to_string(&error)?, now, project_id, work_id])?;
        let mut stmt = tx.prepare("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status = 'running'")?;
        let ids: Vec<String> = stmt.query_map([project_id, work_id.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
        running.extend(ids);
    }
    Ok(running)
}

pub fn signal_cancel(core: &Core, job_ids: &[String]) {
    for id in job_ids {
        core.cancel_flag(id).store(true, Ordering::SeqCst);
    }
}

// ───────────────────────── Escala ─────────────────────────

pub struct ScaleSpec {
    pub asset_id: String,
    pub target: String,
    pub anchor: AnchorRef,
    pub factor: f64,
    pub provider: String,
    pub model: Option<String>,
    pub notes: Vec<String>,
}

pub fn scale_intent(asset_id: &str, base_revision: &str, target: &str, anchor: &AnchorRef, factor: f64) -> String {
    util::hash_json(&json!({"kind": "scale", "asset": asset_id, "base": base_revision, "target": target, "anchor": anchor.key(), "factor": format!("{factor:.6}")}))[..24].to_string()
}

fn mm(value: f64) -> String {
    format!("{value:.1}").replace('.', ",")
}

fn sheet_only(asset_name: &str) -> AppError {
    AppError::new("capability_limit", format!("“{asset_name}” foi construída pelo estúdio a partir de uma ficha. Para mudar o tamanho, altere a altura na ficha em Arte e aprove uma nova revisão.")).with_action("Abra a Arte desta peça.")
}

/// Peça cuja versão aprovada foi construída pelo estúdio: o tamanho muda pela ficha, nunca por escala.
/// Devolve o limite para o Gestor dizer isso antes de perguntar fator, alvo e apoio.
pub fn built_from_sheet(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<Option<AppError>> {
    let Some(base_id) = store::head(c, project_id, asset_id)?.approved_revision_id else { return Ok(None) };
    if store::revision(c, project_id, &base_id)?.kind != "create" {
        return Ok(None);
    }
    Ok(Some(sheet_only(&store::asset(c, project_id, asset_id)?.name)))
}

/// Brief, trabalho, versão candidata e jobs do ajuste de escala. Roda numa transação.
pub fn create_scale_work(tx: &Connection, project_id: &str, spec: &ScaleSpec, events: &mut Vec<ChangeEvent>) -> AppResult<(String, PlanView)> {
    let asset = store::asset(tx, project_id, &spec.asset_id)?;
    let head = store::head(tx, project_id, &spec.asset_id)?;
    let no_scene = || AppError::new("no_scene", format!("“{}” ainda não tem cena 3D para ajustar.", asset.name)).with_action("Importe um .blend ou conclua a criação em Modelagem.");
    let base_id = head.approved_revision_id.clone().ok_or_else(no_scene)?;
    let base = store::revision(tx, project_id, &base_id)?;
    let base_digest = base.blend_digest.clone().ok_or_else(no_scene)?;
    if base.kind == "create" {
        return Err(sheet_only(&asset.name));
    }
    if !(spec.factor.is_finite() && spec.factor >= FACTOR_MIN - 1e-9 && spec.factor <= FACTOR_MAX + 1e-9) || (spec.factor - 1.0).abs() < 1e-9 {
        return Err(AppError::new("factor_out_of_range", "Esta versão ajusta entre 50% e 150% do tamanho atual, e o fator precisa ser diferente de 100%."));
    }
    // Dentro da tolerância da razão, a verificação não distingue o ajuste pedido de nenhuma mudança.
    if (spec.factor - 1.0).abs() <= rules::RATIO_TOL + 1e-9 {
        return Err(AppError::new("factor_below_tolerance", "Um ajuste de até 1% é menor do que a verificação consegue distinguir de nenhuma mudança.").with_action("Peça um ajuste maior que 1%."));
    }
    assets::check_target(&asset, &spec.target, &spec.anchor)?;
    let prefix = scale_intent(&spec.asset_id, &base_id, &spec.target, &spec.anchor, spec.factor);
    if find_open_work(tx, project_id, &prefix)?.is_some() {
        return Err(AppError::new("work_exists", "Este mesmo ajuste já está em andamento ou aguardando a sua decisão.").with_action("Acompanhe o trabalho existente no mapa."));
    }
    let inspection = asset.inspection.clone().unwrap_or(Value::Null);
    let object = store::inspected_object(&inspection, &spec.target).cloned().unwrap_or(Value::Null);
    let dims = store::vec3(object.get("dimensionsMm")).unwrap_or([0.0; 3]);
    let largest = dims.iter().cloned().fold(0.0, f64::max);
    let rules = rules::scale_rules(spec.factor);
    let rules_hash = rules::rules_hash(&rules);
    let now = util::now();

    let brief_id = util::new_id();
    let payload = json!({"target": spec.target, "anchor": spec.anchor, "factor": spec.factor, "baseRevisionId": base_id, "baseDigest": base_digest, "inspection": inspection});
    tx.execute(
        "INSERT INTO briefs (project_id, id, asset_id, kind, base_revision_id, payload, rules, rules_hash, created_at) VALUES (?1, ?2, ?3, 'scale', ?4, ?5, ?6, ?7, ?8)",
        params![project_id, brief_id, spec.asset_id, base_id, payload.to_string(), serde_json::to_string(&rules)?, rules_hash, now],
    )?;

    let percent = (spec.factor - 1.0) * 100.0;
    let change = if percent < 0.0 { format!("reduzir em {}%", mm(-percent).trim_end_matches(",0")) } else { format!("aumentar em {}%", mm(percent).trim_end_matches(",0")) };
    let mut warnings = vec!["O apoio é um ponto de referência medido na cena. Esta cena não tem a malha da mão do personagem: o encaixe na mão não será verificado.".to_string()];
    warnings.extend(spec.notes.iter().cloned());
    let work_id = util::new_id();
    let plan = PlanView {
        id: work_id.clone(),
        provider: spec.provider.clone(),
        model: spec.model.clone(),
        intent: "scale".into(),
        interpretation: format!(
            "Entendi: {change} o objeto “{}” de “{}” (fator {}), mantendo fixo o {}. Maior dimensão: {} mm → {} mm.",
            spec.target,
            asset.name,
            factor_text(spec.factor),
            spec.anchor.describe(),
            mm(largest),
            mm(largest * spec.factor)
        ),
        operation: "Escala uniforme em torno do apoio, aplicada em uma cópia da versão atual".into(),
        agents: vec!["modelagem".into(), "qa".into()],
        asset_id: Some(spec.asset_id.clone()),
        target: Some(spec.target.clone()),
        anchor: Some(spec.anchor.clone()),
        factor: Some(spec.factor),
        count: None,
        prompt: None,
        invariants: ["Malha, UV e materiais do alvo", "Todos os outros objetos da cena", "Câmera", "Luzes", "Pose, frame e unidades", "Arquivo original e versão de base (só leitura)"].iter().map(|s| s.to_string()).collect(),
        tests: plan_tests(&rules),
        steps: vec![
            step("modelagem", "Atlas aplica a escala em uma cópia da base"),
            step("modelagem", "Atlas renderiza base e candidata com a mesma câmera"),
            step("qa", "Vega reabre os arquivos em outro processo e mede cada regra"),
            step("gestor", "Você compara antes e depois e decide"),
        ],
        reference: PlanReference { sheet_id: None, concept_id: None, base_revision_id: Some(base_id.clone()), source_digest: Some(base_digest) },
        warnings,
    };
    let title = format!("Ajuste de escala de “{}”: {change}", asset.name);
    tx.execute(
        "INSERT INTO works (project_id, id, asset_id, kind, brief_id, state, intent_key, title, plan, attempts, corrections, created_at, updated_at) VALUES (?1, ?2, ?3, 'scale', ?4, 'ready', ?5, ?6, ?7, 1, 0, ?8, ?8)",
        params![project_id, work_id, spec.asset_id, brief_id, next_intent_key(tx, project_id, &prefix)?, title, serde_json::to_string(&plan)?, now],
    )?;
    events.push(append_event(tx, project_id, "work", &work_id, 0, "ready", "")?);
    let (revision_id, _) = new_revision(tx, project_id, &spec.asset_id, &work_id, &brief_id, "scale", None, Some(&base_id), 1, "Primeira tentativa", events)?;
    enqueue_pipeline(tx, project_id, &work_id, &spec.asset_id, &revision_id, "scale", 1, events)?;
    // A escolha de alvo e apoio fica lembrada para os próximos pedidos desta peça.
    tx.execute("UPDATE assets SET target_object = ?1, anchor = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5", params![spec.target, serde_json::to_string(&spec.anchor)?, now, project_id, spec.asset_id])?;
    Core::journal(tx, project_id, Some(&work_id), None, "plano", 1, "trabalho criado", None, "", &title)?;
    Ok((work_id, plan))
}

// ───────────────────────── Criação ─────────────────────────

/// Trabalho de criação a partir da ficha aprovada e ativa. Roda numa transação e registra o recebimento pelo Gestor.
pub fn create_model_work(tx: &Connection, project_id: &str, asset_id: &str, sheet_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<String> {
    let asset = store::asset(tx, project_id, asset_id)?;
    let head = store::head(tx, project_id, asset_id)?;
    let sheet = store::sheet(tx, project_id, sheet_id)?;
    if sheet.asset_id != asset_id {
        return Err(AppError::not_found("Ficha"));
    }
    if asset.family != "slingshot" || sheet.payload.recipe.as_deref() != Some(RECIPE_SLINGSHOT) {
        return Err(
            AppError::new("capability_limit", "Atlas, nesta versão, só constrói a família estilingue. Esta peça fica com a referência de arte guardada.").with_action("Use a referência aprovada fora do estúdio ou peça um estilingue.")
        );
    }
    if sheet.state != "approved" || head.active_sheet_id.as_deref() != Some(sheet_id) || sheet.package_hash.is_none() {
        return Err(AppError::new("sheet_not_approved", "A Modelagem só recebe a ficha aprovada e ativa desta peça.").with_action("Aprove o conceito em Arte."));
    }
    if !sheet.payload.missing().is_empty() {
        return Err(AppError::new("sheet_incomplete", "A ficha aprovada está incompleta.").with_action("Complete e aprove uma nova revisão em Arte."));
    }
    let derived = sheet.payload.derive().ok_or_else(|| AppError::new("sheet_incomplete", "A ficha aprovada não tem medidas calculáveis."))?;
    let height = sheet.payload.height_mm.unwrap_or(0.0);
    let package_hash = sheet.package_hash.clone().unwrap_or_default();
    let prefix = util::hash_json(&json!({"kind": "create", "asset": asset_id, "sheet": sheet_id, "package": package_hash}))[..24].to_string();
    if find_open_work(tx, project_id, &prefix)?.is_some() {
        return Err(AppError::new("work_exists", "A construção a partir desta ficha já está em andamento ou aguardando a sua decisão.").with_action("Acompanhe o trabalho existente no mapa."));
    }
    let rules = rules::create_rules(height, derived.span_mm, sheet.payload.budget.triangles as f64);
    let rules_hash = rules::rules_hash(&rules);
    let now = util::now();
    let brief_id = util::new_id();
    let payload = json!({"sheetId": sheet_id, "packageHash": package_hash, "imageDigest": sheet.image_digest, "conceptId": sheet.concept_id, "brief": sheet.payload.to_brief(), "heightMm": height, "spanMm": derived.span_mm});
    tx.execute(
        "INSERT INTO briefs (project_id, id, asset_id, kind, sheet_id, base_revision_id, payload, rules, rules_hash, created_at) VALUES (?1, ?2, ?3, 'create', ?4, ?5, ?6, ?7, ?8, ?9)",
        params![project_id, brief_id, asset_id, sheet_id, head.approved_revision_id, payload.to_string(), serde_json::to_string(&rules)?, rules_hash, now],
    )?;
    let work_id = util::new_id();
    let plan = PlanView {
        id: work_id.clone(),
        provider: "guided".into(),
        model: None,
        intent: "build_slingshot".into(),
        interpretation: format!(
            "@Atlas constrói “{}” a partir da ficha aprovada r{}: altura {} mm, vão de {} mm entre as pontas e as cinco cores marcadas. Verso, profundidade e espessuras são estimados.",
            asset.name,
            sheet.revision,
            mm(height),
            mm(derived.span_mm)
        ),
        operation: "Construção paramétrica da família estilingue no Blender".into(),
        agents: vec!["modelagem".into(), "qa".into()],
        asset_id: Some(asset_id.to_string()),
        target: None,
        anchor: None,
        factor: None,
        count: None,
        prompt: None,
        invariants: ["Imagem, medidas e cores da ficha aprovada", "Hash do pacote aprovado", "Versão atual da biblioteca até a sua decisão"].iter().map(|s| s.to_string()).collect(),
        tests: plan_tests(&rules),
        steps: vec![
            step("modelagem", "Atlas constrói o estilingue com partes editáveis e a malha de entrega"),
            step("modelagem", "Atlas renderiza frente, lado e ¾ em material e em cinza"),
            step("qa", "Vega reabre o fonte e o GLB em outro processo e mede cada regra"),
            step("gestor", "Você compara conceito, modelo e medidas e decide"),
        ],
        reference: PlanReference { sheet_id: Some(sheet_id.to_string()), concept_id: Some(sheet.concept_id.clone()), base_revision_id: head.approved_revision_id.clone(), source_digest: Some(sheet.image_digest.clone()) },
        warnings: vec!["A ficha tem só a vista frontal: verso, profundidade e espessuras são estimados.".into()],
    };
    let title = format!("Criação de “{}” a partir da ficha r{}", asset.name, sheet.revision);
    tx.execute(
        "INSERT INTO works (project_id, id, asset_id, kind, brief_id, state, intent_key, title, plan, attempts, corrections, created_at, updated_at) VALUES (?1, ?2, ?3, 'create', ?4, 'ready', ?5, ?6, ?7, 1, 0, ?8, ?8)",
        params![project_id, work_id, asset_id, brief_id, next_intent_key(tx, project_id, &prefix)?, title, serde_json::to_string(&plan)?, now],
    )?;
    events.push(append_event(tx, project_id, "work", &work_id, 0, "ready", "")?);
    let (revision_id, _) = new_revision(tx, project_id, asset_id, &work_id, &brief_id, "create", Some(sheet_id), head.approved_revision_id.as_deref(), 1, "Primeira tentativa", events)?;
    enqueue_pipeline(tx, project_id, &work_id, asset_id, &revision_id, "create", 1, events)?;
    Core::journal(tx, project_id, Some(&work_id), None, "plano", 1, "trabalho criado", None, "", &title)?;
    let text = format!("Recebi o conceito aprovado de “{}” (ficha r{}, pacote {}…) e passei para @Atlas com a mesma imagem, medidas e cores. {}", asset.name, sheet.revision, &package_hash[..12.min(package_hash.len())], plan.interpretation);
    let route = RouteRef { area: "modelagem".into(), asset_id: Some(asset_id.to_string()), work_id: Some(work_id.clone()), revision_id: Some(revision_id) };
    let message = Core::manager_say(tx, project_id, "handoff", &text, &json!({"plan": plan, "route": route}), Some(&work_id), Some(asset_id))?;
    events.push(append_event(tx, project_id, "message", &message, 0, "created", "")?);
    Ok(work_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartModelIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    sheet_id: String,
}

pub fn start_model(core: &Arc<Core>, input: StartModelIn) -> AppResult<Value> {
    check_id("Peça", &input.asset_id)?;
    check_id("Ficha", &input.sheet_id)?;
    let (work_id, events) = core.db.tx(|tx| {
        let mut events = Vec::new();
        let work = create_model_work(tx, &input.project_id, &input.asset_id, &input.sheet_id, &mut events)?;
        Ok((work, events))
    })?;
    core.emit(events);
    Ok(json!({"workId": work_id}))
}

// ───────────────────────── Fila ─────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    job_id: String,
}

pub fn cancel_job(core: &Arc<Core>, input: JobIn) -> AppResult<Value> {
    check_id("Tarefa", &input.job_id)?;
    // Cancelar uma etapa de uma tentativa que ainda não tem laudo encerra a tentativa inteira: as outras
    // etapas dela não continuam por conta própria nem deixam o trabalho num estado sem saída.
    let attempt_work: Option<(String, String)> = core.db.with(|c| {
        let Some(job) = Core::load_job(c, &input.job_id)?.filter(|j| j.project_id == input.project_id) else { return Ok(None) };
        let pipeline = matches!(job.kind.as_str(), "scale" | "build" | "render" | "qa_scale" | "qa_create") && job.input.get("mode").and_then(Value::as_str) != Some("baseline");
        let (Some(work_id), Some(revision_id), true) = (job.work_id.clone(), job.input.get("revisionId").and_then(Value::as_str), pipeline) else { return Ok(None) };
        let status: String = c.query_row("SELECT status FROM jobs WHERE id = ?1", [&input.job_id], |r| r.get(0))?;
        let state: Option<String> = c.query_row("SELECT state FROM revisions WHERE project_id = ?1 AND id = ?2", [input.project_id.as_str(), revision_id], |r| r.get(0)).optional()?;
        Ok((matches!(status.as_str(), "queued" | "running") && matches!(state.as_deref(), Some("building" | "candidate"))).then_some((work_id, status)))
    })?;
    if let Some((work_id, status)) = attempt_work {
        cancel_work(core, WorkIn { _request_id: String::new(), project_id: input.project_id.clone(), work_id })?;
        // Na fila, a etapa sai na hora; em execução, o executor para na próxima checagem.
        return Ok(json!({"status": if status == "queued" { "cancelled" } else { "running" }, "remoteMayFinish": false}));
    }
    let (status, remote) = core.cancel_job(&input.project_id, &input.job_id)?;
    Ok(json!({"status": status, "remoteMayFinish": remote}))
}

/// A tentativa mais recente do trabalho. Só ela conduz o estado do trabalho e aceita verificação ou decisão.
pub fn is_current_attempt(c: &Connection, project_id: &str, rev: &store::RevisionRow) -> AppResult<bool> {
    let Some(work_id) = &rev.work_id else { return Ok(true) };
    let newest: Option<String> = c.query_row("SELECT id FROM revisions WHERE project_id = ?1 AND work_id = ?2 ORDER BY version DESC LIMIT 1", [project_id, work_id.as_str()], |r| r.get(0)).optional()?;
    Ok(newest.as_deref() == Some(rev.id.as_str()))
}

/// Enfileira uma nova verificação independente da mesma candidata.
pub fn enqueue_qa(tx: &Connection, project_id: &str, revision_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<String> {
    let rev = store::revision(tx, project_id, revision_id)?;
    if !matches!(rev.state.as_str(), "candidate" | "qa_failed" | "qa_error" | "in_review") || rev.blend_digest.is_none() || rev.glb_digest.is_none() {
        return Err(AppError::new("qa_unavailable", format!("Esta versão está em “{}” e não pode ser verificada agora.", labels::revision_state(&rev.state))));
    }
    if !is_current_attempt(tx, project_id, &rev)? {
        return Err(AppError::new("qa_unavailable", "Esta tentativa já foi substituída por uma mais nova. A verificação vale para a tentativa atual.").with_action("Abra a tentativa atual em Qualidade."));
    }
    let active: Option<String> = tx
        .query_row(
            "SELECT id FROM jobs WHERE project_id = ?1 AND kind IN ('qa_scale', 'qa_create', 'render', 'scale', 'build') AND status IN ('queued', 'running') AND json_extract(input, '$.revisionId') = ?2 LIMIT 1",
            [project_id, revision_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = active {
        return Ok(id);
    }
    let kind = if rev.kind == "scale" { "qa_scale" } else { "qa_create" };
    let runs: i64 = tx.query_row("SELECT COUNT(*) FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2", [project_id, revision_id], |r| r.get(0))?;
    let job = Core::enqueue_job(tx, project_id, rev.work_id.as_deref(), Some(&rev.asset_id), kind, runs + 1, &json!({"revisionId": revision_id}), &[])?;
    events.push(append_event(tx, project_id, "job", &job, runs + 1, "queued", kind)?);
    Ok(job)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunQaIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    revision_id: String,
}

pub fn run_qa(core: &Arc<Core>, input: RunQaIn) -> AppResult<Value> {
    check_id("Versão", &input.revision_id)?;
    let (job, events) = core.db.tx(|tx| {
        let mut events = Vec::new();
        let job = enqueue_qa(tx, &input.project_id, &input.revision_id, &mut events)?;
        Ok((job, events))
    })?;
    core.emit(events);
    Ok(json!({"jobId": job}))
}

/// Motivo padrão de uma correção: as regras que reprovaram no último laudo.
fn failed_rules(c: &Connection, project_id: &str, revision_id: &str) -> AppResult<String> {
    let run: Option<String> = c.query_row("SELECT id FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1", [project_id, revision_id], |r| r.get(0)).optional()?;
    let Some(run) = run else { return Ok(String::new()) };
    let mut stmt = c.prepare("SELECT label FROM qa_checks WHERE project_id = ?1 AND run_id = ?2 AND verdict <> 'pass' ORDER BY rowid")?;
    let labels: Vec<String> = stmt.query_map([project_id, run.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(if labels.is_empty() { String::new() } else { format!("reprovada em {}", labels.join(", ").to_lowercase()) })
}

/// Nova tentativa do trabalho, sempre recalculada da base ou da ficha. A candidata anterior fica no histórico.
pub fn retry_work_in(tx: &Connection, project_id: &str, work_id: &str, reason: &str, events: &mut Vec<ChangeEvent>) -> AppResult<(String, i64)> {
    let work = store::work(tx, project_id, work_id)?;
    if work.kind == "concept" {
        return Err(AppError::new("work_not_retryable", "As imagens são repetidas em Arte, opção por opção.").with_action("Abra a Arte desta peça."));
    }
    if !matches!(work.state.as_str(), "qa_failed" | "failed" | "interrupted" | "cancelled" | "rejected") {
        return Err(AppError::new("work_not_retryable", format!("Este trabalho está em “{}” e não aceita nova tentativa agora.", labels::work_state(&work.state))));
    }
    let active: i64 = tx.query_row("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status IN ('queued', 'running')", [project_id, work_id], |r| r.get(0))?;
    if active > 0 {
        return Err(AppError::new("work_busy", "Ainda há uma etapa deste trabalho em andamento.").with_action("Espere terminar ou cancele."));
    }
    let brief = store::brief(tx, project_id, work.brief_id.as_deref().unwrap_or(""))?;
    let head = store::head(tx, project_id, &work.asset_id)?;
    let current = if work.kind == "scale" { head.approved_revision_id == brief.base_revision_id } else { head.active_sheet_id == brief.sheet_id && head.approved_revision_id == brief.base_revision_id };
    if !current {
        tx.execute("UPDATE works SET state = 'stale', block_reason = 'A base ou o conceito mudou depois deste pedido.', updated_at = ?1 WHERE project_id = ?2 AND id = ?3", params![util::now(), project_id, work_id])?;
        events.push(append_event(tx, project_id, "work", work_id, 0, "stale", "")?);
        return Err(AppError::new("stale", "A base ou o conceito mudou depois deste pedido.").with_action("Faça um novo pedido ao Gestor a partir da versão atual."));
    }
    let last: Option<String> = tx.query_row("SELECT id FROM revisions WHERE project_id = ?1 AND work_id = ?2 ORDER BY version DESC LIMIT 1", [project_id, work_id], |r| r.get(0)).optional()?;
    let correction = work.state == "qa_failed";
    util::check_text("Motivo", reason, 300)?;
    let mut reason = reason.trim().to_string();
    if reason.is_empty() {
        reason = match (&last, correction) {
            (Some(last), true) => failed_rules(tx, project_id, last)?,
            _ => String::new(),
        };
    }
    if reason.is_empty() {
        reason = if correction { "reprovação no QA".into() } else { "nova execução".into() };
    }
    let note = if correction { format!("Correção: {reason}") } else { format!("Nova tentativa: {reason}") };
    if correction {
        if work.corrections >= MAX_CORRECTIONS {
            return Err(AppError::new("corrections_exhausted", "Já houve duas correções automáticas para este pedido.").with_action("Decida: rejeite esta tentativa ou faça um novo pedido com outro valor."));
        }
        // Cada correção automática precisa de um motivo diferente dos anteriores.
        let mut stmt = tx.prepare("SELECT note FROM revisions WHERE project_id = ?1 AND work_id = ?2")?;
        let notes: Vec<String> = stmt.query_map([project_id, work_id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        if notes.iter().any(|n| util::fold(n) == util::fold(&note)) {
            return Err(AppError::new("correction_repeated", "A mesma falha já foi corrigida uma vez e voltou a acontecer.").with_action("Veja o laudo e decida: rejeite ou faça um novo pedido com outro valor ou apoio."));
        }
    }
    let attempt = work.attempts + 1;
    tx.execute(
        "UPDATE works SET state = 'ready', block_reason = NULL, attempts = ?1, corrections = corrections + ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5",
        params![attempt, correction as i64, util::now(), project_id, work_id],
    )?;
    events.push(append_event(tx, project_id, "work", work_id, 0, "ready", "")?);
    let (revision_id, version) = new_revision(tx, project_id, &work.asset_id, work_id, &brief.id, &work.kind, brief.sheet_id.as_deref(), brief.base_revision_id.as_deref(), attempt, &note, events)?;
    enqueue_pipeline(tx, project_id, work_id, &work.asset_id, &revision_id, &work.kind, attempt, events)?;
    Core::journal(tx, project_id, Some(work_id), None, "nova tentativa", attempt, &note, None, "", "")?;
    let name: String = tx.query_row("SELECT name FROM assets WHERE project_id = ?1 AND id = ?2", [project_id, work.asset_id.as_str()], |r| r.get(0))?;
    let origin = if work.kind == "scale" { "da base intacta" } else { "da ficha aprovada" };
    let text = format!("Nova tentativa de “{name}” (v{version}), recalculada {origin}. Motivo: {reason}. A tentativa anterior continua no histórico.");
    let route = RouteRef { area: "modelagem".into(), asset_id: Some(work.asset_id.clone()), work_id: Some(work_id.to_string()), revision_id: Some(revision_id.clone()) };
    let message = Core::manager_say(tx, project_id, "status", &text, &json!({"route": route}), Some(work_id), Some(&work.asset_id))?;
    events.push(append_event(tx, project_id, "message", &message, 0, "created", "")?);
    Ok((revision_id, version))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetryWorkIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    work_id: String,
    reason: String,
}

pub fn retry_work(core: &Arc<Core>, input: RetryWorkIn) -> AppResult<Value> {
    check_id("Trabalho", &input.work_id)?;
    // O estado "desatualizado" precisa ficar gravado mesmo quando a tentativa é recusada.
    let mut events = Vec::new();
    let mut refusal = None;
    let revision = core.db.tx(|tx| match retry_work_in(tx, &input.project_id, &input.work_id, &input.reason, &mut events) {
        Ok((revision, _)) => Ok(Some(revision)),
        Err(e) if e.code == "stale" => {
            refusal = Some(e);
            Ok(None)
        }
        Err(e) => Err(e),
    })?;
    core.emit(events);
    match refusal {
        Some(e) => Err(e),
        None => Ok(json!({"workId": input.work_id, "revisionId": revision})),
    }
}

pub fn retry_job(core: &Arc<Core>, input: JobIn) -> AppResult<Value> {
    check_id("Tarefa", &input.job_id)?;
    let (job, status) = core.db.with(|c| {
        let job = Core::load_job(c, &input.job_id)?.filter(|j| j.project_id == input.project_id).ok_or_else(|| AppError::not_found("Tarefa"))?;
        let status: String = c.query_row("SELECT status FROM jobs WHERE id = ?1", [&input.job_id], |r| r.get(0))?;
        Ok((job, status))
    })?;
    if !matches!(status.as_str(), "failed" | "cancelled" | "interrupted") {
        return Err(AppError::new("job_not_retryable", "Só tarefas que falharam, foram canceladas ou interrompidas podem ser repetidas."));
    }
    let revision_id = job.input.get("revisionId").and_then(Value::as_str).map(String::from);
    let baseline = job.input.get("mode").and_then(Value::as_str) == Some("baseline");
    let mut events = Vec::new();
    let new_job = core.db.tx(|tx| match job.kind.as_str() {
        "concept" => super::art::retry_concept(tx, &job, &mut events),
        "inspect" => {
            let asset = job.asset_id.as_deref().unwrap_or("");
            assets::enqueue_inspect(tx, &input.project_id, asset, &mut events)?.ok_or_else(|| AppError::new("no_scene", "Esta peça não tem cena para inspecionar."))
        }
        "render" if baseline => {
            let id = Core::enqueue_job(tx, &input.project_id, None, job.asset_id.as_deref(), "render", job.attempt + 1, &json!({"revisionId": revision_id, "mode": "baseline"}), &[])?;
            events.push(append_event(tx, &input.project_id, "job", &id, job.attempt + 1, "queued", "render")?);
            Ok(id)
        }
        "qa_scale" | "qa_create" => enqueue_qa(tx, &input.project_id, revision_id.as_deref().unwrap_or(""), &mut events),
        _ => {
            let work = job.work_id.as_deref().ok_or_else(|| AppError::new("job_not_retryable", "Esta tarefa não pode ser repetida."))?;
            let (revision, _) = retry_work_in(tx, &input.project_id, work, "", &mut events)?;
            let id: String = tx.query_row("SELECT id FROM jobs WHERE project_id = ?1 AND json_extract(input, '$.revisionId') = ?2 ORDER BY ord LIMIT 1", [input.project_id.as_str(), revision.as_str()], |r| r.get(0))?;
            Ok(id)
        }
    })?;
    core.emit(events);
    Ok(json!({"jobId": new_job}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    work_id: String,
}

pub fn cancel_work(core: &Arc<Core>, input: WorkIn) -> AppResult<Value> {
    check_id("Trabalho", &input.work_id)?;
    let (work, job_ids) = core.db.with(|c| {
        let work = store::work(c, &input.project_id, &input.work_id)?;
        let mut stmt = c.prepare("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status IN ('queued', 'running') ORDER BY ord DESC")?;
        let ids: Vec<String> = stmt.query_map([input.project_id.as_str(), input.work_id.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok((work, ids))
    })?;
    if job_ids.is_empty() && !matches!(work.state.as_str(), "awaiting_info" | "ready" | "blocked") {
        return Err(AppError::new("work_not_cancellable", format!("Este trabalho está em “{}” e não há etapa em andamento para cancelar.", labels::work_state(&work.state))));
    }
    for id in &job_ids {
        // Cancelar é local: o processo iniciado pelo app para; nada fora dele é interrompido.
        let _ = core.cancel_job(&input.project_id, id);
    }
    let events = core.db.tx(|tx| {
        let mut events = Vec::new();
        let now = util::now();
        let changed = tx.execute(
            "UPDATE works SET state = 'cancelled', block_reason = NULL, updated_at = ?1 WHERE project_id = ?2 AND id = ?3 AND state IN ('awaiting_info', 'ready', 'running', 'validating', 'blocked')",
            params![now, input.project_id, input.work_id],
        )?;
        if changed > 0 {
            events.push(append_event(tx, &input.project_id, "work", &input.work_id, 0, "cancelled", "")?);
        }
        let mut stmt = tx.prepare("SELECT id FROM revisions WHERE project_id = ?1 AND work_id = ?2 AND state IN ('building', 'candidate')")?;
        let revisions: Vec<String> = stmt.query_map([input.project_id.as_str(), input.work_id.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
        drop(stmt);
        for revision in revisions {
            tx.execute("UPDATE revisions SET state = 'cancelled', updated_at = ?1 WHERE project_id = ?2 AND id = ?3", params![now, input.project_id, revision])?;
            events.push(append_event(tx, &input.project_id, "revision", &revision, 0, "cancelled", "")?);
        }
        Core::journal(tx, &input.project_id, Some(&input.work_id), None, "cancelamento", work.attempts, "cancelado pelo diretor", None, "", "")?;
        Ok(events)
    })?;
    core.emit(events);
    let state: String = core.db.with(|c| Ok(c.query_row("SELECT state FROM works WHERE project_id = ?1 AND id = ?2", [input.project_id.as_str(), input.work_id.as_str()], |r| r.get(0))?))?;
    Ok(json!({"state": state}))
}
