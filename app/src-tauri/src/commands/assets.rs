//! Peças do projeto: criar, importar .blend sem tocar no original, inspecionar, fixar alvo e apoio, anexos.

use super::dto::{AssetView, AttachmentView};
use super::{check_id, snapshot};
use crate::core::Core;
use crate::domain::AnchorRef;
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::providers::comfy;
use crate::storage::{append_event, blobs};
use crate::{store, util};
use base64::Engine;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::sync::Arc;

pub const MAX_BLEND_BYTES: u64 = 1 << 30;
const MAX_PENDING_ATTACHMENTS: i64 = 8;

pub struct ImportSpec<'a> {
    pub name: &'a str,
    pub family: &'a str,
    pub origin: &'a str,
    pub origin_note: &'a str,
    pub source_name: &'a str,
}

/// Nome de arquivo vindo de fora: só para exibir. Nunca vira caminho.
pub fn display_name(raw: &str, fallback: &str) -> String {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last.chars().filter(|c| !c.is_control()).take(120).collect();
    let clean = clean.trim().to_string();
    if clean.is_empty() { fallback.to_string() } else { clean }
}

pub fn decode_base64(data: &str, max_bytes: u64) -> AppResult<Vec<u8>> {
    if data.len() as u64 > max_bytes / 3 * 4 + 8 {
        return Err(AppError::new("file_too_large", "O arquivo passa do limite aceito.").with_action("Use um arquivo menor. O rascunho foi preservado."));
    }
    base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| AppError::invalid("Conteúdo do arquivo inválido."))
}

fn looks_like_blend(path: &Path) -> bool {
    let mut head = [0u8; 12];
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    let Ok(n) = file.read(&mut head) else { return false };
    let head = &head[..n];
    // .blend puro, ou compactado por zstd (Blender 3+) ou gzip (anteriores).
    head.starts_with(b"BLENDER") || head.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) || head.starts_with(&[0x1F, 0x8B])
}

