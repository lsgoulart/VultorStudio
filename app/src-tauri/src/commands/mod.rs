//! Comandos do contrato IPC v1. Toda regra de negócio vive aqui e no domínio; a UI só envia intenções.
//! Mutações são idempotentes por `requestId` e validadas de novo no Rust, mesmo quando a tela já bloqueou.

pub mod art;
pub mod assets;
pub mod chat;
pub mod connectors;
pub mod dto;
pub mod media;
pub mod modeling;
pub mod pilot;
pub mod projects;
pub mod review;
pub mod snapshot;

use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::util;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::sync::Arc;

/// Teto do corpo de um comando. Uma imagem de 32 MiB em base64 cabe; nada maior entra.
pub const MAX_PAYLOAD_BYTES: usize = 46 * 1024 * 1024;

const MUTATIONS: [&str; 36] = [
    "create_project",
    "rename_project",
    "duplicate_project",
    "update_project",
    "set_export_dir",
    "create_asset",
    "rename_asset",
    "import_asset",
    "inspect_source",
    "set_target",
    "attach_bytes",
    "remove_attachment",
    "submit_message",
    "answer_clarification",
    "configure_connector",
    "generate_concepts",
    "import_concept",
    "save_sketch",
    "save_markup",
    "approve_concept",
    "start_model",
    "cancel_job",
    "retry_job",
    "retry_work",
    "cancel_work",
    "run_qa",
    "acknowledge_warning",
    "request_changes",
    "reject_revision",
    "approve_revision",
    "restore_revision",
    "export_release",
    "retry_export",
    "save_pilot_run",
    "delete_pilot_run",
    "export_pilot_csv",
];

pub(crate) fn parse<T: DeserializeOwned>(payload: &Value) -> AppResult<T> {
    serde_json::from_value(payload.clone()).map_err(|e| {
        let err = AppError::invalid("Pedido inválido para este comando.").with_action("Recarregue o estado e repita a ação.");
        tracing::warn!(trace_id = %err.trace_id, detail = %e, "payload recusado");
        err
    })
}

pub(crate) fn out<T: Serialize>(value: T) -> AppResult<Value> {
    Ok(serde_json::to_value(value)?)
}

/// IDs vindos da UI são sempre UUID. Nada além disso chega a uma consulta ou a um caminho.
pub(crate) fn check_id(what: &str, id: &str) -> AppResult<()> {
    if uuid::Uuid::parse_str(id).is_ok() { Ok(()) } else { Err(AppError::invalid(format!("{what} inválido."))) }
}

pub(crate) fn check_project(id: &str) -> AppResult<()> {
    check_id("Projeto", id)
}

