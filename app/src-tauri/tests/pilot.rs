//! Critério P01 e diário local (R12): seis sessões sintéticas, pares, fórmula e CSV conforme docs/PILOT.md.
//! Os dados daqui são sintéticos e rotulados como teste. Não são medição de eficácia.

mod common;

use common::Studio;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use vultorstudio_lib::commands::pilot::PILOT_COLUMNS;

fn f(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

/// Leitor de CSV suficiente para conferir o arquivo exportado: aspas, aspas duplicadas e CRLF.
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match (ch, quoted) {
            ('"', true) if chars.peek() == Some(&'"') => {
                chars.next();
                cell.push('"');
            }
            ('"', _) => quoted = !quoted,
            (',', false) => row.push(std::mem::take(&mut cell)),
            ('\r', false) => {}
            ('\n', false) => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
            }
            (other, _) => cell.push(other),
        }
    }
    assert!(cell.is_empty() && row.is_empty() && !quoted, "o arquivo termina em linha completa");
    rows
}

fn run(pair: &str, mode: &str, order: &str, active_minutes: f64, notes: &str) -> Value {
    json!({
        "id": null,
        "pairId": pair,
        "mode": mode,
        "order": order,
        "sourceHash": "f32aa88e-sintetico",
        "briefId": format!("briefing-{pair}"),
        "model": "sem modelo (sessão sintética)",
        "toolVersion": "Blender 5.2.1",
        "attempts": 1,
        "activeSeconds": active_minutes * 60.0,
        "elapsedSeconds": active_minutes * 60.0 + 95.0,
        "costValue": null,
        "costUnit": "",
        "qa": "pass",
        "creativeVerdict": "empate",
        "originalUnchanged": true,
        "notes": notes,
        "synthetic": true
    })
}

fn csv_dir(studio: &Studio, dir: &Path) -> String {
    studio.core.register_selection("csv_dir", dir).unwrap().token
}

