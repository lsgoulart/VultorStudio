//! Direção de Arte: geração real por ComfyUI local, importação, esboço geométrico, ficha de marcação
//! e aprovação do conceito. Nenhuma imagem é inventada aqui: sem servidor, a peça segue por importação ou esboço.

use super::dto::{ConceptView, RouteRef, SheetView};
use super::{assets, check_id, connectors, modeling, review, snapshot};
use crate::core::Core;
use crate::domain::sheet::{self, MATERIAL_KEYS, SheetPayload};
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::jobs::JobRow;
use crate::providers::comfy::{self, Comfy};
use crate::providers::{self, sanitize};
use crate::storage::{append_event, blobs};
use crate::store::{self, HeadRow, SheetRow};
use crate::util;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

pub const DEFAULT_SIDE: u32 = 512;
const STEPS: u32 = 20;
const CFG: f64 = 7.0;
const MAX_SKETCH_SIDE: u32 = 2048;

// ───────────────────────── Trabalho de arte da peça ─────────────────────────

fn concept_work_id(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<Option<String>> {
    Ok(c.query_row("SELECT id FROM works WHERE project_id = ?1 AND intent_key = ?2", params![project_id, format!("concept:{asset_id}")], |r| r.get(0)).optional()?)
}

fn asset_name(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<String> {
    c.query_row("SELECT name FROM assets WHERE project_id = ?1 AND id = ?2", [project_id, asset_id], |r| r.get(0)).optional()?.ok_or_else(|| AppError::not_found("Peça"))
}

fn insert_concept_work(c: &Connection, project_id: &str, asset_id: &str, state: &str, reason: Option<&str>, events: &mut Vec<ChangeEvent>) -> AppResult<String> {
    let id = util::new_id();
    let name = asset_name(c, project_id, asset_id)?;
    c.execute(
        "INSERT INTO works (project_id, id, asset_id, kind, state, intent_key, title, block_reason, attempts, corrections, created_at, updated_at) VALUES (?1, ?2, ?3, 'concept', ?4, ?5, ?6, ?7, 0, 0, ?8, ?8)",
        params![project_id, id, asset_id, state, format!("concept:{asset_id}"), format!("Conceito de “{name}”"), reason, util::now()],
    )?;
    events.push(append_event(c, project_id, "work", &id, 0, state, "")?);
    Ok(id)
}

/// Recalcula o estado do trabalho de arte a partir dos conceitos, das fichas e do que impede a geração.
/// Lê e grava só pela conexão recebida: roda dentro das transações da fila.
fn sync_concept_work(c: &Connection, project_id: &str, asset_id: &str, blocked: Option<&str>, events: &mut Vec<ChangeEvent>) -> AppResult<Option<String>> {
    let (active, ready, total): (i64, i64, i64) =
        c.query_row("SELECT COALESCE(SUM(state IN ('queued', 'generating')), 0), COALESCE(SUM(state = 'ready'), 0), COUNT(*) FROM concepts WHERE project_id = ?1 AND asset_id = ?2", [project_id, asset_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    let drafts: i64 = c.query_row("SELECT COUNT(*) FROM sheets WHERE project_id = ?1 AND asset_id = ?2 AND state = 'draft'", [project_id, asset_id], |r| r.get(0))?;
    let head = store::head(c, project_id, asset_id)?;
    let existing = concept_work_id(c, project_id, asset_id)?;
    let (state, reason): (&str, Option<String>) = if active > 0 {
        ("running", None)
    } else if drafts > 0 {
        ("in_review", None)
    } else if head.active_sheet_id.is_some() {
        ("approved", None)
    } else if ready > 0 {
        ("in_review", None)
    } else if let Some(why) = blocked {
        ("blocked", Some(why.to_string()))
    } else if total > 0 && c.query_row("SELECT state FROM concepts WHERE project_id = ?1 AND asset_id = ?2 ORDER BY updated_at DESC, rowid DESC LIMIT 1", [project_id, asset_id], |r| r.get::<_, String>(0))? == "cancelled" {
        // O diretor parou a geração: é uma decisão dele, não uma falha técnica.
        ("cancelled", Some("Você parou a geração. Nenhuma imagem ficou pronta.".to_string()))
    } else if total > 0 {
        let last: Option<String> = c.query_row("SELECT error FROM concepts WHERE project_id = ?1 AND asset_id = ?2 AND error IS NOT NULL ORDER BY updated_at DESC, rowid DESC LIMIT 1", [project_id, asset_id], |r| r.get(0)).optional()?;
        let why = last.and_then(|t| serde_json::from_str::<AppError>(&t).ok()).map(|e| e.message).unwrap_or_else(|| "As imagens não foram concluídas.".into());
        ("failed", Some(format!("Nenhuma imagem ficou pronta. {why}")))
    } else {
        // Sem conceito e sem impedimento novo: o que estava registrado continua valendo.
        return Ok(existing);
    };
    match existing {
        Some(id) => {
            let changed = c.execute(
                "UPDATE works SET state = ?1, block_reason = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5 AND (state <> ?1 OR COALESCE(block_reason, '') <> COALESCE(?2, ''))",
                params![state, reason, util::now(), project_id, id],
            )?;
            if changed > 0 {
                events.push(append_event(c, project_id, "work", &id, 0, state, "")?);
            }
            Ok(Some(id))
        }
        None => Ok(Some(insert_concept_work(c, project_id, asset_id, state, reason.as_deref(), events)?)),
    }
}

pub fn refresh_concept_work(c: &Connection, project_id: &str, asset_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    sync_concept_work(c, project_id, asset_id, None, events).map(|_| ())
}

fn set_announced(c: &Connection, project_id: &str, batch_id: &str, announced: bool) -> AppResult<Value> {
    let text: Option<String> = c.query_row("SELECT params FROM concept_batches WHERE project_id = ?1 AND id = ?2", [project_id, batch_id], |r| r.get(0)).optional()?;
    let mut meta: Value = text.and_then(|t| serde_json::from_str(&t).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}));
    let before = meta.clone();
    meta["announced"] = json!(announced);
    c.execute("UPDATE concept_batches SET params = ?1 WHERE project_id = ?2 AND id = ?3", params![meta.to_string(), project_id, batch_id])?;
    Ok(before)
}

/// Quando o lote inteiro termina, o Gestor avisa uma vez o que ficou pronto e o que falhou.
pub fn announce_batch(c: &Connection, project_id: &str, asset_id: &str, concept_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    let batch: Option<String> = c.query_row("SELECT batch_id FROM concepts WHERE project_id = ?1 AND id = ?2", [project_id, concept_id], |r| r.get::<_, Option<String>>(0)).optional()?.flatten();
    let Some(batch_id) = batch else { return Ok(()) };
    let mut stmt = c.prepare("SELECT state, error FROM concepts WHERE project_id = ?1 AND batch_id = ?2 ORDER BY variant_index")?;
    let rows: Vec<(String, Option<String>)> = stmt.query_map([project_id, batch_id.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    drop(stmt);
    if rows.is_empty() || rows.iter().any(|(state, _)| matches!(state.as_str(), "queued" | "generating")) {
        return Ok(());
    }
    if set_announced(c, project_id, &batch_id, true)?["announced"].as_bool() == Some(true) {
        return Ok(());
    }
    let total = rows.len();
    let ready = rows.iter().filter(|(state, _)| state == "ready").count();
    let cancelled = rows.iter().filter(|(state, _)| state == "cancelled").count();
    if ready == 0 && cancelled == total {
        // O diretor parou tudo: não há novidade para anunciar.
        return Ok(());
    }
    let name = asset_name(c, project_id, asset_id)?;
    let failure = rows.iter().filter(|(state, _)| state != "ready" && state != "cancelled").filter_map(|(_, error)| error.as_ref()).filter_map(|t| serde_json::from_str::<AppError>(t).ok()).next();
    let why = failure.map(|e| format!("{} {}", e.message, e.action.unwrap_or_default()).trim().to_string()).unwrap_or_else(|| "A geração foi parada.".into());
    let (kind, text) = if ready == total {
        let done = if total == 1 { "a opção pedida".to_string() } else { format!("as {total} opções") };
        ("status", format!("@Iris terminou {done} de “{name}”. Abra a Arte para ampliar, comparar, escolher uma e marcar silhueta, empunhadura e cores."))
    } else if ready > 0 {
        ("status", format!("@Iris terminou com {ready} de {total} opções de “{name}” prontas. O restante não foi concluído: {why} Você pode repetir só o que faltou ou seguir com as prontas em Arte."))
    } else {
        let none = if total == 1 { format!("A imagem de “{name}” não ficou pronta") } else { format!("Nenhuma das {total} imagens de “{name}” ficou pronta") };
        ("error", format!("{none}: {why} Em Arte você pode repetir, importar uma referência ou usar o esboço geométrico."))
    };
    let work = concept_work_id(c, project_id, asset_id)?;
    let message = Core::manager_say(c, project_id, kind, &text, &json!({"route": RouteRef::asset("arte", asset_id)}), work.as_deref(), Some(asset_id))?;
    events.push(append_event(c, project_id, "message", &message, 0, "created", "")?);
    Ok(())
}

// ───────────────────────── Geração ─────────────────────────

pub struct GenRequest<'a> {
    pub project_id: &'a str,
    pub asset_id: &'a str,
    pub prompt: &'a str,
    pub negative: &'a str,
    pub count: u32,
    pub seed: Option<&'a str>,
    /// Largura e altura. Sem valor, o tamanho nativo provável do checkpoint.
    pub size: Option<(u32, u32)>,
    pub parent_concept_id: Option<&'a str>,
}

#[derive(Debug)]
pub struct Generated {
    pub batch_id: String,
    pub concept_ids: Vec<String>,
    pub job_ids: Vec<String>,
    pub work_id: String,
    pub checkpoint: String,
    pub prompt_effective: String,
    pub negative: String,
}

fn random_seed() -> u64 {
    let b = *uuid::Uuid::new_v4().as_bytes();
    u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], 0, 0])
}

