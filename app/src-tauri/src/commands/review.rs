//! Revisão humana: reconhecer avisos, pedir ajuste, rejeitar, aprovar com promoção atômica e restaurar.
//! Só o diretor aprova. Nenhum caminho deste módulo promove uma versão sem laudo aprovado e conferido.

use super::dto::{DecisionView, QaRunView, Region, RevisionView, RouteRef};
use super::{assets, check_id, modeling, snapshot};
use crate::core::Core;
use crate::domain::labels;
use crate::domain::rules::{self, Verdict};
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::storage::{append_event, blobs};
use crate::store::{self, BriefRow, HeadRow, RevisionRow};
use crate::util;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// A base ou o conceito de onde a tentativa partiu ainda é o atual?
fn stale_reason(c: &Connection, project_id: &str, rev: &RevisionRow, head: &HeadRow, brief: &BriefRow) -> AppResult<Option<String>> {
    if head.approved_revision_id != brief.base_revision_id {
        return Ok(Some("A versão atual da peça mudou depois deste pedido. Esta tentativa ficou só no histórico.".into()));
    }
    if rev.kind == "create" {
        let sheet_state: Option<String> = match &rev.sheet_id {
            Some(id) => c.query_row("SELECT state FROM sheets WHERE project_id = ?1 AND id = ?2", [project_id, id.as_str()], |r| r.get(0)).optional()?,
            None => None,
        };
        if head.active_sheet_id != rev.sheet_id || sheet_state.as_deref() != Some("approved") {
            return Ok(Some("O conceito aprovado mudou depois deste pedido. Esta tentativa ficou só no histórico.".into()));
        }
    }
    Ok(None)
}

