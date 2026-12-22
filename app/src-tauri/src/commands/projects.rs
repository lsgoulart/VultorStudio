//! Workspaces: criar, abrir, renomear, duplicar para teste e escolher pasta de exportação.

use super::dto::{PlannerSetting, ProjectDetail, ProjectSummary, RouteRef, Snapshot};
use super::{assets, snapshot};
use crate::core::Core;
use crate::domain::sheet;
use crate::error::{AppError, AppResult};
use crate::storage::{append_event, blobs};
use crate::util;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

pub const EXAMPLE_BLEND: &str = "estilingue_exemplo.blend";
const EXAMPLE_META: &str = "estilingue_exemplo.json";

fn default_settings() -> Value {
    json!({"planner": {"mode": "guided", "model": null}, "checkpoint": null, "renderSamples": 24, "renderSize": 640})
}

pub fn list(core: &Arc<Core>) -> AppResult<Vec<ProjectSummary>> {
    core.db.with(|c| {
        let mut stmt = c.prepare("SELECT id FROM projects ORDER BY COALESCE(opened_at, created_at) DESC, created_at DESC")?;
        let ids: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        ids.iter().map(|id| snapshot::project_summary(c, id)).collect()
    })
}

pub fn open(core: &Arc<Core>, project_id: &str) -> AppResult<Snapshot> {
    core.db.with(|c| {
        Core::require_project(c, project_id)?;
        c.execute("UPDATE projects SET opened_at = ?1 WHERE id = ?2", params![util::now(), project_id])?;
        Ok(())
    })?;
    snapshot::build(core, project_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    name: String,
    example: bool,
}

pub fn create(core: &Arc<Core>, input: CreateIn) -> AppResult<ProjectSummary> {
    let name = util::check_name("Nome do projeto", &input.name, 80)?;
    let fixture = core.paths.fixture(EXAMPLE_BLEND);
    if input.example && !fixture.is_file() {
        return Err(AppError::new("example_missing", "O exemplo incluído não foi encontrado na instalação.").with_action("Reinstale o VultorStudio."));
    }
    let id = util::new_id();
    std::fs::create_dir_all(core.paths.project_dir(&id))?;
    let events = core.db.tx(|tx| {
        let now = util::now();
        tx.execute("INSERT INTO projects (id, name, kind, settings, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)", params![id, name, if input.example { "example" } else { "normal" }, default_settings().to_string(), now])?;
        tx.execute("INSERT INTO threads (project_id, id, title, created_at) VALUES (?1, ?2, 'Gestor', ?3)", params![id, util::new_id(), now])?;
        Ok(vec![append_event(tx, &id, "project", &id, 0, "created", "")?])
    })?;
    core.emit(events);
    if input.example {
        let spec = assets::ImportSpec {
            name: "Estilingue de exemplo",
            family: "slingshot",
            origin: "example",
            origin_note: "Exemplo procedural incluído no VultorStudio. Cena de calibração sem personagem; uso livre para testes.",
            source_name: EXAMPLE_BLEND,
        };
        let (asset_id, _) = assets::import_blend(core, &id, &fixture, spec)?;
        // Alvo e apoio declarados pelo próprio exemplo. Só valem depois de conferidos contra a inspeção.
        let declared: Value = std::fs::read_to_string(core.paths.fixture(EXAMPLE_META)).ok().and_then(|t| serde_json::from_str(t.trim_start_matches('\u{feff}')).ok()).unwrap_or(Value::Null);
        let events = core.db.tx(|tx| {
            if let (Some(target), Some(anchor)) = (declared["target"].as_str(), declared["anchor"].as_str()) {
                tx.execute("UPDATE assets SET target_object = ?1, anchor = ?2 WHERE project_id = ?3 AND id = ?4", params![target, json!({"kind": "object", "name": anchor}).to_string(), id, asset_id])?;
            }
            let text = "Este projeto traz o estilingue procedural de exemplo em uma cena de calibração, com um manequim esquemático e um gabarito de mão no lugar do personagem. Estou inspecionando a cena. Experimente pedir: “@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão”. O apoio é um ponto de referência medido na cena: o encaixe na mão do personagem real não é verificado aqui.";
            let message = Core::manager_say(tx, &id, "status", text, &json!({"route": RouteRef::asset("modelagem", &asset_id)}), None, Some(&asset_id))?;
            Ok(vec![append_event(tx, &id, "message", &message, 0, "created", "")?])
        })?;
        core.emit(events);
    }
    core.db.with(|c| snapshot::project_summary(c, &id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenameIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    name: String,
    expected_revision: i64,
}

fn stale_project(c: &Connection, project_id: &str) -> AppError {
    match Core::require_project(c, project_id) {
        Ok(()) => AppError::conflict("O projeto mudou desde que esta tela foi carregada."),
        Err(e) => e,
    }
}

pub fn rename(core: &Arc<Core>, input: RenameIn) -> AppResult<ProjectSummary> {
    let name = util::check_name("Nome do projeto", &input.name, 80)?;
    let events = core.db.tx(|tx| {
        let changed = tx.execute("UPDATE projects SET name = ?1, lock_version = lock_version + 1, updated_at = ?2 WHERE id = ?3 AND lock_version = ?4", params![name, util::now(), input.project_id, input.expected_revision])?;
        if changed == 0 {
            return Err(stale_project(tx, &input.project_id));
        }
        Ok(vec![append_event(tx, &input.project_id, "project", &input.project_id, input.expected_revision + 1, "renamed", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::project_summary(c, &input.project_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    expected_revision: i64,
    style: String,
    exclusions: String,
    planner: PlannerSetting,
    checkpoint: Option<String>,
}

pub fn update(core: &Arc<Core>, input: UpdateIn) -> AppResult<ProjectDetail> {
    util::check_text("Estilo do projeto", &input.style, 600)?;
    util::check_text("Exclusões", &input.exclusions, 600)?;
    if input.planner.mode != "guided" && input.planner.mode != "ollama" {
        return Err(AppError::invalid("Modo do Gestor desconhecido."));
    }
    for (field, value) in [("Modelo", &input.planner.model), ("Checkpoint", &input.checkpoint)] {
        if let Some(text) = value {
            util::check_name(field, text, 200)?;
        }
    }
    if input.planner.mode == "ollama" && input.planner.model.is_none() {
        return Err(AppError::invalid("Escolha um modelo instalado no Ollama para usar o modo com linguagem local.").with_action("Teste o Ollama em Conectores e escolha um modelo."));
    }
    let events = core.db.tx(|tx| {
        let mut settings = Core::project_settings(tx, &input.project_id)?;
        settings["planner"] = serde_json::to_value(&input.planner)?;
        settings["checkpoint"] = json!(input.checkpoint);
        let changed = tx.execute(
            "UPDATE projects SET style = ?1, exclusions = ?2, settings = ?3, lock_version = lock_version + 1, updated_at = ?4 WHERE id = ?5 AND lock_version = ?6",
            params![input.style.trim(), input.exclusions.trim(), settings.to_string(), util::now(), input.project_id, input.expected_revision],
        )?;
        if changed == 0 {
            return Err(stale_project(tx, &input.project_id));
        }
        Ok(vec![append_event(tx, &input.project_id, "project", &input.project_id, input.expected_revision + 1, "updated", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::project_detail(c, &input.project_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportDirIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    selection_token: String,
}

pub fn set_export_dir(core: &Arc<Core>, input: ExportDirIn) -> AppResult<ProjectDetail> {
    core.db.with(|c| Core::require_project(c, &input.project_id))?;
    let path = core.take_selection(&input.selection_token, "export_dir")?;
    if !path.is_dir() {
        return Err(AppError::new("path_refused", "A pasta escolhida não existe mais.").with_action("Escolha outra pasta."));
    }
    let events = core.db.tx(|tx| {
        tx.execute("UPDATE projects SET export_dir = ?1, updated_at = ?2 WHERE id = ?3", params![path.to_string_lossy(), util::now(), input.project_id])?;
        Ok(vec![append_event(tx, &input.project_id, "project", &input.project_id, 0, "export_dir", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::project_detail(c, &input.project_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DuplicateIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    name: Option<String>,
}

/// Tabelas copiadas na duplicação, na ordem que respeita as chaves estrangeiras.
/// Fila, eventos e exportações não são copiados: pertencem à execução do projeto de origem.
const COPY_TABLES: [&str; 18] =
    ["blobs", "assets", "asset_heads", "threads", "messages", "drafts", "attachments", "concept_batches", "concepts", "sheets", "briefs", "works", "revisions", "qa_runs", "qa_checks", "decisions", "pilot_runs", "journal"];

fn copy_table(tx: &Connection, table: &str, from: &str, to: &str) -> AppResult<()> {
    let mut stmt = tx.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns: Vec<String> = stmt.query_map([], |r| r.get::<_, String>(1))?.collect::<Result<_, _>>()?;
    let skip_id = table == "journal";
    let list = columns.iter().filter(|c| c.as_str() != "project_id" && !(skip_id && c.as_str() == "id")).cloned().collect::<Vec<_>>().join(", ");
    tx.execute(&format!("INSERT INTO {table} (project_id, {list}) SELECT ?1, {list} FROM {table} WHERE project_id = ?2"), [to, from])?;
    Ok(())
}

/// Cópia isolada para testes: mesmos dados e arquivos, outro projeto. Nada é compartilhado com a origem.
pub fn duplicate(core: &Arc<Core>, input: DuplicateIn) -> AppResult<ProjectSummary> {
    let source = &input.project_id;
    let (source_name, busy, digests) = core.db.with(|c| {
        let name: Option<String> = c.query_row("SELECT name FROM projects WHERE id = ?1", [source], |r| r.get(0)).optional()?;
        let name = name.ok_or_else(|| AppError::not_found("Projeto"))?;
        let busy: i64 = c.query_row("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND status IN ('queued', 'running')", [source], |r| r.get(0))?;
        let mut stmt = c.prepare("SELECT digest FROM blobs WHERE project_id = ?1")?;
        let digests: Vec<String> = stmt.query_map([source], |r| r.get(0))?.collect::<Result<_, _>>()?;
        Ok((name, busy, digests))
    })?;
    if busy > 0 {
        return Err(AppError::new("project_busy", "Há tarefas em andamento neste projeto.").with_action("Espere terminarem ou cancele antes de duplicar."));
    }
    let name = match &input.name {
        Some(text) => util::check_name("Nome do projeto", text, 80)?,
        None => util::check_name("Nome do projeto", &format!("{} (cópia de teste)", source_name.chars().take(60).collect::<String>()), 80)?,
    };
    let target = util::new_id();
    for digest in &digests {
        blobs::verify(&core.paths, &core.db, source, digest)?;
        let from = blobs::path_of(&core.paths, source, digest)?;
        let to = blobs::path_of(&core.paths, &target, digest)?;
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(&from, &to)?;
        let (copied, _) = util::sha256_file(&to)?;
        if &copied != digest {
            return Err(AppError::new("io_error", "A cópia de um arquivo do projeto não conferiu com o original.").retry());
        }
    }
    let events = core.db.tx(|tx| {
        let now = util::now();
        tx.execute(
            "INSERT INTO projects (id, name, kind, style, exclusions, settings, created_at, updated_at) SELECT ?1, ?2, 'test_copy', style, exclusions, settings, ?3, ?3 FROM projects WHERE id = ?4",
            params![target, name, now, source],
        )?;
        for table in COPY_TABLES {
            copy_table(tx, table, source, &target)?;
        }
        tx.execute("UPDATE concepts SET job_id = NULL WHERE project_id = ?1", [&target])?;
        tx.execute("UPDATE qa_runs SET job_id = NULL WHERE project_id = ?1", [&target])?;
        // O hash do pacote aprovado cobre o projeto. Só um registro íntegro na origem ganha hash novo na cópia.
        let mut stmt = tx.prepare("SELECT id, asset_id, revision, concept_id, image_digest, payload, author, package_hash FROM sheets WHERE project_id = ?1 AND package_hash IS NOT NULL")?;
        #[allow(clippy::type_complexity)]
        let sheets: Vec<(String, String, i64, String, String, String, String, String)> =
            stmt.query_map([&target], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)))?.collect::<Result<_, _>>()?;
        drop(stmt);
        for (id, asset_id, revision, concept_id, image, payload, author, stored) in sheets {
            let payload: Value = serde_json::from_str(&payload)?;
            let original = sheet::package_hash(&sheet::package_record(source, &asset_id, &id, revision, &concept_id, &image, &payload, &author));
            if original == stored {
                let fresh = sheet::package_hash(&sheet::package_record(&target, &asset_id, &id, revision, &concept_id, &image, &payload, &author));
                tx.execute("UPDATE sheets SET package_hash = ?1 WHERE project_id = ?2 AND id = ?3", params![fresh, target, id])?;
            }
        }
        Ok(vec![append_event(tx, &target, "project", &target, 0, "created", "cópia de teste")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::project_summary(c, &target))
}