fn new_prefix() -> String {
    format!("VultorStudio_{}", uuid::Uuid::new_v4().simple())
}

fn join_parts(parts: &[&str]) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in parts.iter().map(|p| p.trim().trim_end_matches(['.', ',', ';']).trim()) {
        if !part.is_empty() && !out.contains(&part) {
            out.push(part);
        }
    }
    out.join(", ")
}

/// Registra o que impede a geração no trabalho de arte da peça, para o mapa e as decisões pendentes.
fn block(core: &Arc<Core>, project_id: &str, asset_id: &str, error: &AppError) {
    let reason = format!("{} {}", error.message, error.action.clone().unwrap_or_default());
    let result = core.db.tx(|tx| {
        let mut events = Vec::new();
        sync_concept_work(tx, project_id, asset_id, Some(reason.trim()), &mut events)?;
        Ok(events)
    });
    if let Ok(events) = result {
        core.emit(events);
    }
}

/// Valida o pedido, sonda o ComfyUI de verdade e enfileira uma imagem por variante.
/// Com o servidor fora ou sem checkpoint definido, devolve o erro e deixa o impedimento registrado.
pub fn start_generation(core: &Arc<Core>, req: &GenRequest<'_>) -> AppResult<Generated> {
    util::check_text("Prompt", req.prompt, 2000)?;
    util::check_text("Prompt negativo", req.negative, 1000)?;
    if req.prompt.trim().is_empty() {
        return Err(AppError::invalid("Descreva a peça antes de gerar."));
    }
    if !(1..=4).contains(&req.count) {
        return Err(AppError::invalid("A quantidade precisa ficar entre 1 e 4 imagens."));
    }
    let side_ok = |v: u32| (256..=2048).contains(&v) && v.is_multiple_of(8);
    if req.size.is_some_and(|(w, h)| !side_ok(w) || !side_ok(h)) {
        return Err(AppError::invalid("Largura e altura precisam ser múltiplos de 8 entre 256 e 2048 px."));
    }
    let fixed_seed = match req.seed.map(str::trim).filter(|s| !s.is_empty()) {
        Some(text) => Some(text.parse::<u64>().ok().filter(|_| text.len() <= 20).ok_or_else(|| AppError::invalid("A semente precisa ser um número inteiro sem sinal."))?),
        None => None,
    };
    let project = req.project_id;
    let (style, exclusions, project_checkpoint, config) = core.db.with(|c| {
        store::asset(c, project, req.asset_id)?;
        if let Some(parent) = req.parent_concept_id
            && store::concept(c, project, parent)?.asset_id != req.asset_id
        {
            return Err(AppError::not_found("Conceito"));
        }
        let (style, exclusions): (String, String) = c.query_row("SELECT style, exclusions FROM projects WHERE id = ?1", [project], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let settings = Core::project_settings(c, project)?;
        let config: Option<String> = c.query_row("SELECT config FROM connectors WHERE kind = 'comfyui'", [], |r| r.get(0)).optional()?;
        let config: Value = config.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}));
        Ok((style, exclusions, settings.get("checkpoint").and_then(Value::as_str).map(String::from), config))
    })?;
    let base = config.get("baseUrl").and_then(Value::as_str).unwrap_or(providers::COMFY_DEFAULT).to_string();

    // Chamada real ao servidor local, sem segurar o banco.
    let probe = match Comfy::new(&base).and_then(|c| c.probe()) {
        Ok(probe) => probe,
        Err(error) => {
            block(core, project, req.asset_id, &error);
            return Err(error);
        }
    };
    let checkpoint = match connectors::resolve_checkpoint(project_checkpoint.as_deref(), &config, core.env.checkpoint.as_deref(), &probe.checkpoints) {
        Ok(name) => name,
        Err(error) => {
            block(core, project, req.asset_id, &error);
            return Err(error);
        }
    };
    // Modelos da família XL trabalham em 1024 px; os demais, em 512 px.
    let native = if checkpoint.to_lowercase().contains("xl") { 1024 } else { DEFAULT_SIDE };
    let (width, height) = req.size.unwrap_or((native, native));
    let pick = |list: &[String], wanted: &str| if list.is_empty() || list.iter().any(|s| s == wanted) { wanted.to_string() } else { list[0].clone() };
    let sampler = pick(&probe.samplers, "euler");
    let scheduler = pick(&probe.schedulers, "normal");

    let prompt_original = req.prompt.trim().to_string();
    let prompt_effective = join_parts(&[&prompt_original, &style]);
    let negative = join_parts(&[req.negative, &exclusions]);
    let mut seeds: Vec<u64> = Vec::new();
    for i in 0..req.count as u64 {
        let seed = match fixed_seed {
            Some(seed) => seed.wrapping_add(i),
            None => loop {
                let candidate = random_seed();
                if !seeds.contains(&candidate) {
                    break candidate;
                }
            },
        };
        seeds.push(seed);
    }

    let (made, events) = core.db.tx(|tx| {
        let mut events = Vec::new();
        store::asset(tx, project, req.asset_id)?;
        let work_id = match concept_work_id(tx, project, req.asset_id)? {
            Some(id) => id,
            None => insert_concept_work(tx, project, req.asset_id, "running", None, &mut events)?,
        };
        let batch_id = util::new_id();
        let now = util::now();
        let meta = json!({
            "width": width, "height": height, "steps": STEPS, "cfg": CFG, "sampler": sampler, "scheduler": scheduler, "checkpoint": checkpoint,
            "seedFixed": fixed_seed.is_some(), "comfyVersion": probe.version, "exclusions": exclusions.trim(), "style": style.trim(), "negativeOriginal": req.negative.trim(),
        });
        tx.execute(
            "INSERT INTO concept_batches (project_id, id, asset_id, prompt_original, prompt_effective, negative, params, provider, count, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'comfyui', ?8, ?9)",
            params![project, batch_id, req.asset_id, prompt_original, prompt_effective, negative, meta.to_string(), req.count, now],
        )?;
        let mut concept_ids = Vec::new();
        let mut job_ids = Vec::new();
        for (index, seed) in seeds.iter().enumerate() {
            let concept_id = util::new_id();
            tx.execute(
                "INSERT INTO concepts (project_id, id, asset_id, batch_id, variant_index, origin, state, seed, parent_concept_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'comfyui', 'queued', ?6, ?7, ?8, ?8)",
                params![project, concept_id, req.asset_id, batch_id, index as i64, seed.to_string(), req.parent_concept_id, now],
            )?;
            let input = json!({
                "conceptId": concept_id, "base": base, "checkpoint": checkpoint, "positive": prompt_effective, "negative": negative, "seed": seed.to_string(),
                "width": width, "height": height, "steps": STEPS, "cfg": CFG, "sampler": sampler, "scheduler": scheduler, "prefix": new_prefix(), "comfyVersion": probe.version,
            });
            // Sem dependência entre as variantes: a falha de uma não cancela as outras.
            let job = Core::enqueue_job(tx, project, Some(&work_id), Some(req.asset_id), "concept", 1, &input, &[])?;
            tx.execute("UPDATE concepts SET job_id = ?1 WHERE project_id = ?2 AND id = ?3", params![job, project, concept_id])?;
            events.push(append_event(tx, project, "concept", &concept_id, 0, "queued", "")?);
            events.push(append_event(tx, project, "job", &job, 1, "queued", "concept")?);
            concept_ids.push(concept_id);
            job_ids.push(job);
        }
        sync_concept_work(tx, project, req.asset_id, None, &mut events)?;
        Core::journal(tx, project, Some(&work_id), None, "arte", 1, "lote enfileirado", None, "", &format!("{} imagem(ns), checkpoint {}", req.count, sanitize(&checkpoint, 120)))?;
        Ok((Generated { batch_id, concept_ids, job_ids, work_id, checkpoint: checkpoint.clone(), prompt_effective: prompt_effective.clone(), negative: negative.clone() }, events))
    })?;
    core.emit(events);
    core.wake_queue();
    Ok(made)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerateIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    prompt: String,
    negative: String,
    count: u32,
    seed: Option<String>,
    width: u32,
    height: u32,
    parent_concept_id: Option<String>,
}