fn approx_size(value: &Value) -> usize {
    match value {
        Value::String(s) => s.len(),
        Value::Array(items) => items.iter().map(approx_size).sum::<usize>() + items.len(),
        Value::Object(map) => map.iter().map(|(k, v)| k.len() + approx_size(v)).sum::<usize>() + map.len(),
        _ => 8,
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectOnly {
    project_id: String,
}

/// Ponto único de entrada dos comandos. Devolve o DTO de sucesso ou o erro tipado.
pub fn dispatch(core: &Arc<Core>, command: &str, payload: Value) -> AppResult<Value> {
    if approx_size(&payload) > MAX_PAYLOAD_BYTES {
        return Err(AppError::new("payload_too_large", "O pedido excede o tamanho aceito.").with_action("Use um arquivo menor ou um texto mais curto."));
    }
    if let Some(project) = payload.get("projectId").and_then(Value::as_str) {
        check_id("Projeto", project)?;
    }
    match command {
        "list_projects" => out(projects::list(core)?),
        "open_project" => {
            let p: ProjectOnly = parse(&payload)?;
            out(projects::open(core, &p.project_id)?)
        }
        "get_snapshot" => {
            let p: ProjectOnly = parse(&payload)?;
            out(snapshot::build(core, &p.project_id)?)
        }
        "save_draft" => out(chat::save_draft(core, parse(&payload)?)?),
        "get_plan" => out(chat::get_plan(core, parse(&payload)?)?),
        "list_concepts" => out(art::list_concepts(core, parse(&payload)?)?),
        "get_report" => out(review::get_report(core, parse(&payload)?)?),
        "probe_connector" => out(connectors::probe(core, parse(&payload)?)?),
        "export_journal_csv" => idempotent(core, command, &payload),
        name if MUTATIONS.contains(&name) => idempotent(core, command, &payload),
        _ => Err(AppError::new("unknown_command", "Comando desconhecido.")),
    }
}

fn idempotent(core: &Arc<Core>, command: &str, payload: &Value) -> AppResult<Value> {
    let request_id = payload.get("requestId").and_then(Value::as_str).ok_or_else(|| AppError::invalid("requestId ausente."))?.to_string();
    let project = payload.get("projectId").and_then(Value::as_str).map(String::from);
    let mut hashed = payload.clone();
    if let Some(map) = hashed.as_object_mut() {
        map.remove("requestId");
    }
    let input_hash = util::hash_json(&hashed);
    let result = core.once(&request_id, project.as_deref(), command, &input_hash, || mutate(core, command, payload));
    core.wake_queue();
    result
}

fn mutate(core: &Arc<Core>, command: &str, payload: &Value) -> AppResult<Value> {
    match command {
        "create_project" => out(projects::create(core, parse(payload)?)?),
        "rename_project" => out(projects::rename(core, parse(payload)?)?),
        "duplicate_project" => out(projects::duplicate(core, parse(payload)?)?),
        "update_project" => out(projects::update(core, parse(payload)?)?),
        "set_export_dir" => out(projects::set_export_dir(core, parse(payload)?)?),
        "create_asset" => out(assets::create(core, parse(payload)?)?),
        "rename_asset" => out(assets::rename(core, parse(payload)?)?),
        "import_asset" => out(assets::import(core, parse(payload)?)?),
        "inspect_source" => out(assets::inspect_source(core, parse(payload)?)?),
        "set_target" => out(assets::set_target(core, parse(payload)?)?),
        "attach_bytes" => out(assets::attach_bytes(core, parse(payload)?)?),
        "remove_attachment" => out(assets::remove_attachment(core, parse(payload)?)?),
        "submit_message" => out(chat::submit(core, parse(payload)?)?),
        "answer_clarification" => out(chat::answer(core, parse(payload)?)?),
        "configure_connector" => out(connectors::configure(core, parse(payload)?)?),
        "generate_concepts" => out(art::generate(core, parse(payload)?)?),
        "import_concept" => out(art::import_concept(core, parse(payload)?)?),
        "save_sketch" => out(art::save_sketch(core, parse(payload)?)?),
        "save_markup" => out(art::save_markup(core, parse(payload)?)?),
        "approve_concept" => out(art::approve_concept(core, parse(payload)?)?),
        "start_model" => out(modeling::start_model(core, parse(payload)?)?),
        "cancel_job" => out(modeling::cancel_job(core, parse(payload)?)?),
        "retry_job" => out(modeling::retry_job(core, parse(payload)?)?),
        "retry_work" => out(modeling::retry_work(core, parse(payload)?)?),
        "cancel_work" => out(modeling::cancel_work(core, parse(payload)?)?),
        "run_qa" => out(modeling::run_qa(core, parse(payload)?)?),
        "acknowledge_warning" => out(review::acknowledge(core, parse(payload)?)?),
        "request_changes" => out(review::request_changes(core, parse(payload)?)?),
        "reject_revision" => out(review::reject(core, parse(payload)?)?),
        "approve_revision" => out(review::approve(core, parse(payload)?)?),
        "restore_revision" => out(review::restore(core, parse(payload)?)?),
        "export_release" => out(crate::export::export_release(core, parse(payload)?)?),
        "retry_export" => out(crate::export::retry_export(core, parse(payload)?)?),
        "save_pilot_run" => out(pilot::save_run(core, parse(payload)?)?),
        "delete_pilot_run" => out(pilot::delete_run(core, parse(payload)?)?),
        "export_pilot_csv" => out(pilot::export_pilot_csv(core, parse(payload)?)?),
        "export_journal_csv" => out(pilot::export_journal_csv(core, parse(payload)?)?),
        _ => Err(AppError::new("unknown_command", "Comando desconhecido.")),
    }
}