/// Digest do .blend que vale hoje para a peça: versão aprovada atual, ou a fonte importada.
pub fn current_blend(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<Option<String>> {
    let head = store::head(c, project_id, asset_id)?;
    Ok(match &head.approved_revision_id {
        Some(rev) => store::revision(c, project_id, rev)?.blend_digest,
        None => store::asset(c, project_id, asset_id)?.source_digest,
    })
}

/// Enfileira a inspeção da cena atual da peça, se ainda não houver uma em andamento.
pub fn enqueue_inspect(tx: &Connection, project_id: &str, asset_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<Option<String>> {
    let Some(digest) = current_blend(tx, project_id, asset_id)? else { return Ok(None) };
    let existing: Option<String> = tx
        .query_row("SELECT id FROM jobs WHERE project_id = ?1 AND asset_id = ?2 AND kind = 'inspect' AND status IN ('queued', 'running') AND json_extract(input, '$.digest') = ?3", params![project_id, asset_id, digest], |r| r.get(0))
        .optional()?;
    if existing.is_some() {
        return Ok(existing);
    }
    tx.execute("UPDATE assets SET inspection_state = 'pending', updated_at = ?1 WHERE project_id = ?2 AND id = ?3", params![util::now(), project_id, asset_id])?;
    let job = Core::enqueue_job(tx, project_id, None, Some(asset_id), "inspect", 1, &json!({"digest": digest}), &[])?;
    events.push(append_event(tx, project_id, "job", &job, 1, "queued", "inspect")?);
    events.push(append_event(tx, project_id, "asset", asset_id, 0, "pending", "inspeção")?);
    Ok(Some(job))
}

/// Copia um .blend para o projeto e cria a peça com a versão de base. O arquivo de origem só é lido.
pub fn import_blend(core: &Arc<Core>, project_id: &str, source: &Path, spec: ImportSpec<'_>) -> AppResult<(String, String)> {
    let is_blend = source.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("blend"));
    if !source.is_file() || !is_blend || !looks_like_blend(source) {
        return Err(AppError::new("not_blend", "O arquivo escolhido não é um .blend válido.").with_action("Escolha um arquivo .blend salvo pelo Blender."));
    }
    let name = util::check_name("Nome da peça", spec.name, 80)?;
    util::check_text("Origem e direitos", spec.origin_note, 600)?;
    let blob = blobs::put_file(&core.paths, &core.db, project_id, "source_blend", source, MAX_BLEND_BYTES)?;
    let asset_id = util::new_id();
    let revision_id = util::new_id();
    let (events, job) = core.db.tx(|tx| {
        let now = util::now();
        let mut events = Vec::new();
        tx.execute(
            "INSERT INTO assets (project_id, id, name, family, origin, origin_note, source_digest, source_name, inspection_state, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'none', ?9, ?9)",
            params![project_id, asset_id, name, spec.family, spec.origin, spec.origin_note.trim(), blob.digest, display_name(spec.source_name, "cena.blend"), now],
        )?;
        tx.execute(
            "INSERT INTO revisions (project_id, id, asset_id, version, kind, baseline, state, blend_digest, note, created_at, updated_at, approved_at) VALUES (?1, ?2, ?3, 1, 'baseline', 1, 'approved', ?4, 'Versão de base importada', ?5, ?5, ?5)",
            params![project_id, revision_id, asset_id, blob.digest, now],
        )?;
        tx.execute(
            "INSERT INTO asset_heads (project_id, asset_id, approved_revision_id, version_counter, lock_version, updated_at) VALUES (?1, ?2, ?3, 1, 0, ?4)",
            params![project_id, asset_id, revision_id, now],
        )?;
        events.push(append_event(tx, project_id, "asset", &asset_id, 0, "created", "")?);
        let inspect = enqueue_inspect(tx, project_id, &asset_id, &mut events)?.ok_or_else(|| AppError::internal("importação", "peça sem cena"))?;
        let render = Core::enqueue_job(tx, project_id, None, Some(&asset_id), "render", 1, &json!({"revisionId": revision_id, "mode": "baseline"}), std::slice::from_ref(&inspect))?;
        events.push(append_event(tx, project_id, "job", &render, 1, "queued", "render")?);
        Core::journal(tx, project_id, None, None, "importação", 1, "cópia registrada", None, "", &format!("sha256 {}", blob.digest))?;
        Ok((events, inspect))
    })?;
    core.emit(events);
    core.wake_queue();
    Ok((asset_id, job))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    name: String,
    family: String,
}

/// Cria a peça vazia na transação corrente. Devolve o ID.
pub fn insert_asset(tx: &Connection, project_id: &str, name: &str, family: &str, events: &mut Vec<ChangeEvent>) -> AppResult<String> {
    let name = util::check_name("Nome da peça", name, 80)?;
    if family != "slingshot" && family != "generic" {
        return Err(AppError::invalid("Família de peça desconhecida."));
    }
    let id = util::new_id();
    let now = util::now();
    tx.execute("INSERT INTO assets (project_id, id, name, family, origin, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'created', ?5, ?5)", params![project_id, id, name, family, now])?;
    tx.execute("INSERT INTO asset_heads (project_id, asset_id, version_counter, lock_version, updated_at) VALUES (?1, ?2, 0, 0, ?3)", params![project_id, id, now])?;
    events.push(append_event(tx, project_id, "asset", &id, 0, "created", "")?);
    Ok(id)
}

pub fn create(core: &Arc<Core>, input: CreateIn) -> AppResult<AssetView> {
    let (id, events) = core.db.tx(|tx| {
        Core::require_project(tx, &input.project_id)?;
        let mut events = Vec::new();
        let id = insert_asset(tx, &input.project_id, &input.name, &input.family, &mut events)?;
        Ok((id, events))
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::asset_view_by_id(c, &input.project_id, &id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenameIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    name: String,
}

pub fn rename(core: &Arc<Core>, input: RenameIn) -> AppResult<AssetView> {
    check_id("Peça", &input.asset_id)?;
    let name = util::check_name("Nome da peça", &input.name, 80)?;
    let events = core.db.tx(|tx| {
        let changed = tx.execute("UPDATE assets SET name = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4", params![name, util::now(), input.project_id, input.asset_id])?;
        if changed == 0 {
            return Err(AppError::not_found("Peça"));
        }
        Ok(vec![append_event(tx, &input.project_id, "asset", &input.asset_id, 0, "renamed", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::asset_view_by_id(c, &input.project_id, &input.asset_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    selection_token: String,
    name: Option<String>,
    origin_note: String,
}

pub fn import(core: &Arc<Core>, input: ImportIn) -> AppResult<Value> {
    core.db.with(|c| Core::require_project(c, &input.project_id))?;
    let path = core.take_selection(&input.selection_token, "blend")?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("cena.blend").to_string();
    let stem = path.file_stem().and_then(|n| n.to_str()).unwrap_or("Peça importada").to_string();
    let name = input.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or(stem);
    let spec = ImportSpec { name: &name, family: "generic", origin: "imported", origin_note: &input.origin_note, source_name: &file_name };
    let (asset_id, job_id) = import_blend(core, &input.project_id, &path, spec)?;
    Ok(json!({"assetId": asset_id, "jobId": job_id}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InspectIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
}

pub fn inspect_source(core: &Arc<Core>, input: InspectIn) -> AppResult<Value> {
    check_id("Peça", &input.asset_id)?;
    let (job, events) = core.db.tx(|tx| {
        store::asset(tx, &input.project_id, &input.asset_id)?;
        let mut events = Vec::new();
        let job = enqueue_inspect(tx, &input.project_id, &input.asset_id, &mut events)?;
        Ok((job, events))
    })?;
    core.emit(events);
    let job = job.ok_or_else(|| AppError::new("no_scene", "Esta peça ainda não tem cena 3D para inspecionar.").with_action("Importe um .blend ou conclua a criação em Modelagem."))?;
    Ok(json!({"jobId": job}))
}

/// Confere alvo e apoio contra a inspeção guardada. Nome de objeto é dado: só vale se existir na cena.
pub fn check_target(asset: &store::AssetRow, target: &str, anchor: &AnchorRef) -> AppResult<()> {
    let inspection = asset
        .inspection
        .as_ref()
        .filter(|_| asset.inspection_state == "ready")
        .ok_or_else(|| AppError::new("inspection_required", "A cena desta peça ainda não foi inspecionada.").with_action("Aguarde a inspeção terminar ou repita em Modelagem."))?;
    let object = store::inspected_object(inspection, target).ok_or_else(|| AppError::new("target_unknown", "O objeto escolhido não existe nesta cena."))?;
    if object["editable"].as_bool() != Some(true) {
        let reasons: Vec<String> = object["reasons"].as_array().map(|l| l.iter().filter_map(|r| r["message"].as_str()).map(String::from).collect()).unwrap_or_default();
        return Err(AppError::new("target_ineligible", format!("“{}” está fora do escopo de edição desta versão. {}", crate::providers::sanitize(target, 80), reasons.join(" ")))
            .with_action("Escolha um prop rígido separado. O arquivo original não foi alterado."));
    }
    if !anchor.is_finite() {
        return Err(AppError::invalid("Apoio inválido."));
    }
    if let AnchorRef::Object { name } = anchor {
        let known = inspection["anchors"].as_array().is_some_and(|l| l.iter().any(|a| a["name"].as_str() == Some(name))) || store::inspected_object(inspection, name).is_some();
        if !known {
            return Err(AppError::new("anchor_unknown", "O apoio escolhido não existe nesta cena."));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    target: String,
    anchor: AnchorRef,
}

pub fn set_target(core: &Arc<Core>, input: TargetIn) -> AppResult<AssetView> {
    check_id("Peça", &input.asset_id)?;
    util::check_text("Alvo", &input.target, 128)?;
    let events = core.db.tx(|tx| {
        let asset = store::asset(tx, &input.project_id, &input.asset_id)?;
        check_target(&asset, &input.target, &input.anchor)?;
        tx.execute("UPDATE assets SET target_object = ?1, anchor = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5", params![input.target, serde_json::to_string(&input.anchor)?, util::now(), input.project_id, input.asset_id])?;
        Ok(vec![append_event(tx, &input.project_id, "asset", &input.asset_id, 0, "target", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::asset_view_by_id(c, &input.project_id, &input.asset_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    name: String,
    #[serde(rename = "mime")]
    _mime: String,
    data_base64: String,
}

pub fn attach_bytes(core: &Arc<Core>, input: AttachIn) -> AppResult<AttachmentView> {
    let (thread, pending) = core.db.with(|c| {
        let thread = Core::thread_id(c, &input.project_id)?;
        let pending: i64 = c.query_row("SELECT COUNT(*) FROM attachments WHERE project_id = ?1 AND message_id IS NULL", [&input.project_id], |r| r.get(0))?;
        Ok((thread, pending))
    })?;
    if pending >= MAX_PENDING_ATTACHMENTS {
        return Err(AppError::new("too_many_attachments", "O limite é de 8 anexos por mensagem.").with_action("Remova um anexo ou envie a mensagem. O rascunho foi preservado."));
    }
    let bytes = decode_base64(&input.data_base64, comfy::MAX_IMAGE_BYTES)?;
    // O tipo vem do conteúdo decodificado, nunca do nome nem do tipo declarado.
    let info = comfy::validate_image(&bytes)?;
    let blob = blobs::put_bytes(&core.paths, &core.db, &input.project_id, "attachment", &bytes)?;
    let id = util::new_id();
    let events = core.db.tx(|tx| {
        tx.execute(
            "INSERT INTO attachments (project_id, id, thread_id, name, digest, mime, bytes, width, height, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![input.project_id, id, thread, display_name(&input.name, "imagem"), blob.digest, info.mime, blob.bytes as i64, info.width, info.height, util::now()],
        )?;
        Ok(vec![append_event(tx, &input.project_id, "attachment", &id, 0, "created", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::attachment_view(c, &input.project_id, &id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveAttachmentIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    attachment_id: String,
}

pub fn remove_attachment(core: &Arc<Core>, input: RemoveAttachmentIn) -> AppResult<Value> {
    check_id("Anexo", &input.attachment_id)?;
    let (removed, events) = core.db.tx(|tx| {
        // Só anexos ainda não enviados saem. O que já foi enviado faz parte do histórico.
        let removed = tx.execute("DELETE FROM attachments WHERE project_id = ?1 AND id = ?2 AND message_id IS NULL", params![input.project_id, input.attachment_id])?;
        let events = if removed > 0 { vec![append_event(tx, &input.project_id, "attachment", &input.attachment_id, 0, "removed", "")?] } else { Vec::new() };
        Ok((removed > 0, events))
    })?;
    core.emit(events);
    Ok(json!({"removed": removed}))
}
