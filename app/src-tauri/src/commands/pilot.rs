//! Piloto de eficácia (docs/PILOT.md) e diário local: registro de sessões, pares, mediana e CSV.
//! Nada aqui sai da máquina: os arquivos vão para uma pasta local escolhida pelo diretor.

use super::check_id;
use super::dto::{PilotPair, PilotRun, PilotView};
use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::storage::append_event;
use crate::util;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const PILOT_COLUMNS: [&str; 18] =
    ["projectId", "pairId", "mode", "order", "sourceHash", "briefId", "model", "toolVersion", "attempts", "activeSeconds", "elapsedSeconds", "costValue", "costUnit", "qa", "creativeVerdict", "originalUnchanged", "notes", "synthetic"];
const JOURNAL_COLUMNS: [&str; 12] = ["projectId", "id", "workId", "jobId", "step", "attempt", "outcome", "durationMs", "consumption", "errorCode", "detail", "createdAt"];

fn runs(c: &Connection, project_id: &str) -> AppResult<Vec<PilotRun>> {
    let mut stmt = c.prepare(
        "SELECT id, pair_id, mode, ord, source_hash, brief_id, model, tool_version, attempts, active_seconds, elapsed_seconds, cost_value, cost_unit, qa, creative_verdict, original_unchanged, notes, synthetic, created_at
         FROM pilot_runs WHERE project_id = ?1 ORDER BY created_at, rowid",
    )?;
    let rows = stmt.query_map([project_id], |r| {
        Ok(PilotRun {
            id: Some(r.get(0)?),
            pair_id: r.get(1)?,
            mode: r.get(2)?,
            order: r.get(3)?,
            source_hash: r.get(4)?,
            brief_id: r.get(5)?,
            model: r.get(6)?,
            tool_version: r.get(7)?,
            attempts: r.get(8)?,
            active_seconds: r.get(9)?,
            elapsed_seconds: r.get(10)?,
            cost_value: r.get(11)?,
            cost_unit: r.get(12)?,
            qa: r.get(13)?,
            creative_verdict: r.get(14)?,
            original_unchanged: r.get::<_, Option<i64>>(15)?.map(|v| v != 0),
            notes: r.get(16)?,
            synthetic: r.get::<_, i64>(17)? != 0,
            created_at: Some(r.get(18)?),
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Mediana. Com número par de valores, o ponto médio dos dois centrais. Nunca a média do conjunto.
pub fn median(values: &[f64]) -> Option<f64> {
    let mut sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return None;
    }
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = sorted.len();
    Some(if n % 2 == 1 { sorted[n / 2] } else { (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0 })
}

/// Pares e mediana conforme docs/PILOT.md: redução = 100 × (direto − estúdio) / direto, com tempo ativo.
pub fn summarize(runs: Vec<PilotRun>) -> PilotView {
    let mut order: Vec<String> = Vec::new();
    for run in &runs {
        if !order.contains(&run.pair_id) {
            order.push(run.pair_id.clone());
        }
    }
    let mut pairs = Vec::new();
    let mut real = Vec::new();
    let mut synthetic = Vec::new();
    for pair_id in order {
        let of = |mode: &str| runs.iter().filter(|r| r.pair_id == pair_id && r.mode == mode).collect::<Vec<_>>();
        let (direct, studio) = (of("direto"), of("estudio"));
        let direct_seconds = direct.first().and_then(|r| r.active_seconds);
        let studio_seconds = studio.first().and_then(|r| r.active_seconds);
        let reason = if direct.is_empty() {
            Some("Falta a sessão do fluxo direto.")
        } else if studio.is_empty() {
            Some("Falta a sessão do estúdio.")
        } else if direct.len() > 1 || studio.len() > 1 {
            Some("Há mais de uma sessão do mesmo modo neste par.")
        } else if direct[0].synthetic != studio[0].synthetic {
            Some("O par mistura sessão sintética com sessão real.")
        } else {
            match (direct_seconds, studio_seconds) {
                (None, _) | (_, None) => Some("Falta o tempo ativo de uma das sessões."),
                (Some(d), Some(s)) if !d.is_finite() || !s.is_finite() || s < 0.0 => Some("Tempo ativo inválido."),
                (Some(d), _) if d <= 0.0 => Some("O tempo ativo do fluxo direto é zero."),
                _ => None,
            }
        };
        let reduction = match (reason, direct_seconds, studio_seconds) {
            (None, Some(d), Some(s)) => Some(100.0 * (d - s) / d),
            _ => None,
        };
        if let Some(value) = reduction {
            if direct[0].synthetic { synthetic.push(value) } else { real.push(value) }
        }
        pairs.push(PilotPair { pair_id, direct_seconds, studio_seconds, reduction_pct: reduction, valid: reduction.is_some(), reason: reason.map(String::from) });
    }
    let all_synthetic = !runs.is_empty() && runs.iter().all(|r| r.synthetic);
    let (median_reduction_pct, synthetic_only, note) = if !real.is_empty() {
        let mut note = "Mediana das reduções de tempo ativo dos pares válidos com sessões reais. Redução por par = 100 × (direto − estúdio) / direto.".to_string();
        if !synthetic.is_empty() {
            note.push_str(" Os pares sintéticos ficaram fora da mediana.");
        }
        (median(&real), false, note)
    } else if !synthetic.is_empty() {
        (median(&synthetic), true, "Dados sintéticos de teste: conferem a fórmula e os pares. Não são conclusão de eficácia.".to_string())
    } else if runs.is_empty() {
        (None, false, "Nenhuma sessão registrada. Cada par pede uma sessão no fluxo direto e uma no estúdio, com o tempo de atenção ativa.".to_string())
    } else {
        (None, all_synthetic, "Ainda não há par válido: cada par precisa de uma sessão direta e uma do estúdio, com tempo ativo, e o tempo direto maior que zero.".to_string())
    };
    PilotView { runs, pairs, median_reduction_pct, synthetic_only, note }
}

pub fn view(c: &Connection, project_id: &str) -> AppResult<PilotView> {
    Ok(summarize(runs(c, project_id)?))
}

fn seconds(field: &str, value: Option<f64>) -> AppResult<()> {
    match value {
        Some(v) if !(v.is_finite() && (0.0..=10_000_000.0).contains(&v)) => Err(AppError::invalid(format!("{field} precisa ser um número de segundos entre 0 e 10.000.000."))),
        _ => Ok(()),
    }
}

fn validate(run: &PilotRun) -> AppResult<String> {
    let pair = util::check_name("Par", &run.pair_id, 40)?;
    if run.mode != "direto" && run.mode != "estudio" {
        return Err(AppError::invalid("Modo da sessão desconhecido."));
    }
    for (field, text, max) in [
        ("Ordem", &run.order, 20),
        ("Hash da fonte", &run.source_hash, 128),
        ("Briefing", &run.brief_id, 80),
        ("Modelo", &run.model, 120),
        ("Versão das ferramentas", &run.tool_version, 120),
        ("Unidade de custo", &run.cost_unit, 20),
        ("QA", &run.qa, 40),
        ("Veredito criativo", &run.creative_verdict, 40),
        ("Notas", &run.notes, 1000),
    ] {
        util::check_text(field, text, max)?;
    }
    if !(0..=99).contains(&run.attempts) {
        return Err(AppError::invalid("Tentativas precisam ficar entre 0 e 99."));
    }
    seconds("Tempo ativo", run.active_seconds)?;
    seconds("Tempo total", run.elapsed_seconds)?;
    if let Some(cost) = run.cost_value
        && !(cost.is_finite() && cost >= 0.0)
    {
        return Err(AppError::invalid("Custo precisa ser um número maior ou igual a zero, ou ficar em branco quando desconhecido."));
    }
    Ok(pair)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    run: PilotRun,
}

pub fn save_run(core: &Arc<Core>, input: SaveIn) -> AppResult<PilotRun> {
    let run = &input.run;
    let pair = validate(run)?;
    let id = match &run.id {
        Some(id) => {
            check_id("Sessão", id)?;
            id.clone()
        }
        None => util::new_id(),
    };
    let events = core.db.tx(|tx| {
        Core::require_project(tx, &input.project_id)?;
        let unchanged = run.original_unchanged.map(|v| v as i64);
        if run.id.is_some() {
            let changed = tx.execute(
                "UPDATE pilot_runs SET pair_id = ?1, mode = ?2, ord = ?3, source_hash = ?4, brief_id = ?5, model = ?6, tool_version = ?7, attempts = ?8, active_seconds = ?9, elapsed_seconds = ?10, cost_value = ?11, cost_unit = ?12, qa = ?13,
                 creative_verdict = ?14, original_unchanged = ?15, notes = ?16, synthetic = ?17 WHERE project_id = ?18 AND id = ?19",
                params![
                    pair, run.mode, run.order.trim(), run.source_hash.trim(), run.brief_id.trim(), run.model.trim(), run.tool_version.trim(), run.attempts, run.active_seconds, run.elapsed_seconds, run.cost_value, run.cost_unit.trim(),
                    run.qa.trim(), run.creative_verdict.trim(), unchanged, run.notes.trim(), run.synthetic as i64, input.project_id, id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::not_found("Sessão do piloto"));
            }
        } else {
            tx.execute(
                "INSERT INTO pilot_runs (project_id, id, pair_id, mode, ord, source_hash, brief_id, model, tool_version, attempts, active_seconds, elapsed_seconds, cost_value, cost_unit, qa, creative_verdict, original_unchanged, notes, synthetic, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
                params![
                    input.project_id, id, pair, run.mode, run.order.trim(), run.source_hash.trim(), run.brief_id.trim(), run.model.trim(), run.tool_version.trim(), run.attempts, run.active_seconds, run.elapsed_seconds, run.cost_value,
                    run.cost_unit.trim(), run.qa.trim(), run.creative_verdict.trim(), unchanged, run.notes.trim(), run.synthetic as i64, util::now()
                ],
            )?;
        }
        Ok(vec![append_event(tx, &input.project_id, "pilot", &id, 0, "saved", "")?])
    })?;
    core.emit(events);
    core.db.with(|c| runs(c, &input.project_id)?.into_iter().find(|r| r.id.as_deref() == Some(id.as_str())).ok_or_else(|| AppError::not_found("Sessão do piloto")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    run_id: String,
}

pub fn delete_run(core: &Arc<Core>, input: DeleteIn) -> AppResult<Value> {
    check_id("Sessão", &input.run_id)?;
    let (removed, events) = core.db.tx(|tx| {
        let removed = tx.execute("DELETE FROM pilot_runs WHERE project_id = ?1 AND id = ?2", params![input.project_id, input.run_id])? > 0;
        let events = if removed { vec![append_event(tx, &input.project_id, "pilot", &input.run_id, 0, "removed", "")?] } else { Vec::new() };
        Ok((removed, events))
    })?;
    core.emit(events);
    Ok(json!({"removed": removed}))
}

fn number(value: Option<f64>) -> String {
    match value {
        Some(v) if v.fract() == 0.0 && v.abs() < 1e15 => format!("{}", v as i64),
        Some(v) => format!("{v}"),
        None => String::new(),
    }
}

fn yes_no(value: bool) -> String {
    if value { "sim".into() } else { "não".into() }
}

/// Linhas do CSV do piloto, na ordem de colunas de docs/PILOT.md. Custo desconhecido fica em branco.
pub fn pilot_rows(project_id: &str, runs: &[PilotRun]) -> Vec<Vec<String>> {
    runs.iter()
        .map(|r| {
            vec![
                project_id.to_string(),
                r.pair_id.clone(),
                r.mode.clone(),
                r.order.clone(),
                r.source_hash.clone(),
                r.brief_id.clone(),
                r.model.clone(),
                r.tool_version.clone(),
                r.attempts.to_string(),
                number(r.active_seconds),
                number(r.elapsed_seconds),
                number(r.cost_value),
                r.cost_unit.clone(),
                r.qa.clone(),
                r.creative_verdict.clone(),
                r.original_unchanged.map(yes_no).unwrap_or_default(),
                r.notes.clone(),
                yes_no(r.synthetic),
            ]
        })
        .collect()
}

/// Texto do CSV: UTF-8 com BOM, CRLF e fórmulas neutralizadas em toda célula.
pub fn csv_text(header: &[&str], rows: &[Vec<String>]) -> String {
    let mut text = String::from("\u{feff}");
    text.push_str(&util::csv_row(&header.iter().map(|h| h.to_string()).collect::<Vec<_>>()));
    text.push_str("\r\n");
    for row in rows {
        text.push_str(&util::csv_row(row));
        text.push_str("\r\n");
    }
    text
}

/// Pasta de destino: a escolhida agora, a do projeto, ou a pasta padrão de exportações.
fn dest_dir(core: &Arc<Core>, project_id: &str, token: Option<&str>) -> AppResult<(PathBuf, String)> {
    let (name, chosen): (String, Option<String>) =
        core.db.with(|c| c.query_row("SELECT name, export_dir FROM projects WHERE id = ?1", [project_id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.ok_or_else(|| AppError::not_found("Projeto")))?;
    let dir = match token {
        Some(token) => {
            let dir = core.take_selection(token, "csv_dir")?;
            if !dir.is_dir() {
                return Err(AppError::new("path_refused", "A pasta escolhida não existe mais.").with_action("Escolha outra pasta."));
            }
            dir
        }
        None => match chosen.map(PathBuf::from).filter(|p| p.is_dir()) {
            // A pasta guardada no projeto é conferida de novo: pode ter virado atalho para outro lugar.
            Some(dir) => util::check_local_path(&dir)?,
            None => {
                std::fs::create_dir_all(&core.env.export_root)?;
                core.env.export_root.clone()
            }
        },
    };
    Ok((dir, name))
}

/// Grava um arquivo novo. Nunca sobrescreve: com nome repetido, acrescenta um sufixo.
fn write_new(dir: &Path, stem: &str, text: &str) -> AppResult<PathBuf> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    for index in 1..=50 {
        let name = if index == 1 { format!("{stem}-{stamp}.csv") } else { format!("{stem}-{stamp}-{index}.csv") };
        let path = dir.join(name);
        util::ensure_inside(dir, &path)?;
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(text.as_bytes())?;
                file.sync_all()?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(AppError::new("io_error", "Não foi possível criar um arquivo novo na pasta escolhida.").with_action("Escolha outra pasta."))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    selection_token: Option<String>,
}

pub fn export_pilot_csv(core: &Arc<Core>, input: ExportIn) -> AppResult<Value> {
    let (dir, name) = dest_dir(core, &input.project_id, input.selection_token.as_deref())?;
    let list = core.db.with(|c| runs(c, &input.project_id))?;
    let rows = pilot_rows(&input.project_id, &list);
    let path = write_new(&dir, &format!("vultorstudio-piloto-{}", util::slug(&name)), &csv_text(&PILOT_COLUMNS, &rows))?;
    Ok(json!({"destLabel": path.to_string_lossy(), "rows": rows.len()}))
}

pub fn export_journal_csv(core: &Arc<Core>, input: ExportIn) -> AppResult<Value> {
    let (dir, name) = dest_dir(core, &input.project_id, input.selection_token.as_deref())?;
    let rows: Vec<Vec<String>> = core.db.with(|c| {
        let mut stmt = c.prepare("SELECT id, work_id, job_id, step, attempt, outcome, duration_ms, consumption, error_code, detail, created_at FROM journal WHERE project_id = ?1 ORDER BY id")?;
        let rows = stmt.query_map([input.project_id.as_str()], |r| {
            Ok(vec![
                input.project_id.clone(),
                r.get::<_, i64>(0)?.to_string(),
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?.to_string(),
                r.get::<_, String>(5)?,
                r.get::<_, Option<i64>>(6)?.map(|v| v.to_string()).unwrap_or_default(),
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
            ])
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    })?;
    let path = write_new(&dir, &format!("vultorstudio-diario-{}", util::slug(&name)), &csv_text(&JOURNAL_COLUMNS, &rows))?;
    Ok(json!({"destLabel": path.to_string_lossy(), "rows": rows.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(pair: &str, mode: &str, active: Option<f64>, synthetic: bool) -> PilotRun {
        PilotRun {
            id: Some(util::new_id()),
            pair_id: pair.into(),
            mode: mode.into(),
            order: "A/B".into(),
            source_hash: String::new(),
            brief_id: String::new(),
            model: String::new(),
            tool_version: String::new(),
            attempts: 1,
            active_seconds: active,
            elapsed_seconds: None,
            cost_value: None,
            cost_unit: String::new(),
            qa: "pass".into(),
            creative_verdict: "empate".into(),
            original_unchanged: Some(true),
            notes: String::new(),
            synthetic,
            created_at: None,
        }
    }

    #[test]
    fn synthetic_example_from_pilot_doc_gives_30_40_10_and_median_30_p01() {
        let runs = vec![
            run("1", "direto", Some(600.0), true),
            run("1", "estudio", Some(420.0), true),
            run("2", "estudio", Some(360.0), true),
            run("2", "direto", Some(600.0), true),
            run("3", "direto", Some(600.0), true),
            run("3", "estudio", Some(540.0), true),
        ];
        let view = summarize(runs);
        let reductions: Vec<f64> = view.pairs.iter().map(|p| p.reduction_pct.unwrap()).collect();
        assert!((reductions[0] - 30.0).abs() < 1e-9 && (reductions[1] - 40.0).abs() < 1e-9 && (reductions[2] - 10.0).abs() < 1e-9);
        assert!((view.median_reduction_pct.unwrap() - 30.0).abs() < 1e-9);
        // A média seria 26,67: a mediana não pode ser trocada por ela.
        assert!((view.median_reduction_pct.unwrap() - 80.0 / 3.0).abs() > 1.0);
        assert!(view.synthetic_only);
        assert!(view.note.contains("Não são conclusão de eficácia"));
    }

    #[test]
    fn zero_direct_time_or_missing_data_invalidates_the_pair_p01() {
        let view = summarize(vec![
            run("zero", "direto", Some(0.0), false),
            run("zero", "estudio", Some(10.0), false),
            run("sem-tempo", "direto", None, false),
            run("sem-tempo", "estudio", Some(10.0), false),
            run("so-direto", "direto", Some(10.0), false),
            run("misto", "direto", Some(10.0), true),
            run("misto", "estudio", Some(5.0), false),
            run("duplo", "direto", Some(10.0), false),
            run("duplo", "direto", Some(12.0), false),
            run("duplo", "estudio", Some(5.0), false),
        ]);
        assert!(view.pairs.iter().all(|p| !p.valid && p.reduction_pct.is_none() && p.reason.is_some()));
        assert_eq!(view.median_reduction_pct, None);
        assert!(!view.synthetic_only);
    }

    #[test]
    fn real_pairs_are_never_mixed_with_synthetic_ones() {
        let view = summarize(vec![run("real", "direto", Some(100.0), false), run("real", "estudio", Some(50.0), false), run("teste", "direto", Some(100.0), true), run("teste", "estudio", Some(90.0), true)]);
        assert_eq!(view.median_reduction_pct, Some(50.0));
        assert!(!view.synthetic_only);
        assert!(view.note.contains("sintéticos ficaram fora"));
        // Estúdio mais lento dá redução negativa, sem truncar.
        let worse = summarize(vec![run("p", "direto", Some(100.0), false), run("p", "estudio", Some(150.0), false)]);
        assert_eq!(worse.pairs[0].reduction_pct, Some(-50.0));
    }

    #[test]
    fn median_of_even_count_is_the_midpoint() {
        assert_eq!(median(&[10.0, 40.0, 30.0, 20.0]), Some(25.0));
        assert_eq!(median(&[]), None);
    }

    #[test]
    fn csv_has_the_documented_columns_and_neutralizes_formulas_p01() {
        let mut risky = run("=1+1", "direto", Some(600.0), true);
        risky.notes = "@SUM(A1:A2), com vírgula e \"aspas\"".into();
        risky.cost_unit = "+cmd|' /C calc'!A0".into();
        let text = csv_text(&PILOT_COLUMNS, &pilot_rows("p-1", &[risky]));
        assert!(text.starts_with('\u{feff}'));
        let mut lines = text.trim_start_matches('\u{feff}').split("\r\n");
        assert_eq!(lines.next().unwrap(), "projectId,pairId,mode,order,sourceHash,briefId,model,toolVersion,attempts,activeSeconds,elapsedSeconds,costValue,costUnit,qa,creativeVerdict,originalUnchanged,notes,synthetic");
        let row = lines.next().unwrap();
        assert!(row.starts_with("p-1,'=1+1,direto,A/B,"));
        assert!(row.contains(",600,,,'+cmd|' /C calc'!A0,"));
        assert!(row.contains("\"'@SUM(A1:A2), com vírgula e \"\"aspas\"\"\""));
        assert!(row.ends_with(",sim"));
    }
}