/// Confere o laudo mais recente contra o briefing: mesmas regras, mesmos arquivos, cada regra uma vez e aprovada.
/// Os números guardados são julgados de novo aqui; o veredito escrito no laudo não basta.
fn report_blockers(c: &Connection, project_id: &str, rev: &RevisionRow, brief: &BriefRow) -> AppResult<Vec<String>> {
    let run: Option<(String, String, String, String)> = c
        .query_row("SELECT id, verdict, rules_hash, candidate_hash FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1", [project_id, rev.id.as_str()], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()?;
    let Some((run_id, verdict, rules_hash, candidate_hash)) = run else {
        return Ok(vec!["Ainda não há laudo de verificação para esta versão.".into()]);
    };
    if verdict != "pass" {
        return Ok(vec![format!("O laudo mais recente está como “{}”.", labels::qa_verdict(&verdict))]);
    }
    let mut out = Vec::new();
    if brief.rules.is_empty() {
        out.push("O briefing desta versão não tem regras de aceite.".to_string());
    }
    if rules_hash != brief.rules_hash || rules_hash != rules::rules_hash(&brief.rules) {
        out.push("O laudo foi feito com outro conjunto de regras.".into());
    }
    if candidate_hash != util::hash_json(&json!({"blend": rev.blend_digest, "glb": rev.glb_digest})) {
        out.push("O laudo mais recente é de outros arquivos, não desta candidata.".into());
    }
    let mut stmt = c.prepare("SELECT rule_id, measured, verdict FROM qa_checks WHERE project_id = ?1 AND run_id = ?2")?;
    let checks: Vec<(String, Option<f64>, String)> = stmt.query_map([project_id, run_id.as_str()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
    for rule in &brief.rules {
        let found: Vec<&(String, Option<f64>, String)> = checks.iter().filter(|c| c.0 == rule.id).collect();
        match found.as_slice() {
            [] => {
                if rule.mandatory {
                    out.push(format!("O laudo não traz a verificação obrigatória “{}”.", rule.label));
                }
            }
            [one] => {
                let judged = one.1.map(|measured| rules::judge(rule, measured)).unwrap_or(Verdict::Inconclusive);
                if rule.mandatory && (one.2 != "pass" || judged != Verdict::Pass) {
                    out.push(format!("“{}” não está aprovada no laudo.", rule.label));
                }
            }
            _ => out.push(format!("A verificação “{}” aparece mais de uma vez no laudo.", rule.label)),
        }
    }
    if checks.iter().any(|c| !brief.rules.iter().any(|r| r.id == c.0)) {
        out.push("O laudo traz uma verificação que não está no briefing.".into());
    }
    Ok(out)
}

/// O que impede a aprovação desta versão. Vazio libera o botão; a aprovação confere tudo de novo.
/// Lê só pela conexão recebida: é chamado dentro do snapshot.
pub fn approval_blockers(c: &Connection, project_id: &str, rev: &RevisionRow, head: &HeadRow) -> AppResult<Vec<String>> {
    match rev.state.as_str() {
        "in_review" => {}
        "building" | "candidate" => return Ok(vec!["A verificação independente ainda não terminou.".into()]),
        "qa_failed" => return Ok(vec!["Vega reprovou esta versão. A aprovação fica bloqueada até uma verificação aprovada.".into()]),
        "qa_error" => return Ok(vec!["A verificação teve uma falha técnica. É preciso uma verificação completa antes de aprovar.".into()]),
        "failed" => return Ok(vec!["A produção desta versão não foi concluída.".into()]),
        other => return Ok(vec![format!("Esta versão está em “{}”.", labels::revision_state(other))]),
    }
    let mut out = Vec::new();
    let Some(brief_id) = &rev.brief_id else {
        return Ok(vec!["Esta versão não tem briefing com regras de aceite.".into()]);
    };
    let brief = store::brief(c, project_id, brief_id)?;
    if let Some(reason) = stale_reason(c, project_id, rev, head, &brief)? {
        out.push(reason);
    }
    match (&rev.blend_digest, &rev.glb_digest) {
        (Some(blend), Some(glb)) => {
            for digest in [blend, glb] {
                let known: Option<i64> = c.query_row("SELECT 1 FROM blobs WHERE project_id = ?1 AND digest = ?2", [project_id, digest.as_str()], |r| r.get(0)).optional()?;
                if known.is_none() {
                    out.push("Um arquivo da candidata não está registrado neste projeto.".into());
                }
            }
        }
        _ => out.push("Faltam os arquivos da candidata.".into()),
    }
    if rev.views.is_empty() {
        out.push("Faltam as vistas renderizadas para comparar.".into());
    }
    // Uma nova verificação pedida para esta versão ainda pode reprovar: a decisão espera o laudo dela.
    let verifying: Option<i64> = c
        .query_row("SELECT 1 FROM jobs WHERE project_id = ?1 AND kind IN ('qa_scale', 'qa_create') AND status IN ('queued', 'running') AND json_extract(input, '$.revisionId') = ?2 LIMIT 1", [project_id, rev.id.as_str()], |r| r.get(0))
        .optional()?;
    if verifying.is_some() {
        out.push("Uma nova verificação desta versão está em andamento. Aguarde o laudo ou cancele a verificação antes de aprovar.".into());
    }
    out.extend(report_blockers(c, project_id, rev, &brief)?);
    for warning in &rev.warnings {
        if !rev.acknowledged.contains(&warning.code) {
            out.push(format!("Aviso ainda não reconhecido: {}", warning.message));
        }
    }
    Ok(out)
}

/// Decisão do diretor, registrada na mesma transação do efeito. A tabela é só de acréscimo.
#[allow(clippy::too_many_arguments)]
pub fn record_decision(
    tx: &Connection,
    project_id: &str,
    asset_id: &str,
    revision_id: Option<&str>,
    sheet_id: Option<&str>,
    kind: &str,
    comment: &str,
    region: Option<&Region>,
    request_id: &str,
    events: &mut Vec<ChangeEvent>,
) -> AppResult<String> {
    let id = util::new_id();
    let region = match region {
        Some(r) => Some(serde_json::to_string(r)?),
        None => None,
    };
    tx.execute(
        "INSERT INTO decisions (project_id, id, asset_id, revision_id, sheet_id, kind, comment, region, request_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![project_id, id, asset_id, revision_id, sheet_id, kind, comment.trim(), region, request_id, util::now()],
    )?;
    events.push(append_event(tx, project_id, "decision", &id, 0, kind, "")?);
    Ok(id)
}

fn asset_name(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<String> {
    Ok(c.query_row("SELECT name FROM assets WHERE project_id = ?1 AND id = ?2", [project_id, asset_id], |r| r.get(0))?)
}

#[allow(clippy::too_many_arguments)]
fn say(tx: &Connection, project_id: &str, kind: &str, text: &str, route: RouteRef, work_id: Option<&str>, asset_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
    let message = Core::manager_say(tx, project_id, kind, text, &json!({"route": route}), work_id, Some(asset_id))?;
    events.push(append_event(tx, project_id, "message", &message, 0, "created", "")?);
    Ok(())
}

fn not_reviewable(rev: &RevisionRow) -> AppError {
    AppError::new("not_reviewable", format!("Esta versão está em “{}” e não aceita esta decisão.", labels::revision_state(&rev.state))).with_action("Recarregue o estado. O histórico foi preservado.")
}

// ───────────────────────── Avisos ─────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AckIn {
    request_id: String,
    project_id: String,
    revision_id: String,
    code: String,
}

pub fn acknowledge(core: &Arc<Core>, input: AckIn) -> AppResult<RevisionView> {
    check_id("Versão", &input.revision_id)?;
    util::check_text("Aviso", &input.code, 64)?;
    let events = core.db.tx(|tx| {
        let rev = store::revision(tx, &input.project_id, &input.revision_id)?;
        if !matches!(rev.state.as_str(), "candidate" | "in_review" | "qa_failed" | "qa_error") {
            return Err(not_reviewable(&rev));
        }
        let warning = rev.warnings.iter().find(|w| w.code == input.code).ok_or_else(|| AppError::new("warning_unknown", "Este aviso não pertence a esta versão."))?;
        let mut events = Vec::new();
        if rev.acknowledged.contains(&input.code) {
            return Ok(events);
        }
        let mut list = rev.acknowledged.clone();
        list.push(input.code.clone());
        tx.execute("UPDATE revisions SET acknowledged = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4", params![serde_json::to_string(&list)?, util::now(), input.project_id, input.revision_id])?;
        record_decision(tx, &input.project_id, &rev.asset_id, Some(&rev.id), rev.sheet_id.as_deref(), "acknowledge", &warning.message, None, &input.request_id, &mut events)?;
        events.push(append_event(tx, &input.project_id, "revision", &rev.id, 0, &rev.state, "aviso reconhecido")?);
        Ok(events)
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::revision_view_by_id(c, &input.project_id, &input.revision_id))
}

// ───────────────────────── Rejeitar e pedir ajuste ─────────────────────────

/// Encerra a tentativa sem promover. Devolve os jobs em execução, para sinalizar depois do commit.
fn close_attempt(tx: &Connection, project_id: &str, rev: &RevisionRow, state: &str, events: &mut Vec<ChangeEvent>) -> AppResult<Vec<String>> {
    // Decidir sobre uma tentativa antiga encerraria o trabalho e a fila da tentativa atual.
    if !modeling::is_current_attempt(tx, project_id, rev)? {
        return Err(AppError::new("revision_superseded", "Esta tentativa já foi substituída por uma mais nova. A decisão vale para a tentativa atual.").with_action("Abra a tentativa atual no comparador."));
    }
    let now = util::now();
    let changed = tx.execute("UPDATE revisions SET state = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND state IN ('in_review', 'qa_failed', 'qa_error')", params![state, now, project_id, rev.id])?;
    if changed == 0 {
        return Err(not_reviewable(rev));
    }
    events.push(append_event(tx, project_id, "revision", &rev.id, rev.version, state, "")?);
    let Some(work_id) = &rev.work_id else { return Ok(Vec::new()) };
    let moved = tx.execute("UPDATE works SET state = 'rejected', block_reason = NULL, updated_at = ?1 WHERE project_id = ?2 AND id = ?3 AND state NOT IN ('approved', 'stale', 'cancelled')", params![now, project_id, work_id])?;
    if moved > 0 {
        events.push(append_event(tx, project_id, "work", work_id, 0, "rejected", "")?);
    }
    let error = AppError::new("job_cancelled", "A tentativa foi encerrada pelo diretor.");
    tx.execute("UPDATE jobs SET status = 'cancelled', error = ?1, finished_at = ?2 WHERE project_id = ?3 AND work_id = ?4 AND status = 'queued'", params![serde_json::to_string(&error)?, now, project_id, work_id])?;
    let mut stmt = tx.prepare("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status = 'running'")?;
    let running: Vec<String> = stmt.query_map([project_id, work_id.as_str()], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(running)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RejectIn {
    request_id: String,
    project_id: String,
    revision_id: String,
    comment: String,
}

pub fn reject(core: &Arc<Core>, input: RejectIn) -> AppResult<DecisionView> {
    check_id("Versão", &input.revision_id)?;
    util::check_text("Comentário", &input.comment, 600)?;
    let (decision, events, running) = core.db.tx(|tx| {
        let project = input.project_id.as_str();
        let rev = store::revision(tx, project, &input.revision_id)?;
        let mut events = Vec::new();
        let running = close_attempt(tx, project, &rev, "rejected", &mut events)?;
        let decision = record_decision(tx, project, &rev.asset_id, Some(&rev.id), rev.sheet_id.as_deref(), "reject", &input.comment, None, &input.request_id, &mut events)?;
        let name = asset_name(tx, project, &rev.asset_id)?;
        let mut text = format!("Você rejeitou “{name}” v{:02}. A versão atual da biblioteca não mudou e esta tentativa fica no histórico.", rev.version);
        if !input.comment.trim().is_empty() {
            text.push_str(&format!(" Motivo registrado: “{}”.", input.comment.trim()));
        }
        text.push_str(" Posso refazer a partir da base (“Nova tentativa”) ou receber um pedido com outro valor.");
        let route = RouteRef { area: "modelagem".into(), asset_id: Some(rev.asset_id.clone()), work_id: rev.work_id.clone(), revision_id: Some(rev.id.clone()) };
        say(tx, project, "status", &text, route, rev.work_id.as_deref(), &rev.asset_id, &mut events)?;
        Core::journal(tx, project, rev.work_id.as_deref(), None, "decisão", rev.attempt, "rejeitada pelo diretor", None, "", "")?;
        Ok((decision, events, running))
    })?;
    modeling::signal_cancel(core, &running);
    core.emit(events);
    core.db.with(|c| snapshot::decision_view(c, &input.project_id, &decision))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangesIn {
    request_id: String,
    project_id: String,
    revision_id: String,
    comment: String,
    region: Option<Region>,
}

fn check_region(region: &Region, rev: &RevisionRow) -> AppResult<()> {
    let inside = |v: f64| v.is_finite() && (0.0..=1.0).contains(&v);
    let ok = inside(region.x) && inside(region.y) && inside(region.w) && inside(region.h) && region.w > 0.0 && region.h > 0.0 && region.x + region.w <= 1.0 + 1e-9 && region.y + region.h <= 1.0 + 1e-9;
    if !ok || !(rev.views.contains_key(&region.view) || rev.base_views.contains_key(&region.view)) {
        return Err(AppError::invalid("A região marcada não cabe em uma vista desta versão."));
    }
    Ok(())
}

pub fn request_changes(core: &Arc<Core>, input: ChangesIn) -> AppResult<DecisionView> {
    check_id("Versão", &input.revision_id)?;
    util::check_text("Comentário", &input.comment, 600)?;
    let comment = input.comment.trim().to_string();
    if comment.is_empty() {
        return Err(AppError::invalid("Descreva o ajuste que você quer.").with_action("Diga o que precisa mudar e, se quiser, marque a região na imagem."));
    }
    let (decision, events, running) = core.db.tx(|tx| {
        let project = input.project_id.as_str();
        let rev = store::revision(tx, project, &input.revision_id)?;
        if let Some(region) = &input.region {
            check_region(region, &rev)?;
        }
        let mut events = Vec::new();
        let running = close_attempt(tx, project, &rev, "changes_requested", &mut events)?;
        let decision = record_decision(tx, project, &rev.asset_id, Some(&rev.id), rev.sheet_id.as_deref(), "request_changes", &comment, input.region.as_ref(), &input.request_id, &mut events)?;
        let name = asset_name(tx, project, &rev.asset_id)?;
        let place = if input.region.is_some() { " com a região marcada" } else { "" };
        let how = if rev.kind == "scale" {
            "Para mudar o tamanho, faça um novo pedido com o valor que quer, por exemplo “reduza em 12%”. Para repetir com os mesmos parâmetros, use “Nova tentativa”."
        } else {
            "Para mudar forma, medidas ou cores, edite a ficha em Arte e aprove uma nova revisão. Para repetir com a mesma ficha, use “Nova tentativa”."
        };
        let text = format!("Registrei o ajuste pedido para “{name}” v{:02}{place}: “{comment}”. Esta tentativa não será promovida e a versão atual não mudou. {how}", rev.version);
        let route = RouteRef { area: "modelagem".into(), asset_id: Some(rev.asset_id.clone()), work_id: rev.work_id.clone(), revision_id: Some(rev.id.clone()) };
        say(tx, project, "status", &text, route, rev.work_id.as_deref(), &rev.asset_id, &mut events)?;
        Core::journal(tx, project, rev.work_id.as_deref(), None, "decisão", rev.attempt, "ajuste pedido pelo diretor", None, "", "")?;
        Ok((decision, events, running))
    })?;
    modeling::signal_cancel(core, &running);
    core.emit(events);
    core.db.with(|c| snapshot::decision_view(c, &input.project_id, &decision))
}

// ───────────────────────── Aprovar e restaurar ─────────────────────────

fn decision_and_head(core: &Core, project_id: &str, asset_id: &str, decision_id: &str) -> AppResult<Value> {
    core.db.with(|c| {
        let decision = snapshot::decision_view(c, project_id, decision_id)?;
        let head = snapshot::head_view(&store::head(c, project_id, asset_id)?);
        Ok(json!({"decision": decision, "head": head}))
    })
}

/// Confere no disco os arquivos que a decisão vai promover. Fora de qualquer lock do banco.
fn verify_files(core: &Core, project_id: &str, rev: &RevisionRow) -> AppResult<()> {
    for digest in rev.blend_digest.iter().chain(rev.glb_digest.iter()).chain(rev.views.values()) {
        blobs::verify(&core.paths, &core.db, project_id, digest).map_err(|e| AppError::new("approval_blocked", format!("A decisão foi bloqueada: {}", e.message)).with_action("Gere uma nova tentativa a partir da base íntegra."))?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApproveIn {
    request_id: String,
    project_id: String,
    revision_id: String,
    expected_revision: i64,
}

pub fn approve(core: &Arc<Core>, input: ApproveIn) -> AppResult<Value> {
    check_id("Versão", &input.revision_id)?;
    let project = input.project_id.as_str();
    let seen = core.db.with(|c| store::revision(c, project, &input.revision_id))?;
    // Confere os arquivos em todo estado que ainda pode virar aprovação. O laudo pode chegar entre esta
    // leitura e a transação: nada é promovido sem a conferência no disco feita por esta mesma decisão.
    if matches!(seen.state.as_str(), "candidate" | "qa_failed" | "qa_error" | "in_review") {
        verify_files(core, project, &seen)?;
    }
    let (decision, asset_id, events, running) = core.db.tx(|tx| {
        let rev = store::revision(tx, project, &input.revision_id)?;
        let head = store::head(tx, project, &rev.asset_id)?;
        let mut events = Vec::new();
        if rev.state == "approved" && head.approved_revision_id.as_deref() == Some(rev.id.as_str()) {
            // Segunda aprovação da mesma versão: devolve a decisão que já existe, sem duplicar.
            let existing: Option<String> =
                tx.query_row("SELECT id FROM decisions WHERE project_id = ?1 AND revision_id = ?2 AND kind = 'approve' ORDER BY created_at DESC, rowid DESC LIMIT 1", [project, rev.id.as_str()], |r| r.get(0)).optional()?;
            if let Some(id) = existing {
                return Ok((id, rev.asset_id, events, Vec::new()));
            }
        }
        if head.lock_version != input.expected_revision {
            return Err(AppError::conflict("A peça mudou desde que esta tela foi carregada. Nada foi promovido."));
        }
        if rev.blend_digest != seen.blend_digest || rev.glb_digest != seen.glb_digest || rev.views != seen.views {
            return Err(AppError::conflict("A candidata mudou durante a aprovação. Nada foi promovido."));
        }
        let blockers = approval_blockers(tx, project, &rev, &head)?;
        if let Some(first) = blockers.first() {
            let stale = match &rev.brief_id {
                Some(id) => stale_reason(tx, project, &rev, &head, &store::brief(tx, project, id)?)?.is_some(),
                None => false,
            };
            return Err(AppError::new(if stale { "stale" } else { "approval_blocked" }, format!("A aprovação está bloqueada. {first}")).with_action("Veja as pendências no comparador. Nada foi promovido."));
        }
        let now = util::now();
        let changed = tx.execute(
            "UPDATE asset_heads SET approved_revision_id = ?1, lock_version = lock_version + 1, updated_at = ?2 WHERE project_id = ?3 AND asset_id = ?4 AND lock_version = ?5",
            params![rev.id, now, project, rev.asset_id, input.expected_revision],
        )?;
        if changed == 0 {
            return Err(AppError::conflict("A peça mudou desde que esta tela foi carregada. Nada foi promovido."));
        }
        let (qa_run, rules_hash, candidate_hash): (String, String, String) =
            tx.query_row("SELECT id, rules_hash, candidate_hash FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1", [project, rev.id.as_str()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let package: Option<String> = match &rev.sheet_id {
            Some(id) => tx.query_row("SELECT package_hash FROM sheets WHERE project_id = ?1 AND id = ?2", [project, id.as_str()], |r| r.get(0)).optional()?.flatten(),
            None => None,
        };
        let manifest = json!({
            "schemaVersion": 1, "assetId": rev.asset_id, "revisionId": rev.id, "version": rev.version, "kind": rev.kind, "attempt": rev.attempt,
            "blendSha256": rev.blend_digest, "glbSha256": rev.glb_digest, "views": rev.views, "baseRevisionId": rev.parent_revision_id,
            "sheetId": rev.sheet_id, "packageSha256": package, "qaRunId": qa_run, "rulesSha256": rules_hash, "candidateSha256": candidate_hash,
            "acknowledged": rev.acknowledged, "approvedAt": now, "approvedBy": "diretor",
        });
        let changed = tx.execute(
            "UPDATE revisions SET state = 'approved', approved_at = ?1, manifest = ?2, manifest_hash = ?3, updated_at = ?1 WHERE project_id = ?4 AND id = ?5 AND state = 'in_review'",
            params![now, manifest.to_string(), util::hash_json(&manifest), project, rev.id],
        )?;
        if changed == 0 {
            return Err(AppError::conflict("Esta versão já recebeu outra decisão. Nada foi promovido."));
        }
        events.push(append_event(tx, project, "revision", &rev.id, rev.version, "approved", "")?);
        events.push(append_event(tx, project, "asset", &rev.asset_id, input.expected_revision + 1, "head", "")?);
        let decision = record_decision(tx, project, &rev.asset_id, Some(&rev.id), rev.sheet_id.as_deref(), "approve", "", None, &input.request_id, &mut events)?;
        if let Some(work_id) = &rev.work_id {
            tx.execute("UPDATE works SET state = 'approved', block_reason = NULL, updated_at = ?1 WHERE project_id = ?2 AND id = ?3", params![now, project, work_id])?;
            events.push(append_event(tx, project, "work", work_id, 0, "approved", "")?);
        }
        // As outras tentativas pendentes partiram de uma base que deixou de ser a atual.
        let running = modeling::stale_pending(tx, project, &rev.asset_id, Some(&rev.id), None, "Outra versão desta peça foi aprovada. Esta tentativa partiu de uma base que não é mais a atual.", &mut events)?;
        assets::enqueue_inspect(tx, project, &rev.asset_id, &mut events)?;
        let name = asset_name(tx, project, &rev.asset_id)?;
        let text = format!("Você aprovou “{name}” v{:02}. Ela é a versão atual na biblioteca. As anteriores continuam no histórico e podem ser restauradas.", rev.version);
        say(tx, project, "status", &text, RouteRef::revision("biblioteca", &rev.asset_id, &rev.id), rev.work_id.as_deref(), &rev.asset_id, &mut events)?;
        Core::journal(tx, project, rev.work_id.as_deref(), None, "decisão", rev.attempt, "aprovada pelo diretor", None, "", &format!("v{:02}", rev.version))?;
        Ok((decision, rev.asset_id, events, running))
    })?;
    modeling::signal_cancel(core, &running);
    core.emit(events);
    core.wake_queue();
    decision_and_head(core, project, &asset_id, &decision)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreIn {
    request_id: String,
    project_id: String,
    asset_id: String,
    revision_id: String,
    expected_revision: i64,
}

pub fn restore(core: &Arc<Core>, input: RestoreIn) -> AppResult<Value> {
    check_id("Peça", &input.asset_id)?;
    check_id("Versão", &input.revision_id)?;
    let project = input.project_id.as_str();
    let seen = core.db.with(|c| store::revision(c, project, &input.revision_id))?;
    if seen.asset_id != input.asset_id {
        return Err(AppError::not_found("Versão"));
    }
    verify_files(core, project, &seen)?;
    let (decision, events, running) = core.db.tx(|tx| {
        let rev = store::revision(tx, project, &input.revision_id)?;
        let head = store::head(tx, project, &input.asset_id)?;
        if rev.asset_id != input.asset_id {
            return Err(AppError::not_found("Versão"));
        }
        if rev.state != "approved" || rev.blend_digest.is_none() {
            return Err(AppError::new("restore_unavailable", "Só uma versão que já foi aprovada pode ser restaurada."));
        }
        if head.approved_revision_id.as_deref() == Some(rev.id.as_str()) {
            return Err(AppError::new("restore_unavailable", "Esta já é a versão atual da peça."));
        }
        if head.lock_version != input.expected_revision {
            return Err(AppError::conflict("A peça mudou desde que esta tela foi carregada. Nada foi restaurado."));
        }
        if rev.blend_digest != seen.blend_digest || rev.glb_digest != seen.glb_digest {
            return Err(AppError::conflict("A versão mudou durante a restauração. Nada foi restaurado."));
        }
        let now = util::now();
        let changed = tx.execute(
            "UPDATE asset_heads SET approved_revision_id = ?1, lock_version = lock_version + 1, updated_at = ?2 WHERE project_id = ?3 AND asset_id = ?4 AND lock_version = ?5",
            params![rev.id, now, project, input.asset_id, input.expected_revision],
        )?;
        if changed == 0 {
            return Err(AppError::conflict("A peça mudou desde que esta tela foi carregada. Nada foi restaurado."));
        }
        let mut events = vec![append_event(tx, project, "asset", &input.asset_id, input.expected_revision + 1, "head", "")?];
        let decision = record_decision(tx, project, &input.asset_id, Some(&rev.id), rev.sheet_id.as_deref(), "restore", "", None, &input.request_id, &mut events)?;
        let running = modeling::stale_pending(tx, project, &input.asset_id, None, None, "A versão atual desta peça foi trocada por uma restauração. Esta tentativa partiu de outra base.", &mut events)?;
        assets::enqueue_inspect(tx, project, &input.asset_id, &mut events)?;
        let name = asset_name(tx, project, &input.asset_id)?;
        let text = format!("Restaurei “{name}” para a v{:02}, a seu pedido. Nenhuma versão foi apagada: todas continuam no histórico.", rev.version);
        say(tx, project, "status", &text, RouteRef::revision("biblioteca", &input.asset_id, &rev.id), None, &input.asset_id, &mut events)?;
        Core::journal(tx, project, None, None, "decisão", 1, "versão restaurada pelo diretor", None, "", &format!("v{:02}", rev.version))?;
        Ok((decision, events, running))
    })?;
    modeling::signal_cancel(core, &running);
    core.emit(events);
    core.wake_queue();
    decision_and_head(core, project, &input.asset_id, &decision)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReportIn {
    project_id: String,
    qa_run_id: String,
}

pub fn get_report(core: &Arc<Core>, input: ReportIn) -> AppResult<QaRunView> {
    check_id("Laudo", &input.qa_run_id)?;
    core.db.with(|c| snapshot::qa_run_view(c, &input.project_id, &input.qa_run_id))
}