pub fn generate(core: &Arc<Core>, input: GenerateIn) -> AppResult<Value> {
    check_id("Peça", &input.asset_id)?;
    if let Some(parent) = &input.parent_concept_id {
        check_id("Conceito", parent)?;
    }
    let made = start_generation(
        core,
        &GenRequest {
            project_id: &input.project_id,
            asset_id: &input.asset_id,
            prompt: &input.prompt,
            negative: &input.negative,
            count: input.count,
            seed: input.seed.as_deref(),
            size: Some((input.width, input.height)),
            parent_concept_id: input.parent_concept_id.as_deref(),
        },
    )?;
    Ok(json!({"batchId": made.batch_id, "conceptIds": made.concept_ids, "jobIds": made.job_ids}))
}

/// Repete uma imagem que falhou, foi parada ou ficou incerta. Roda numa transação.
pub fn retry_concept(tx: &Connection, job: &JobRow, events: &mut Vec<ChangeEvent>) -> AppResult<String> {
    let project = job.project_id.as_str();
    let concept_id = job.input.get("conceptId").and_then(Value::as_str).unwrap_or("");
    let concept = store::concept(tx, project, concept_id)?;
    if concept.job_id.as_deref() != Some(job.id.as_str()) || !matches!(concept.state.as_str(), "failed" | "cancelled" | "interrupted") {
        return Err(AppError::new("job_not_retryable", "Esta imagem já tem uma tentativa mais recente."));
    }
    let mut input = job.input.clone();
    if let Some(map) = input.as_object_mut() {
        map.remove("resume");
        map.remove("recoveries");
    }
    // Prefixo novo: a tentativa nunca se confunde com um pedido antigo ainda no servidor.
    input["prefix"] = json!(new_prefix());
    let config: Option<String> = tx.query_row("SELECT config FROM connectors WHERE kind = 'comfyui'", [], |r| r.get(0)).optional()?;
    let base = config.and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.get("baseUrl").and_then(Value::as_str).map(String::from)).unwrap_or_else(|| providers::COMFY_DEFAULT.to_string());
    input["base"] = json!(base);
    let mut seed = concept.seed.clone();
    if serde_json::from_value::<AppError>(concept.error.clone()).map(|e| e.code == "duplicate_output").unwrap_or(false) {
        let fresh = random_seed().to_string();
        input["seed"] = json!(fresh);
        seed = Some(fresh);
    }
    let new_job = Core::enqueue_job(tx, project, job.work_id.as_deref(), job.asset_id.as_deref(), "concept", job.attempt + 1, &input, &[])?;
    tx.execute("UPDATE concepts SET state = 'queued', error = NULL, job_id = ?1, seed = ?2, updated_at = ?3 WHERE project_id = ?4 AND id = ?5", params![new_job, seed, util::now(), project, concept_id])?;
    events.push(append_event(tx, project, "job", &new_job, job.attempt + 1, "queued", "concept")?);
    events.push(append_event(tx, project, "concept", concept_id, 0, "queued", "")?);
    if let Some(batch) = &concept.batch_id {
        set_announced(tx, project, batch, false)?;
    }
    sync_concept_work(tx, project, &concept.asset_id, None, events)?;
    Ok(new_job)
}