#[test]
fn p01_six_synthetic_sessions_export_with_pairs_formula_and_test_label() {
    let studio = Studio::new();
    let project = studio.project("Piloto sintético");
    let out = tempfile::Builder::new().prefix("vs piloto d'água ").tempdir().unwrap();

    // Exemplo de docs/PILOT.md: 10→7, 10→6 e 10→9 minutos, ordem A/B, B/A, A/B.
    let sessions = [
        ("par-1", "direto", "A/B", 10.0, "=HYPERLINK(\"http://exemplo.invalid\";\"clique\")"),
        ("par-1", "estudio", "A/B", 7.0, "+SOMA(1;2), com vírgula e \"aspas\""),
        ("par-2", "estudio", "B/A", 6.0, "-1+1"),
        ("par-2", "direto", "B/A", 10.0, "@cmd"),
        ("par-3", "direto", "A/B", 10.0, "linha 1\nlinha 2"),
        ("par-3", "estudio", "A/B", 9.0, "sem observações"),
    ];
    for (pair, mode, order, minutes, notes) in sessions {
        let saved = studio.ok("save_pilot_run", json!({"projectId": project, "run": run(pair, mode, order, minutes, notes)}));
        assert!(saved["id"].is_string() && saved["synthetic"] == true);
    }

    // Pares e fórmula: redução = 100 × (direto − estúdio) / direto, com tempo ativo. Mediana, nunca média.
    let pilot = studio.snap(&project)["pilot"].clone();
    assert_eq!(pilot["runs"].as_array().unwrap().len(), 6);
    let pairs = pilot["pairs"].as_array().unwrap();
    assert_eq!(pairs.len(), 3);
    for (pair, expected) in pairs.iter().zip([30.0, 40.0, 10.0]) {
        assert_eq!(pair["valid"], true, "{pair}");
        assert!((f(&pair["reductionPct"]) - expected).abs() < 1e-9, "{pair}");
        assert_eq!(f(&pair["directSeconds"]), 600.0);
    }
    assert!((f(&pilot["medianReductionPct"]) - 30.0).abs() < 1e-9, "mediana 30%, e não a média 26,67%");
    assert_eq!(pilot["syntheticOnly"], true);
    let note = pilot["note"].as_str().unwrap();
    assert!(note.contains("sintéticos") && note.contains("Não são conclusão de eficácia"), "{note}");

    // Exportação local, em pasta escolhida, sem sobrescrever.
    let first = studio.ok("export_pilot_csv", json!({"projectId": project, "selectionToken": csv_dir(&studio, out.path())}));
    assert_eq!(first["rows"], 6);
    let path = PathBuf::from(first["destLabel"].as_str().unwrap());
    assert_eq!(path.parent(), Some(out.path()));
    let second = studio.ok("export_pilot_csv", json!({"projectId": project, "selectionToken": csv_dir(&studio, out.path())}));
    assert_ne!(first["destLabel"], second["destLabel"], "arquivo novo a cada exportação");
    assert_eq!(std::fs::read_dir(out.path()).unwrap().count(), 2);

    let bytes = std::fs::read(&path).unwrap();
    assert!(bytes.starts_with(&[0xEF, 0xBB, 0xBF]), "UTF-8 com BOM para a planilha");
    let text = String::from_utf8(bytes).unwrap();
    assert_eq!(text.matches("\r\n").count(), 7, "cabeçalho e seis linhas em CRLF");
    let rows = parse_csv(text.trim_start_matches('\u{feff}'));
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[0], PILOT_COLUMNS, "colunas na ordem de docs/PILOT.md");
    let column = |name: &str| PILOT_COLUMNS.iter().position(|c| *c == name).unwrap();
    for row in &rows[1..] {
        assert_eq!(row.len(), PILOT_COLUMNS.len());
        assert_eq!(row[column("projectId")], project);
        assert_eq!(row[column("synthetic")], "sim", "toda linha leva o rótulo de teste");
        assert_eq!(row[column("costValue")], "", "custo desconhecido fica em branco");
        assert_eq!(row[column("originalUnchanged")], "sim");
        // Campos livres não podem começar uma fórmula na planilha.
        for cell in row {
            assert!(!cell.starts_with(['=', '+', '-', '@', '\t']), "fórmula não neutralizada: {cell}");
        }
    }
    assert_eq!(rows[1][column("notes")], "'=HYPERLINK(\"http://exemplo.invalid\";\"clique\")");
    assert_eq!(rows[5][column("notes")], "linha 1 linha 2");

    // A fórmula conferida a partir do próprio arquivo exportado.
    let seconds = |pair: &str, mode: &str| -> f64 { rows[1..].iter().find(|r| r[column("pairId")] == pair && r[column("mode")] == mode).unwrap()[column("activeSeconds")].parse().unwrap() };
    let mut reductions: Vec<f64> = ["par-1", "par-2", "par-3"].iter().map(|p| 100.0 * (seconds(p, "direto") - seconds(p, "estudio")) / seconds(p, "direto")).collect();
    assert_eq!(reductions, [30.0, 40.0, 10.0]);
    reductions.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert_eq!(reductions[1], 30.0);
    if let Some(dir) = std::env::var_os("VS_EVIDENCE_DIR") {
        let dir = PathBuf::from(dir).join("p01");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(&path, dir.join("piloto-seis-sessoes-sinteticas.csv")).unwrap();
        Studio::evidence_json("p01", "resumo.json", &pilot);
    }

    // Par inválido não entra na mediana: direto zero, dado ausente e sessão sem par.
    let mut zero = run("par-4", "direto", "A/B", 0.0, "");
    zero["elapsedSeconds"] = json!(0);
    studio.ok("save_pilot_run", json!({"projectId": project, "run": zero}));
    studio.ok("save_pilot_run", json!({"projectId": project, "run": run("par-4", "estudio", "A/B", 5.0, "")}));
    let mut missing = run("par-5", "direto", "B/A", 10.0, "");
    missing["activeSeconds"] = Value::Null;
    studio.ok("save_pilot_run", json!({"projectId": project, "run": missing}));
    studio.ok("save_pilot_run", json!({"projectId": project, "run": run("par-5", "estudio", "B/A", 5.0, "")}));
    studio.ok("save_pilot_run", json!({"projectId": project, "run": run("par-6", "estudio", "A/B", 5.0, "")}));
    let pilot = studio.snap(&project)["pilot"].clone();
    let invalid: Vec<&Value> = pilot["pairs"].as_array().unwrap().iter().filter(|p| p["valid"] == false).collect();
    assert_eq!(invalid.len(), 3);
    assert!(invalid.iter().all(|p| p["reductionPct"].is_null() && p["reason"].as_str().is_some_and(|r| !r.is_empty())), "{invalid:?}");
    assert!((f(&pilot["medianReductionPct"]) - 30.0).abs() < 1e-9);

    // Sessão real e sintética não se misturam: com um par real válido, só ele conta, e o rótulo muda.
    for (mode, minutes) in [("direto", 20.0), ("estudio", 15.0)] {
        let mut real = run("par-real", mode, "A/B", minutes, "");
        real["synthetic"] = json!(false);
        studio.ok("save_pilot_run", json!({"projectId": project, "run": real}));
    }
    let pilot = studio.snap(&project)["pilot"].clone();
    assert!((f(&pilot["medianReductionPct"]) - 25.0).abs() < 1e-9);
    assert_eq!(pilot["syntheticOnly"], false);

    // Entradas inválidas são recusadas e não gravam nada.
    let stored = pilot["runs"].as_array().unwrap().len();
    let mut bad_mode = run("par-7", "direto", "A/B", 1.0, "");
    bad_mode["mode"] = json!("magia");
    let mut negative = run("par-7", "direto", "A/B", 1.0, "");
    negative["activeSeconds"] = json!(-5);
    let mut long_notes = run("par-7", "direto", "A/B", 1.0, "");
    long_notes["notes"] = json!("x".repeat(1001));
    for bad in [bad_mode, negative, long_notes] {
        assert_eq!(studio.err("save_pilot_run", json!({"projectId": project, "run": bad})).code, "invalid_input");
    }
    assert_eq!(studio.snap(&project)["pilot"]["runs"].as_array().unwrap().len(), stored);
    // Outro projeto não enxerga estas sessões.
    let other = studio.project("Outro");
    assert!(studio.snap(&other)["pilot"]["runs"].as_array().unwrap().is_empty());

    // Apagar uma sessão: só no projeto dela e uma vez só. Sem o par real, a mediana volta a ser a das sintéticas.
    let real: Vec<String> = pilot["runs"].as_array().unwrap().iter().filter(|r| r["synthetic"] == false).map(|r| r["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(real.len(), 2);
    assert_eq!(studio.ok("delete_pilot_run", json!({"projectId": other, "runId": real[0]}))["removed"], false, "sessão de outro projeto");
    for id in &real {
        assert_eq!(studio.ok("delete_pilot_run", json!({"projectId": project, "runId": id}))["removed"], true);
    }
    assert_eq!(studio.ok("delete_pilot_run", json!({"projectId": project, "runId": real[0]}))["removed"], false, "apagar duas vezes");
    let pilot = studio.snap(&project)["pilot"].clone();
    assert_eq!(pilot["runs"].as_array().unwrap().len(), stored - 2);
    assert_eq!(pilot["syntheticOnly"], true);
    assert!((f(&pilot["medianReductionPct"]) - 30.0).abs() < 1e-9);
}

#[test]
fn r12_journal_records_steps_and_exports_csv() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars");
    let out = tempfile::tempdir().unwrap();
    let exported = studio.ok("export_journal_csv", json!({"projectId": project, "selectionToken": csv_dir(&studio, out.path())}));
    let rows_count = exported["rows"].as_u64().unwrap();
    assert!(rows_count >= 2, "importação, inspeção e render da base no diário: {exported}");
    let text = String::from_utf8(std::fs::read(exported["destLabel"].as_str().unwrap()).unwrap()).unwrap();
    let rows = parse_csv(text.trim_start_matches('\u{feff}'));
    assert_eq!(rows[0], ["projectId", "id", "workId", "jobId", "step", "attempt", "outcome", "durationMs", "consumption", "errorCode", "detail", "createdAt"]);
    assert_eq!(rows.len() as u64, rows_count + 1);
    assert!(rows[1..].iter().all(|r| r[0] == project && !r[4].is_empty() && !r[11].is_empty()));
    assert!(rows[1..].iter().any(|r| r[7].parse::<u64>().is_ok()), "há etapa com duração medida");
    // O mesmo diário aparece no snapshot, sem telemetria: só linhas locais do projeto.
    let journal = studio.snap(&project)["journal"].as_array().unwrap().len() as u64;
    assert!(journal >= 2 && journal <= rows_count);
}