// ───────────────────────── Importação e esboço ─────────────────────────

fn add_ready_concept(core: &Arc<Core>, project_id: &str, asset_id: &str, origin: &str, bytes: &[u8], info: &comfy::ImageInfo, mut provenance: Value) -> AppResult<ConceptView> {
    let blob = blobs::put_bytes(&core.paths, &core.db, project_id, "concept_image", bytes)?;
    provenance["imageSha256"] = json!(blob.digest);
    provenance["bytes"] = json!(blob.bytes);
    provenance["mime"] = json!(info.mime);
    provenance["width"] = json!(info.width);
    provenance["height"] = json!(info.height);
    provenance["cost"] = json!("nenhum");
    provenance["createdAt"] = json!(util::now());
    let id = util::new_id();
    let events = core.db.tx(|tx| {
        store::asset(tx, project_id, asset_id)?;
        let mut events = Vec::new();
        let now = util::now();
        let index: i64 = tx.query_row("SELECT COUNT(*) FROM concepts WHERE project_id = ?1 AND asset_id = ?2 AND origin = ?3", params![project_id, asset_id, origin], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO concepts (project_id, id, asset_id, variant_index, origin, state, digest, width, height, provenance, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'ready', ?6, ?7, ?8, ?9, ?10, ?10)",
            params![project_id, id, asset_id, index, origin, blob.digest, info.width, info.height, provenance.to_string(), now],
        )?;
        events.push(append_event(tx, project_id, "concept", &id, 0, "ready", origin)?);
        sync_concept_work(tx, project_id, asset_id, None, &mut events)?;
        Ok(events)
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::concept_view_by_id(c, project_id, &id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    selection_token: Option<String>,
    name: Option<String>,
    data_base64: Option<String>,
}

pub fn import_concept(core: &Arc<Core>, input: ImportIn) -> AppResult<ConceptView> {
    check_id("Peça", &input.asset_id)?;
    core.db.with(|c| store::asset(c, &input.project_id, &input.asset_id).map(|_| ()))?;
    let (bytes, file_name) = match (&input.selection_token, &input.data_base64) {
        (Some(token), None) => {
            let path = core.take_selection(token, "image")?;
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(u64::MAX);
            if !path.is_file() || size > comfy::MAX_IMAGE_BYTES {
                return Err(AppError::new("file_too_large", "A imagem escolhida não existe mais ou passa de 32 MiB.").with_action("Escolha um PNG, JPEG ou WebP de até 32 MiB."));
            }
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("imagem").to_string();
            (std::fs::read(&path)?, name)
        }
        (None, Some(data)) => (assets::decode_base64(data, comfy::MAX_IMAGE_BYTES)?, input.name.clone().unwrap_or_default()),
        _ => return Err(AppError::invalid("Envie a imagem por seleção de arquivo ou por conteúdo, não os dois.")),
    };
    // O tipo vem do conteúdo decodificado, nunca do nome.
    let info = comfy::validate_image(&bytes)?;
    let shown = assets::display_name(input.name.as_deref().filter(|n| !n.trim().is_empty()).unwrap_or(&file_name), "imagem importada");
    add_ready_concept(core, &input.project_id, &input.asset_id, "import", &bytes, &info, json!({"origin": "importação", "provider": "arquivo local", "fileName": shown, "ai": false}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchParams {
    shape: String,
    width_pct: f64,
    colors: BTreeMap<String, String>,
    note: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    params: SketchParams,
    png_base64: String,
}

pub fn save_sketch(core: &Arc<Core>, input: SketchIn) -> AppResult<ConceptView> {
    check_id("Peça", &input.asset_id)?;
    let p = &input.params;
    if !["y_slingshot", "disc", "bar"].contains(&p.shape.as_str()) {
        return Err(AppError::new("capability_limit", "O esboço geométrico só conhece três formas: estilingue em Y, disco e barra.").with_action("Escolha uma das formas ou importe uma referência."));
    }
    if !(p.width_pct.is_finite() && (1.0..=100.0).contains(&p.width_pct)) {
        return Err(AppError::invalid("A largura do esboço precisa ficar entre 1% e 100%."));
    }
    util::check_text("Nota do esboço", &p.note, 300)?;
    for (key, color) in &p.colors {
        if !MATERIAL_KEYS.contains(&key.as_str()) || util::parse_hex_color(color).is_none() {
            return Err(AppError::invalid("Cor do esboço fora do formato #RRGGBB ou material desconhecido."));
        }
    }
    core.db.with(|c| store::asset(c, &input.project_id, &input.asset_id).map(|_| ()))?;
    let bytes = assets::decode_base64(&input.png_base64, comfy::MAX_IMAGE_BYTES)?;
    let info = comfy::validate_image(&bytes)?;
    if info.mime != "image/png" || info.width > MAX_SKETCH_SIDE || info.height > MAX_SKETCH_SIDE || info.width < 64 || info.height < 64 {
        return Err(AppError::invalid("O esboço precisa ser um PNG entre 64 e 2048 px de lado."));
    }
    let provenance = json!({"origin": "esboço geométrico", "provider": "editor local", "ai": false, "shape": p.shape, "widthPct": p.width_pct, "colors": p.colors, "note": p.note.trim()});
    add_ready_concept(core, &input.project_id, &input.asset_id, "sketch", &bytes, &info, provenance)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListIn {
    project_id: String,
    asset_id: String,
}

pub fn list_concepts(core: &Arc<Core>, input: ListIn) -> AppResult<Vec<ConceptView>> {
    check_id("Peça", &input.asset_id)?;
    core.db.with(|c| {
        store::asset(c, &input.project_id, &input.asset_id)?;
        snapshot::concept_views(c, &input.project_id, Some(&input.asset_id))
    })
}

// ───────────────────────── Ficha de marcação ─────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MarkupIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    asset_id: String,
    concept_id: String,
    sheet_id: Option<String>,
    expected_revision: i64,
    payload: SheetPayload,
}

pub fn save_markup(core: &Arc<Core>, input: MarkupIn) -> AppResult<SheetView> {
    check_id("Peça", &input.asset_id)?;
    check_id("Conceito", &input.concept_id)?;
    if let Some(id) = &input.sheet_id {
        check_id("Ficha", id)?;
    }
    let project = input.project_id.as_str();
    let (sheet_id, events) = core.db.tx(|tx| {
        let asset = store::asset(tx, project, &input.asset_id)?;
        let concept = store::concept(tx, project, &input.concept_id)?;
        let (Some(digest), Some(width), Some(height)) = (concept.digest.clone(), concept.width, concept.height) else {
            return Err(AppError::new("concept_not_ready", "Esta opção ainda não tem imagem pronta para marcar."));
        };
        if concept.asset_id != input.asset_id || concept.state != "ready" {
            return Err(AppError::new("concept_not_ready", "Esta opção ainda não tem imagem pronta para marcar."));
        }
        input.payload.validate_shape(width as u32, height as u32, asset.family == "slingshot")?;
        let payload = serde_json::to_string(&input.payload)?;
        let now = util::now();
        let mut events = Vec::new();
        let id = match &input.sheet_id {
            Some(id) => {
                let current = store::sheet(tx, project, id)?;
                if current.asset_id != input.asset_id {
                    return Err(AppError::not_found("Ficha"));
                }
                if current.state != "draft" {
                    return Err(AppError::new("sheet_locked", "Esta ficha já foi fechada e não pode ser alterada.").with_action("Crie uma nova revisão. A ficha aprovada continua valendo até a nova ser aprovada."));
                }
                let changed = tx.execute(
                    "UPDATE sheets SET payload = ?1, concept_id = ?2, image_digest = ?3, lock_version = lock_version + 1, updated_at = ?4 WHERE project_id = ?5 AND id = ?6 AND state = 'draft' AND lock_version = ?7",
                    params![payload, input.concept_id, digest, now, project, id, input.expected_revision],
                )?;
                if changed == 0 {
                    return Err(AppError::conflict("A ficha mudou desde que esta tela foi carregada. Sua edição não foi gravada."));
                }
                events.push(append_event(tx, project, "sheet", id, input.expected_revision + 1, "draft", "")?);
                id.clone()
            }
            None => {
                // Nova revisão: os rascunhos anteriores saem de cena; a ficha aprovada continua ativa.
                let mut stmt = tx.prepare("SELECT id FROM sheets WHERE project_id = ?1 AND asset_id = ?2 AND state = 'draft'")?;
                let old: Vec<String> = stmt.query_map([project, input.asset_id.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
                drop(stmt);
                for old_id in old {
                    tx.execute("UPDATE sheets SET state = 'superseded', lock_version = lock_version + 1, updated_at = ?1 WHERE project_id = ?2 AND id = ?3", params![now, project, old_id])?;
                    events.push(append_event(tx, project, "sheet", &old_id, 0, "superseded", "")?);
                }
                let revision: i64 = tx.query_row("SELECT COALESCE(MAX(revision), 0) + 1 FROM sheets WHERE project_id = ?1 AND asset_id = ?2", [project, input.asset_id.as_str()], |r| r.get(0))?;
                let id = util::new_id();
                tx.execute(
                    "INSERT INTO sheets (project_id, id, asset_id, revision, concept_id, state, payload, image_digest, author, lock_version, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, 'diretor', 0, ?8, ?8)",
                    params![project, id, input.asset_id, revision, input.concept_id, payload, digest, now],
                )?;
                events.push(append_event(tx, project, "sheet", &id, 0, "draft", "")?);
                id
            }
        };
        sync_concept_work(tx, project, &input.asset_id, None, &mut events)?;
        Ok((id, events))
    })?;
    core.emit(events);
    core.db.with(|c| Ok(snapshot::sheet_view(&store::sheet(c, project, &sheet_id)?)))
}

fn package_hash_of(project_id: &str, s: &SheetRow) -> String {
    sheet::package_hash(&sheet::package_record(project_id, &s.asset_id, &s.id, s.revision, &s.concept_id, &s.image_digest, &s.payload_json, &s.author))
}

/// Leitura da ficha por quem vai construir: aprovada, ativa, com o hash do registro e os bytes da imagem conferidos.
pub fn verify_approved_sheet(core: &Core, project_id: &str, sheet: &SheetRow, head: &HeadRow) -> AppResult<()> {
    if sheet.state != "approved" || head.active_sheet_id.as_deref() != Some(sheet.id.as_str()) {
        return Err(AppError::new("sheet_not_approved", "A ficha desta tentativa não é mais o conceito aprovado da peça.").with_action("Aprove o conceito em Arte e inicie de novo."));
    }
    if sheet.package_hash.as_deref() != Some(package_hash_of(project_id, sheet).as_str()) {
        return Err(AppError::new("integrity_mismatch", "O registro da ficha aprovada não confere com o hash do pacote. A Modelagem não usa este conteúdo.").with_action("Aprove uma nova revisão do conceito em Arte."));
    }
    blobs::verify(&core.paths, &core.db, project_id, &sheet.image_digest)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApproveIn {
    request_id: String,
    project_id: String,
    asset_id: String,
    sheet_id: String,
    expected_revision: i64,
}

fn work_of_sheet(c: &Connection, project_id: &str, sheet_id: &str) -> AppResult<Option<String>> {
    Ok(c.query_row(
        "SELECT w.id FROM works w JOIN briefs b ON b.project_id = w.project_id AND b.id = w.brief_id WHERE w.project_id = ?1 AND w.kind = 'create' AND b.sheet_id = ?2 ORDER BY w.created_at DESC, w.rowid DESC LIMIT 1",
        [project_id, sheet_id],
        |r| r.get(0),
    )
    .optional()?)
}

/// Aprovação do conceito pelo diretor: fecha a ficha, grava o hash do pacote e passa a referência à Modelagem.
pub fn approve_concept(core: &Arc<Core>, input: ApproveIn) -> AppResult<Value> {
    check_id("Peça", &input.asset_id)?;
    check_id("Ficha", &input.sheet_id)?;
    let project = input.project_id.as_str();
    let seen = core.db.with(|c| store::sheet(c, project, &input.sheet_id))?;
    if seen.asset_id != input.asset_id {
        return Err(AppError::not_found("Ficha"));
    }
    // Os bytes da imagem aprovada precisam estar íntegros no disco.
    blobs::verify(&core.paths, &core.db, project, &seen.image_digest)?;
    let (work_id, events, running) = core.db.tx(|tx| {
        let asset = store::asset(tx, project, &input.asset_id)?;
        let head = store::head(tx, project, &input.asset_id)?;
        let current = store::sheet(tx, project, &input.sheet_id)?;
        let mut events = Vec::new();
        if current.state == "approved" && head.active_sheet_id.as_deref() == Some(current.id.as_str()) {
            return Ok((work_of_sheet(tx, project, &current.id)?, events, Vec::new()));
        }
        if current.state != "draft" {
            return Err(AppError::new("sheet_locked", "Esta ficha foi substituída por uma revisão mais nova.").with_action("Abra a revisão atual em Arte."));
        }
        if current.lock_version != input.expected_revision || current.image_digest != seen.image_digest {
            return Err(AppError::conflict("A ficha mudou desde que esta tela foi carregada. Nada foi aprovado."));
        }
        if let Some(first) = current.payload.missing().first() {
            return Err(AppError::new("sheet_incomplete", format!("A ficha ainda não pode ser aprovada. {}", first.message)).with_action("Complete as pendências listadas em Arte."));
        }
        let concept = store::concept(tx, project, &current.concept_id)?;
        if concept.digest.as_deref() != Some(current.image_digest.as_str()) || concept.asset_id != input.asset_id {
            return Err(AppError::new("integrity_mismatch", "A imagem da ficha não corresponde mais à opção escolhida.").with_action("Escolha a opção de novo e salve a ficha."));
        }
        let now = util::now();
        let package = package_hash_of(project, &current);
        tx.execute("UPDATE sheets SET state = 'superseded', lock_version = lock_version + 1, updated_at = ?1 WHERE project_id = ?2 AND asset_id = ?3 AND state = 'approved'", params![now, project, input.asset_id])?;
        let changed = tx.execute(
            "UPDATE sheets SET state = 'approved', package_hash = ?1, approved_at = ?2, lock_version = lock_version + 1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND state = 'draft' AND lock_version = ?5",
            params![package, now, project, current.id, input.expected_revision],
        )?;
        if changed == 0 {
            return Err(AppError::conflict("A ficha mudou desde que esta tela foi carregada. Nada foi aprovado."));
        }
        tx.execute("UPDATE asset_heads SET active_sheet_id = ?1, lock_version = lock_version + 1, updated_at = ?2 WHERE project_id = ?3 AND asset_id = ?4", params![current.id, now, project, input.asset_id])?;
        events.push(append_event(tx, project, "sheet", &current.id, input.expected_revision + 1, "approved", "")?);
        events.push(append_event(tx, project, "asset", &input.asset_id, head.lock_version + 1, "head", "")?);
        review::record_decision(tx, project, &input.asset_id, None, Some(&current.id), "approve_concept", "", None, &input.request_id, &mut events)?;
        // Tentativas de criação feitas com o conceito anterior deixam de valer.
        let running = modeling::stale_pending(tx, project, &input.asset_id, None, Some("create"), "O conceito aprovado desta peça mudou. Esta tentativa usou a ficha anterior.", &mut events)?;
        sync_concept_work(tx, project, &input.asset_id, None, &mut events)?;
        Core::journal(tx, project, None, None, "arte", 1, "conceito aprovado pelo diretor", None, "", &format!("ficha r{} pacote {}", current.revision, &package[..12]))?;
        let work_id = if asset.family == "slingshot" && current.payload.recipe.as_deref() == Some(sheet::RECIPE_SLINGSHOT) {
            Some(modeling::create_model_work(tx, project, &input.asset_id, &current.id, &mut events)?)
        } else {
            let text = format!(
                "Conceito de “{}” aprovado e guardado como referência (ficha r{}). Atlas, nesta versão, só constrói a família estilingue: esta peça não segue para a Modelagem e nenhum modelo foi criado.",
                asset.name, current.revision
            );
            let message = Core::manager_say(tx, project, "limit", &text, &json!({"route": RouteRef::asset("arte", &input.asset_id)}), None, Some(&input.asset_id))?;
            events.push(append_event(tx, project, "message", &message, 0, "created", "")?);
            None
        };
        Ok((work_id, events, running))
    })?;
    modeling::signal_cancel(core, &running);
    core.emit(events);
    core.wake_queue();
    let sheet = core.db.with(|c| Ok(snapshot::sheet_view(&store::sheet(c, project, &input.sheet_id)?)))?;
    Ok(json!({"sheet": sheet, "workId": work_id}))
}
