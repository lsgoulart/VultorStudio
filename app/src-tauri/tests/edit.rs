//! Jornada B e critérios B01–B05: ajuste de escala de um prop rígido com QA independente.
//! Tudo passa pela camada de comandos, com SQLite e Blender reais. Os estímulos de falha vêm de
//! `tests/blender/mutate.py` e de `jobs::Fault`, que só existem em teste.

mod common;

use common::Studio;
use serde_json::{Value, json};
use std::path::Path;
use vultorstudio_lib::error::{AppError, AppResult};
use vultorstudio_lib::jobs::Fault;

const REQUEST: &str = "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem";
const ALL_RULES: usize = 12;

fn f(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn sha(path: &Path) -> String {
    vultorstudio_lib::util::sha256_file(path).expect("hash do arquivo").0
}

/// Estímulo aplicado na candidata logo depois do worker de escala.
fn mutation(name: &str, args: Value) -> Fault {
    let mut merged = json!({"fileName": "mutated.blend"});
    for (key, value) in args.as_object().expect("args em objeto") {
        merged[key] = value.clone();
    }
    Fault::MutateCandidate { script: common::test_scripts().join("mutate.py"), mutation: name.into(), args: merged }
}

fn head_revision(snap: &Value, asset: &str) -> String {
    Studio::asset(snap, asset)["head"]["approvedRevisionId"].as_str().expect("versão atual").to_string()
}

fn head_lock(snap: &Value, asset: &str) -> i64 {
    Studio::asset(snap, asset)["head"]["lockVersion"].as_i64().expect("lockVersion")
}

/// Laudos de uma versão, do mais antigo para o mais novo.
fn runs_of(snap: &Value, revision: &str) -> Vec<Value> {
    snap["qaRuns"].as_array().unwrap().iter().filter(|r| r["revisionId"] == revision).cloned().collect()
}

fn last_run(snap: &Value, revision: &str) -> Value {
    runs_of(snap, revision).pop().unwrap_or_else(|| panic!("sem laudo para a versão {revision}: {}", snap["jobs"]))
}

fn check<'a>(run: &'a Value, rule: &str) -> &'a Value {
    run["checks"].as_array().unwrap().iter().find(|c| c["ruleId"] == rule).unwrap_or_else(|| panic!("regra {rule} ausente do laudo: {run}"))
}

/// Regras que não passaram, em ordem alfabética.
fn failed(run: &Value) -> Vec<String> {
    let mut out: Vec<String> = run["checks"].as_array().unwrap().iter().filter(|c| c["verdict"] != "pass").map(|c| c["ruleId"].as_str().unwrap().to_string()).collect();
    out.sort();
    out
}

fn try_approve(studio: &Studio, project: &str, asset: &str, revision: &str) -> AppResult<Value> {
    let lock = head_lock(&studio.snap(project), asset);
    studio.cmd("approve_revision", json!({"projectId": project, "revisionId": revision, "expectedRevision": lock}))
}

/// A aprovação por comando direto falha e nada é promovido.
fn assert_blocked(studio: &Studio, project: &str, asset: &str, revision: &str) -> AppError {
    let before = studio.snap(project);
    let error = match try_approve(studio, project, asset, revision) {
        Ok(value) => panic!("a aprovação deveria falhar, devolveu {value}"),
        Err(error) => error,
    };
    let after = studio.snap(project);
    assert_eq!(Studio::asset(&after, asset)["head"], Studio::asset(&before, asset)["head"], "a versão atual mudou numa aprovação recusada");
    assert_ne!(Studio::revision(&after, revision)["state"], "approved");
    let approvals: i64 = studio.query("SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND revision_id = ?2 AND kind = 'approve'", &[&project, &revision]);
    assert_eq!(approvals, 0, "decisão de aprovação gravada para uma versão bloqueada");
    error
}

fn acknowledge(studio: &Studio, project: &str, revision: &str) {
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": revision, "code": "anchor_reference_only"}));
}

/// Envia o pedido de escala e devolve o trabalho criado.
fn request_scale(studio: &Studio, project: &str, text: &str, asset: Option<&str>) -> String {
    let sent = studio.say(project, text, asset);
    let works = sent["workIds"].as_array().unwrap();
    assert_eq!(works.len(), 1, "um trabalho: {sent} · {}", Studio::last_message(&studio.snap(project)));
    works[0].as_str().unwrap().to_string()
}

fn retry(studio: &Studio, project: &str, work: &str, reason: &str) -> String {
    studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": reason}))["revisionId"].as_str().expect("nova versão").to_string()
}

/// A base guardada e o exemplo empacotado continuam com o hash original.
fn assert_example_base_intact(studio: &Studio, project: &str, snap: &Value, asset: &str) {
    let source = Studio::asset(snap, asset)["sourceDigest"].as_str().unwrap().to_string();
    assert_eq!(sha(&studio.blob_path(project, &source)), source, "a cópia da base mudou no projeto");
    assert_eq!(sha(&common::resources().join("fixtures").join("estilingue_exemplo.blend")), source, "o exemplo empacotado mudou");
}

fn save_views(studio: &Studio, project: &str, test: &str, prefix: &str, revision: &Value) {
    for (kind, key) in [("candidata", "views"), ("base", "baseViews")] {
        for (view, digest) in revision[key].as_object().into_iter().flatten() {
            studio.evidence(project, test, &format!("{prefix}{kind}-{view}.png"), digest.as_str().unwrap());
        }
    }
}

#[test]
fn b01_journey_b_reduces_example_to_144mm_and_keeps_history() {
    let studio = Studio::new();
    let (project, asset) = studio.example("Gnome Wars");
    let snap = studio.snap(&project);
    let source_digest = Studio::asset(&snap, &asset)["sourceDigest"].as_str().unwrap().to_string();
    let base_id = Studio::asset(&snap, &asset)["head"]["approvedRevisionId"].as_str().unwrap().to_string();
    assert_eq!(Studio::asset(&snap, &asset)["target"], "VS_Prop");

    // Pedido: plano tipado com alvo, apoio, fator e testes, antes de qualquer trabalho.
    let sent = studio.say(&project, REQUEST, None);
    assert_eq!(sent["workIds"].as_array().unwrap().len(), 1, "um trabalho: {sent}");
    let work = sent["workIds"][0].as_str().unwrap().to_string();
    let snap = studio.snap(&project);
    let plan_message = Studio::message(&snap, sent["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(plan_message["kind"], "plan");
    assert_eq!(plan_message["author"], "manager");
    let plan = &plan_message["plan"];
    assert_eq!(plan["provider"], "guided");
    assert!((f(&plan["factor"]) - 0.9).abs() < 1e-9);
    assert_eq!(plan["target"], "VS_Prop");
    assert_eq!(plan["anchor"], json!({"kind": "object", "name": "VS_Grip"}));
    assert!(plan["tests"].as_array().unwrap().len() >= 10);
    assert!(plan["warnings"][0].as_str().unwrap().contains("ponto de referência"));
    let mentions: Vec<&str> = snap["thread"]["messages"].as_array().unwrap().iter().filter(|m| m["author"] == "director").flat_map(|m| m["mentions"].as_array().unwrap().iter().map(|x| x["agent"].as_str().unwrap())).collect();
    assert_eq!(mentions, vec!["modelagem"]);

    // Produção e QA em processos separados.
    studio.run();
    let snap = studio.snap(&project);
    let first = Studio::latest_revision(&snap, &asset);
    let first_id = first["id"].as_str().unwrap().to_string();
    assert_eq!(first["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!(Studio::work(&snap, &work)["state"], "in_review");
    let m = &first["measurements"];
    assert!((f(&m["baseHeightMm"]) - 160.0).abs() < 0.5, "base: {m}");
    assert!((f(&m["candidateHeightMm"]) - 144.0).abs() < 0.5, "candidata: {m}");
    assert!((0.89..=0.91).contains(&f(&m["ratio"])));
    assert!(f(&m["anchorErrorMm"]) <= 2.0 && f(&m["vertexErrorMaxMm"]) <= 2.0);
    for view in ["camera", "front", "side", "three_quarter"] {
        assert!(first["views"][view].is_string() && first["baseViews"][view].is_string(), "vista {view}");
        studio.evidence(&project, "b01", &format!("candidata-{view}.png"), first["views"][view].as_str().unwrap());
        studio.evidence(&project, "b01", &format!("base-{view}.png"), first["baseViews"][view].as_str().unwrap());
    }
    let run = snap["qaRuns"].as_array().unwrap().iter().find(|r| r["revisionId"] == first["id"]).unwrap().clone();
    assert_eq!(run["verdict"], "pass");
    assert_eq!(run["checks"].as_array().unwrap().len(), plan["tests"].as_array().unwrap().len());
    Studio::evidence_json("b01", "laudo-qa.json", &run);

    // O aviso de apoio precisa ser reconhecido: sem isso a aprovação falha na tela e por comando direto.
    assert_eq!(first["canApprove"], false);
    assert!(first["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "anchor_reference_only"));
    let head_lock = Studio::asset(&snap, &asset)["head"]["lockVersion"].as_i64().unwrap();
    let blocked = studio.err("approve_revision", json!({"projectId": project, "revisionId": first_id, "expectedRevision": head_lock}));
    assert_eq!(blocked.code, "approval_blocked");

    // Primeira tentativa rejeitada: a versão atual não muda.
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": first_id, "comment": "Quero conferir de novo antes de aceitar."}));
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &first_id)["state"], "rejected");
    assert_eq!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"], base_id.as_str());

    // Segunda tentativa, recalculada da base, aprovada pelo diretor.
    let retry = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": "Nova execução a pedido do diretor"}));
    let second_id = retry["revisionId"].as_str().unwrap().to_string();
    studio.run();
    let snap = studio.snap(&project);
    let second = Studio::revision(&snap, &second_id).clone();
    assert_eq!(second["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!(second["parentRevisionId"], base_id.as_str());
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": second_id, "code": "anchor_reference_only"}));
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &second_id)["canApprove"], true, "pendências: {}", Studio::revision(&snap, &second_id)["blockers"]);
    let head_lock = Studio::asset(&snap, &asset)["head"]["lockVersion"].as_i64().unwrap();
    let approved = studio.ok("approve_revision", json!({"projectId": project, "revisionId": second_id, "expectedRevision": head_lock}));
    assert_eq!(approved["head"]["approvedRevisionId"], second_id.as_str());
    // Aprovar de novo não duplica a decisão.
    let again = studio.ok("approve_revision", json!({"projectId": project, "revisionId": second_id, "expectedRevision": head_lock}));
    assert_eq!(again["decision"]["id"], approved["decision"]["id"]);

    // A fonte importada continua com o hash original, no projeto e na instalação.
    let (on_disk, _) = vultorstudio_lib::util::sha256_file(&studio.blob_path(&project, &source_digest)).unwrap();
    assert_eq!(on_disk, source_digest);
    let (bundled, _) = vultorstudio_lib::util::sha256_file(&common::resources().join("fixtures").join("estilingue_exemplo.blend")).unwrap();
    assert_eq!(bundled, source_digest);

    // Reabrir e restaurar a versão anterior.
    studio.run();
    let studio = studio.restart();
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"], second_id.as_str());
    assert_eq!(Studio::asset(&snap, &asset)["inspectionState"], "ready");
    let head_lock = Studio::asset(&snap, &asset)["head"]["lockVersion"].as_i64().unwrap();
    let restored = studio.ok("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": base_id, "expectedRevision": head_lock}));
    assert_eq!(restored["head"]["approvedRevisionId"], base_id.as_str());
    studio.run();
    let snap = studio.snap(&project);
    let kinds: Vec<&str> = snap["history"].as_array().unwrap().iter().map(|d| d["kind"].as_str().unwrap()).collect();
    for kind in ["reject", "acknowledge", "approve", "restore"] {
        assert!(kinds.contains(&kind), "decisão {kind} no histórico: {kinds:?}");
    }
    assert_eq!(Studio::revision(&snap, &second_id)["state"], "approved");
    assert_eq!(Studio::revision(&snap, &first_id)["state"], "rejected");
}

// ───────────────────────── B02 ─────────────────────────

#[test]
fn b02_shift_of_8mm_fails_anchor_blocks_approval_and_correction_returns_to_144mm() {
    let studio = Studio::new();
    let (project, asset) = studio.example("Gnome Wars B02");
    let snap = studio.snap(&project);
    let base_id = head_revision(&snap, &asset);

    // A escala sai certa e, em seguida, a candidata é deslocada 8 mm. O GLB acompanha a candidata.
    studio.core.inject(mutation("translate_target", json!({"valueMm": 8.0, "exportGlb": true})));
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let snap = studio.snap(&project);
    let bad = Studio::latest_revision(&snap, &asset);
    let bad_id = bad["id"].as_str().unwrap().to_string();
    assert_eq!(bad["state"], "qa_failed", "jobs: {}", snap["jobs"]);
    assert_eq!(Studio::work(&snap, &work)["state"], "qa_failed");

    // Laudo de outro processo: escala aprovada, apoio reprovado, com erro medido e limite.
    let run = last_run(&snap, &bad_id);
    assert_eq!(run["verdict"], "fail");
    assert_eq!(run["checks"].as_array().unwrap().len(), ALL_RULES);
    let ratio = check(&run, "scale.ratio");
    assert_eq!(ratio["verdict"], "pass", "escala: {ratio}");
    assert!((0.89..=0.91).contains(&f(&ratio["measured"])), "razão medida: {ratio}");
    let anchor = check(&run, "anchor.displacement");
    assert_eq!(anchor["verdict"], "fail", "apoio: {anchor}");
    assert!((f(&anchor["measured"]) - 8.0).abs() < 0.01, "deslocamento medido: {anchor}");
    assert_eq!(f(&anchor["limit"]), 2.0);
    assert_eq!(anchor["unit"], "mm");
    assert!(!anchor["evidence"].as_str().unwrap().is_empty() && !anchor["action"].as_str().unwrap().is_empty(), "evidência e ação: {anchor}");
    assert_eq!(failed(&run), vec!["anchor.displacement", "geometry.vertex_error"], "só as regras de posição reprovam");
    let stored: i64 = studio.query("SELECT COUNT(*) FROM qa_checks WHERE project_id = ?1 AND run_id = ?2 AND verdict = 'fail'", &[&project, &run["id"].as_str().unwrap()]);
    assert_eq!(stored, 2);
    assert!((f(&bad["measurements"]["anchorErrorMm"]) - 8.0).abs() < 0.01, "medidas da versão: {}", bad["measurements"]);
    Studio::evidence_json("b02", "laudo-reprovado.json", &run);
    save_views(&studio, &project, "b02", "reprovada-", &bad);

    // Bloqueio na tela e por comando direto. Reconhecer o aviso não abre a porta.
    assert_eq!(bad["canApprove"], false);
    assert!(bad["blockers"][0].as_str().unwrap().contains("reprovou"), "pendências: {}", bad["blockers"]);
    assert_eq!(assert_blocked(&studio, &project, &asset, &bad_id).code, "approval_blocked");
    acknowledge(&studio, &project, &bad_id);
    assert_eq!(Studio::revision(&studio.snap(&project), &bad_id)["canApprove"], false);
    assert_eq!(assert_blocked(&studio, &project, &asset, &bad_id).code, "approval_blocked");
    assert!(snap["decisions"].as_array().unwrap().iter().any(|d| d["kind"] == "qa_failed" && d["workId"] == work.as_str()), "decisões pendentes: {}", snap["decisions"]);
    let verdict_message = snap["thread"]["messages"].as_array().unwrap().iter().rev().find(|m| m["author"] == "manager" && m["workId"] == work.as_str()).unwrap().clone();
    assert!(verdict_message["text"].as_str().unwrap().contains("reprovou") && verdict_message["text"].as_str().unwrap().contains("Deslocamento do apoio"), "mensagem: {verdict_message}");

    // Correção: nova tentativa recalculada da base, que volta aos 144 mm e passa.
    let good_id = retry(&studio, &project, &work, "");
    studio.run();
    let snap = studio.snap(&project);
    let good = Studio::revision(&snap, &good_id).clone();
    assert_eq!(good["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!(good["parentRevisionId"], base_id.as_str());
    assert_eq!(good["attempt"], 2);
    assert!(good["note"].as_str().unwrap().starts_with("Correção: reprovada em"), "nota: {}", good["note"]);
    let m = &good["measurements"];
    assert!((f(&m["candidateHeightMm"]) - 144.0).abs() < 0.5 && (f(&m["baseHeightMm"]) - 160.0).abs() < 0.5, "medidas: {m}");
    assert!((0.89..=0.91).contains(&f(&m["ratio"])) && f(&m["anchorErrorMm"]) <= 2.0 && f(&m["vertexErrorMaxMm"]) <= 2.0, "medidas: {m}");
    let good_run = last_run(&snap, &good_id);
    assert_eq!(good_run["verdict"], "pass");
    assert!(failed(&good_run).is_empty());
    let work_view = Studio::work(&snap, &work);
    assert_eq!((work_view["state"].as_str(), work_view["attempts"].as_i64(), work_view["corrections"].as_i64(), work_view["correctionsLeft"].as_i64()), (Some("in_review"), Some(2), Some(1), Some(1)));
    Studio::evidence_json("b02", "laudo-corrigido.json", &good_run);
    save_views(&studio, &project, "b02", "corrigida-", &good);

    // A candidata reprovada continua no histórico, com os próprios arquivos e o próprio laudo.
    let kept = Studio::revision(&snap, &bad_id);
    assert_eq!(kept["state"], "qa_failed");
    assert_ne!(kept["blendDigest"], good["blendDigest"]);
    for key in ["blendDigest", "glbDigest"] {
        let digest = kept[key].as_str().unwrap();
        assert_eq!(sha(&studio.blob_path(&project, digest)), digest);
    }
    assert_eq!(last_run(&snap, &bad_id)["verdict"], "fail");
    assert_eq!(head_revision(&snap, &asset), base_id, "nada foi promovido");
    assert_example_base_intact(&studio, &project, &snap, &asset);
}

#[test]
fn b02_automatic_corrections_stop_at_two_and_a_repeated_failure_is_refused() {
    let studio = Studio::new();
    let (project, asset) = studio.example("Gnome Wars B02 limite");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let shift = || mutation("translate_target", json!({"valueMm": 8.0, "exportGlb": true}));
    let revisions = |studio: &Studio| -> i64 { studio.query("SELECT COUNT(*) FROM revisions WHERE project_id = ?1 AND baseline = 0", &[&project]) };
    let state_of = |studio: &Studio, id: &str| Studio::revision(&studio.snap(&project), id)["state"].as_str().unwrap().to_string();

    studio.core.inject(shift());
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let first = Studio::latest_revision(&studio.snap(&project), &asset)["id"].as_str().unwrap().to_string();
    assert_eq!(state_of(&studio, &first), "qa_failed");

    // Primeira correção automática: a mesma falha volta.
    let second = retry(&studio, &project, &work, "");
    studio.core.inject(shift());
    studio.run();
    assert_eq!(state_of(&studio, &second), "qa_failed");

    // A mesma falha, com o mesmo motivo, não é corrigida de novo às cegas.
    let repeated = studio.err("retry_work", json!({"projectId": project, "workId": work, "reason": ""}));
    assert_eq!(repeated.code, "correction_repeated");
    assert_eq!(revisions(&studio), 2);
    assert_eq!(studio.run(), 0, "nenhum job novo depois da recusa");

    // Com outro motivo, a segunda e última correção.
    let third = retry(&studio, &project, &work, "Conferir o apoio antes de exportar");
    studio.core.inject(shift());
    studio.run();
    assert_eq!(state_of(&studio, &third), "qa_failed");
    let exhausted = studio.err("retry_work", json!({"projectId": project, "workId": work, "reason": "Mais uma tentativa de correção"}));
    assert_eq!(exhausted.code, "corrections_exhausted");
    assert_eq!(revisions(&studio), 3);
    let snap = studio.snap(&project);
    let work_view = Studio::work(&snap, &work);
    assert_eq!((work_view["corrections"].as_i64(), work_view["correctionsLeft"].as_i64(), work_view["attempts"].as_i64()), (Some(2), Some(0), Some(3)));
    assert!(!work_view["actions"].as_array().unwrap().iter().any(|a| a["command"] == "retry_work"), "ação de correção ainda oferecida: {}", work_view["actions"]);
    assert_eq!(assert_blocked(&studio, &project, &asset, &third).code, "approval_blocked");
    // Pedir pela conversa não contorna o limite.
    let asked = studio.say(&project, "@Modelagem refaça o estilingue", None);
    assert!(asked["workIds"].as_array().unwrap().is_empty());
    let reply = Studio::message(&studio.snap(&project), asked["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(reply["kind"], "limit", "resposta: {reply}");
    assert_eq!(revisions(&studio), 3);

    // A decisão volta ao diretor: rejeitar e pedir uma execução nova, que não é correção automática.
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": third, "comment": "Três tentativas com o apoio deslocado."}));
    let fourth = retry(&studio, &project, &work, "Execução nova depois da rejeição");
    studio.run();
    let snap = studio.snap(&project);
    let last = Studio::revision(&snap, &fourth);
    assert_eq!(last["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert!((f(&last["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.5);
    assert!(last["note"].as_str().unwrap().starts_with("Nova tentativa:"));
    let states: Vec<String> = [&first, &second, &third].iter().map(|id| Studio::revision(&snap, id)["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, vec!["qa_failed", "qa_failed", "rejected"], "as tentativas anteriores ficam no histórico");
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_example_base_intact(&studio, &project, &snap, &asset);
}

// ───────────────────────── B03 ─────────────────────────

type M4 = [f64; 16];

/// Matriz do mundo, por linhas, em unidades da cena.
fn matrix(object: &Value) -> M4 {
    let list = object["matrixWorld"].as_array().expect("matrixWorld");
    assert_eq!(list.len(), 16);
    let mut m = [0.0; 16];
    for (i, v) in list.iter().enumerate() {
        m[i] = v.as_f64().expect("número");
    }
    m
}

fn apply(m: &M4, p: [f64; 3]) -> [f64; 3] {
    [0usize, 1, 2].map(|r| m[4 * r] * p[0] + m[4 * r + 1] * p[1] + m[4 * r + 2] * p[2] + m[4 * r + 3])
}

fn invert_affine(m: &M4) -> M4 {
    let (a, b, c, d, e, g, h, i, j) = (m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]);
    let det = a * (e * j - g * i) - b * (d * j - g * h) + c * (d * i - e * h);
    let inv = [[(e * j - g * i) / det, (c * i - b * j) / det, (b * g - c * e) / det], [(g * h - d * j) / det, (a * j - c * h) / det, (c * d - a * g) / det], [(d * i - e * h) / det, (b * h - a * i) / det, (a * e - b * d) / det]];
    let t = [m[3], m[7], m[11]];
    let mut out = [0.0; 16];
    for r in 0..3 {
        out[4 * r..4 * r + 3].copy_from_slice(&inv[r]);
        out[4 * r + 3] = -(inv[r][0] * t[0] + inv[r][1] * t[1] + inv[r][2] * t[2]);
    }
    out[15] = 1.0;
    out
}

fn column_norm(m: &M4, column: usize) -> f64 {
    (m[column].powi(2) + m[4 + column].powi(2) + m[8 + column].powi(2)).sqrt()
}

fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn origin(m: &M4) -> [f64; 3] {
    [m[3], m[7], m[11]]
}

fn object<'a>(scene: &'a Value, name: &str) -> &'a Value {
    scene["objects"].as_array().unwrap().iter().find(|o| o["name"] == name).unwrap_or_else(|| panic!("objeto {name} ausente: {}", scene["objects"]))
}

/// Abre um .blend fora do aplicativo, com script próprio dos testes, e devolve o que há na cena.
fn open_outside(blend: &Path, out_dir: &Path) -> Value {
    common::run_test_script("open_check.py", "open_check", json!({"blend": blend.to_string_lossy()}), out_dir)["blend"].clone()
}

/// Responde às perguntas do Gestor até nascer o trabalho. Devolve o trabalho e os tipos de pergunta feitos.
fn answer_until_work(studio: &Studio, project: &str, mut sent: Value, picks: &[(&str, &str)]) -> (String, Vec<String>) {
    let mut asked = Vec::new();
    for _ in 0..4 {
        if let Some(work) = sent["workIds"].as_array().and_then(|l| l.first()).and_then(Value::as_str) {
            return (work.to_string(), asked);
        }
        let snap = studio.snap(project);
        let reply = Studio::message(&snap, sent["replyIds"].as_array().unwrap().last().expect("resposta do Gestor").as_str().unwrap()).clone();
        assert_eq!(reply["kind"], "question", "esperava uma pergunta: {reply}");
        let kind = reply["question"]["kind"].as_str().unwrap().to_string();
        let label = picks.iter().find(|(k, _)| *k == kind).map(|(_, l)| *l).unwrap_or_else(|| panic!("pergunta inesperada: {reply}"));
        let option = reply["question"]["options"].as_array().unwrap().iter().find(|o| o["label"] == label).unwrap_or_else(|| panic!("opção {label} ausente: {reply}")).clone();
        asked.push(kind);
        sent = studio.ok("answer_clarification", json!({"projectId": project, "messageId": reply["id"], "optionId": option["id"]}));
    }
    panic!("o Gestor não chegou a um plano: {sent}")
}

#[test]
fn b03_lantern_in_centimetres_scales_110_about_offset_anchor_with_inclusive_2mm_limit() {
    let studio = Studio::new();
    let project = studio.project("Lanterna B03");
    let fixture = common::fixture("lantern_offset");
    let fixture_hash = sha(&fixture);
    let asset = studio.import(&project, &fixture, "Lanterna de teste");
    let snap = studio.snap(&project);
    let asset_view = Studio::asset(&snap, &asset).clone();
    assert_eq!(asset_view["inspectionState"], "ready", "jobs: {}", snap["jobs"]);
    assert_eq!(asset_view["sourceDigest"], fixture_hash.as_str());
    let base_id = head_revision(&snap, &asset);
    let inspection = &asset_view["inspection"];
    assert!((f(&inspection["unit"]["mmPerUnit"]) - 10.0).abs() < 1e-6, "cena em centímetros: {}", inspection["unit"]);
    let grip = inspection["anchors"].as_array().unwrap().iter().find(|a| a["name"] == "VS_Lantern_Grip").expect("apoio da lanterna").clone();
    let grip_mm = [f(&grip["worldMm"][0]), f(&grip["worldMm"][1]), f(&grip["worldMm"][2])];
    assert!(distance(grip_mm, [0.0; 3]) > 100.0, "apoio longe da origem do mundo: {grip_mm:?}");
    let lantern = inspection["objects"].as_array().unwrap().iter().find(|o| o["name"] == "VS_Lantern").expect("lanterna").clone();
    assert_eq!(lantern["editable"], true);
    assert_eq!(lantern["parent"], "VS_Lantern_Rig");
    let lantern_origin = [f(&lantern["originMm"][0]), f(&lantern["originMm"][1]), f(&lantern["originMm"][2])];
    assert!(distance(lantern_origin, grip_mm) > 150.0, "origem do objeto afastada da pega: {lantern_origin:?} × {grip_mm:?}");

    // O Gestor não adivinha o objeto: pergunta, com o gabarito de mão entre as opções.
    let sent = studio.say(&project, "@Modelagem aumente a lanterna em 10% mantendo a alça no mesmo lugar. Preserve a câmera e o gabarito de mão", Some(&asset));
    assert!(sent["workIds"].as_array().unwrap().is_empty(), "nenhum trabalho antes da confirmação do alvo: {sent}");
    let question = Studio::message(&studio.snap(&project), sent["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(question["question"]["kind"], "target", "pergunta: {question}");
    let labels: Vec<&str> = question["question"]["options"].as_array().unwrap().iter().map(|o| o["label"].as_str().unwrap()).collect();
    assert!(labels.contains(&"VS_Lantern") && labels.contains(&"VS_Hand_Template") && labels.contains(&"Nenhum destes"), "opções: {labels:?}");
    let (work, asked) = answer_until_work(&studio, &project, sent, &[("target", "VS_Lantern"), ("anchor", "VS_Lantern_Grip")]);
    let snap = studio.snap(&project);
    let plan = Studio::work(&snap, &work)["plan"].clone();
    assert_eq!(plan["target"], "VS_Lantern");
    assert_eq!(plan["anchor"], json!({"kind": "object", "name": "VS_Lantern_Grip"}), "perguntas feitas: {asked:?}");
    assert!((f(&plan["factor"]) - 1.1).abs() < 1e-9);
    assert!(plan["warnings"][0].as_str().unwrap().contains("ponto de referência") && plan["warnings"][0].as_str().unwrap().contains("não será verificado"), "aviso do apoio: {}", plan["warnings"]);
    Studio::evidence_json("b03", "perguntas.json", &json!({"feitas": asked, "primeira": question["question"]}));

    studio.run();
    let snap = studio.snap(&project);
    let first = Studio::latest_revision(&snap, &asset);
    let first_id = first["id"].as_str().unwrap().to_string();
    assert_eq!(first["state"], "in_review", "jobs: {}", snap["jobs"]);
    let run = last_run(&snap, &first_id);
    assert_eq!(run["verdict"], "pass");
    assert!(failed(&run).is_empty() && run["checks"].as_array().unwrap().len() == ALL_RULES);
    let m = &first["measurements"];
    assert!((1.09..=1.11).contains(&f(&m["ratio"])), "razão: {m}");
    assert!((f(&m["ratio"]) - 1.10).abs() < 1e-4, "razão nominal 1,10: {m}");
    assert!(f(&m["anchorErrorMm"]) <= 2.0 && f(&m["vertexErrorMaxMm"]) <= 2.0, "erros: {m}");
    assert!((f(&m["glbHeightMm"]) - f(&m["candidateHeightMm"])).abs() <= 0.1, "GLB em metros convertido de centímetros: {m}");
    for rule in ["protected.objects", "camera.preserved", "lights.preserved", "anchor.displacement", "scale.ratio"] {
        assert_eq!(check(&run, rule)["verdict"], "pass", "{rule}");
    }
    Studio::evidence_json("b03", "laudo-1,10.json", &run);
    save_views(&studio, &project, "b03", "", &first);

    // Conferência fora do aplicativo: ponto físico do apoio, gabarito de mão e câmera.
    let tmp = tempfile::tempdir().unwrap();
    let before = open_outside(&studio.blob_path(&project, first_base_digest(&snap, &base_id)), &tmp.path().join("base"));
    let after = open_outside(&studio.blob_path(&project, first["blendDigest"].as_str().unwrap()), &tmp.path().join("candidata"));
    let mm = f(&before["mmPerUnit"]);
    assert!((mm - 10.0).abs() < 1e-6 && (f(&after["mmPerUnit"]) - 10.0).abs() < 1e-6);
    let (base_m, cand_m) = (matrix(object(&before, "VS_Lantern")), matrix(object(&after, "VS_Lantern")));
    let anchor_point = origin(&matrix(object(&before, "VS_Lantern_Grip")));
    assert!(distance(anchor_point.map(|v| v * mm), grip_mm) < 1e-3, "apoio lido fora do app igual ao da inspeção");
    // Rotação em mais de um eixo e escala herdada do pai.
    let size = column_norm(&base_m, 0);
    assert!((size - 0.8).abs() < 1e-5, "escala herdada do pai: {size}");
    let tilted = [1usize, 2, 4, 6, 8, 9].iter().filter(|i| (base_m[**i] / size).abs() > 0.05).count();
    assert!(tilted >= 5, "rotação em mais de um eixo: {base_m:?}");
    // O ponto do objeto que estava no apoio continua no apoio; o resto cresce 10% em torno dele.
    let physical = apply(&invert_affine(&base_m), anchor_point);
    let moved_mm = distance(apply(&cand_m, physical), anchor_point) * mm;
    // O aceite pede até 2 mm; o estúdio entrega bem abaixo disso e o teste cobra o valor mais estreito.
    assert!(moved_mm < 0.01, "ponto físico do apoio deslocou {moved_mm} mm");
    for column in 0..3 {
        let ratio = column_norm(&cand_m, column) / column_norm(&base_m, column);
        assert!((ratio - 1.10).abs() < 1e-4, "eixo {column}: razão {ratio}");
    }
    let (dims_before, dims_after) = (&object(&before, "VS_Lantern")["dimensionsMm"], &object(&after, "VS_Lantern")["dimensionsMm"]);
    for axis in 0..3 {
        assert!((f(&dims_after[axis]) / f(&dims_before[axis]) - 1.10).abs() < 1e-3, "dimensão {axis}: {dims_before} → {dims_after}");
    }
    for name in ["VS_Hand_Template", "VS_Camera", "VS_Lantern_Grip", "VS_Lantern_Rig", "VS_Key", "VS_Rim", "VS_Fill"] {
        assert_eq!(object(&before, name)["matrixWorld"], object(&after, name)["matrixWorld"], "{name} mudou de lugar");
    }
    assert_eq!(object(&before, "VS_Hand_Template")["bboxMm"], object(&after, "VS_Hand_Template")["bboxMm"]);
    assert_eq!(object(&before, "VS_Lantern")["vertices"], object(&after, "VS_Lantern")["vertices"]);
    Studio::evidence_json("b03", "leitura-externa.json", &json!({"base": before, "candidata": after, "apoioDeslocouMm": moved_mm}));

    // Fronteira pelo pipeline do app: a última posição float32 que cabe em 2,00 mm passa…
    let exact = |snap_mode: &str| mutation("translate_target", json!({"snap": snap_mode, "valueMm": 2.0, "base": fixture.to_string_lossy(), "anchor": plan["anchor"], "factor": 1.1, "exportGlb": true}));
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": first_id, "comment": "Segue para o ensaio de fronteira."}));
    let at_limit = retry(&studio, &project, &work, "Ensaio de fronteira em 2,00 mm");
    studio.core.inject(exact("at_limit"));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &at_limit)["state"], "in_review", "2,00 mm é aceito: {}", last_run(&snap, &at_limit)["checks"]);
    let at_run = last_run(&snap, &at_limit);
    let (at_anchor, at_vertex) = (f(&check(&at_run, "anchor.displacement")["measured"]), f(&check(&at_run, "geometry.vertex_error")["measured"]));
    assert_eq!(at_run["verdict"], "pass");
    assert!(at_anchor.max(at_vertex) > 1.999 && at_anchor <= 2.0 + 1e-9 && at_vertex <= 2.0 + 1e-9, "no limite: apoio {at_anchor}, vértice {at_vertex}");
    Studio::evidence_json("b03", "laudo-limite-2,00.json", &at_run);

    // …e a posição float32 seguinte reprova.
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": at_limit, "comment": "Segue para o passo seguinte da fronteira."}));
    let above = retry(&studio, &project, &work, "Ensaio de fronteira logo acima de 2,00 mm");
    studio.core.inject(exact("above_limit"));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &above)["state"], "qa_failed", "acima de 2,00 mm reprova: {}", last_run(&snap, &above)["checks"]);
    let above_run = last_run(&snap, &above);
    let over: Vec<&Value> = above_run["checks"].as_array().unwrap().iter().filter(|c| c["verdict"] == "fail").collect();
    assert!(!over.is_empty() && over.iter().all(|c| ["anchor.displacement", "geometry.vertex_error"].contains(&c["ruleId"].as_str().unwrap())), "reprovadas: {:?}", failed(&above_run));
    assert!(over.iter().all(|c| f(&c["measured"]) > 2.0 && f(&c["measured"]) < 2.001 && f(&c["limit"]) == 2.0), "medidas logo acima do limite: {over:?}");
    assert_eq!(check(&above_run, "scale.ratio")["verdict"], "pass");
    assert_eq!(assert_blocked(&studio, &project, &asset, &above).code, "approval_blocked");
    Studio::evidence_json("b03", "laudo-limite-acima.json", &above_run);

    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_eq!(sha(&fixture), fixture_hash, "o arquivo importado não foi alterado");
    assert_eq!(sha(&studio.blob_path(&project, &fixture_hash)), fixture_hash, "a cópia da base não foi alterada");
}

fn first_base_digest<'a>(snap: &'a Value, base_id: &str) -> &'a str {
    Studio::revision(snap, base_id)["blendDigest"].as_str().expect("arquivo da base")
}

// ───────────────────────── B04 ─────────────────────────

/// Uma adulteração por vez depois da escala correta: a regra certa reprova no laudo e a promoção trava.
fn tamper_is_reported_and_blocks(name: &str, expected: &[&str]) -> (Studio, String, Value) {
    let studio = Studio::new();
    let (project, asset) = studio.example(&format!("B04 {name}"));
    let base_id = head_revision(&studio.snap(&project), &asset);
    studio.core.inject(mutation(name, json!({})));
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let snap = studio.snap(&project);
    let revision = Studio::latest_revision(&snap, &asset);
    let id = revision["id"].as_str().unwrap().to_string();
    assert_eq!(revision["state"], "qa_failed", "{name}: jobs {}", snap["jobs"]);
    assert_eq!(Studio::work(&snap, &work)["state"], "qa_failed");

    let run = last_run(&snap, &id);
    assert_eq!(run["verdict"], "fail");
    assert_eq!(run["checks"].as_array().unwrap().len(), ALL_RULES);
    let mut wanted: Vec<String> = expected.iter().map(|r| r.to_string()).collect();
    wanted.sort();
    assert_eq!(failed(&run), wanted, "{name}: regras reprovadas");
    let hit = check(&run, expected[0]);
    assert!(hit["verdict"] == "fail" && f(&hit["measured"]) > 0.0, "{name}: {hit}");
    assert!(!hit["evidence"].as_str().unwrap().is_empty() && !hit["action"].as_str().unwrap().is_empty(), "{name}: evidência e ação: {hit}");
    // O mesmo laudo está gravado no banco e sai pelo comando de leitura.
    let stored: i64 = studio.query("SELECT COUNT(*) FROM qa_checks WHERE project_id = ?1 AND run_id = ?2 AND rule_id = ?3 AND verdict = 'fail'", &[&project, &run["id"].as_str().unwrap(), &expected[0]]);
    assert_eq!(stored, 1);
    let report = studio.ok("get_report", json!({"projectId": project, "qaRunId": run["id"]}));
    assert_eq!(report["checks"], run["checks"]);
    let label = hit["label"].as_str().unwrap();
    let message = snap["thread"]["messages"].as_array().unwrap().iter().rev().find(|m| m["author"] == "manager" && m["workId"] == work.as_str()).unwrap().clone();
    assert!(message["text"].as_str().unwrap().contains(label), "{name}: a mensagem cita “{label}”: {message}");

    // Promoção bloqueada na tela e por comando, com ou sem o aviso reconhecido.
    assert_eq!(revision["canApprove"], false);
    assert!(!revision["blockers"].as_array().unwrap().is_empty());
    assert_eq!(assert_blocked(&studio, &project, &asset, &id).code, "approval_blocked");
    acknowledge(&studio, &project, &id);
    assert_eq!(assert_blocked(&studio, &project, &asset, &id).code, "approval_blocked");
    let snap = studio.snap(&project);
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_example_base_intact(&studio, &project, &snap, &asset);
    let test = format!("b04-{name}");
    Studio::evidence_json(&test, "laudo-qa.json", &run);
    for view in ["camera", "three_quarter"] {
        studio.evidence(&project, &test, &format!("candidata-{view}.png"), revision["views"][view].as_str().unwrap());
        studio.evidence(&project, &test, &format!("base-{view}.png"), revision["baseViews"][view].as_str().unwrap());
    }
    (studio, project, run)
}

#[test]
fn b04_tampered_material_is_reported_and_blocks_promotion() {
    tamper_is_reported_and_blocks("material_color", &["materials.preserved"]);
}

#[test]
fn b04_moved_test_character_is_reported_and_blocks_promotion() {
    let (_studio, _project, run) = tamper_is_reported_and_blocks("move_protected", &["protected.objects"]);
    assert!(check(&run, "protected.objects")["evidence"].as_str().unwrap().contains("VS_Bram_Standin"), "o laudo nomeia o personagem de teste: {}", check(&run, "protected.objects"));
}

#[test]
fn b04_moved_camera_is_reported_and_blocks_promotion() {
    // A câmera também é objeto protegido: reprova na regra própria e na dos demais objetos.
    tamper_is_reported_and_blocks("camera", &["camera.preserved", "protected.objects"]);
}

#[test]
fn b04_changed_light_is_reported_and_blocks_promotion() {
    tamper_is_reported_and_blocks("light", &["lights.preserved", "protected.objects"]);
}

#[test]
fn b04_shifted_uv_is_reported_and_blocks_promotion() {
    tamper_is_reported_and_blocks("uv", &["uv.preserved"]);
}

#[test]
fn b04_moved_vertices_with_same_bounding_box_are_reported_and_block_promotion() {
    let (_studio, _project, run) = tamper_is_reported_and_blocks("vertices_same_bbox", &["geometry.vertex_error"]);
    // A caixa não mudou: altura e razão continuam certas, e mesmo assim a geometria reprova.
    assert_eq!(check(&run, "scale.ratio")["verdict"], "pass");
    assert!((f(&run["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.01, "altura: {}", run["measurements"]);
    assert!(f(&check(&run, "geometry.vertex_error")["measured"]) > 2.0);
}

fn make_writable(path: &Path) {
    let mut perms = std::fs::metadata(path).expect("arquivo guardado").permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    std::fs::set_permissions(path, perms).expect("permissão de escrita");
}

/// Candidata aprovada pelo QA, com o aviso reconhecido: só falta a decisão.
fn ready_to_approve(name: &str) -> (Studio, String, String, String, String) {
    let studio = Studio::new();
    let (project, asset) = studio.example(name);
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let snap = studio.snap(&project);
    let revision = Studio::latest_revision(&snap, &asset)["id"].as_str().unwrap().to_string();
    assert_eq!(Studio::revision(&snap, &revision)["state"], "in_review", "jobs: {}", snap["jobs"]);
    acknowledge(&studio, &project, &revision);
    assert_eq!(Studio::revision(&studio.snap(&project), &revision)["canApprove"], true);
    (studio, project, asset, work, revision)
}

#[test]
fn b04_output_file_swapped_after_qa_blocks_promotion() {
    let (studio, project, asset, work, revision) = ready_to_approve("B04 troca de arquivo");
    let snap = studio.snap(&project);
    let base_id = head_revision(&snap, &asset);
    let glb_digest = Studio::revision(&snap, &revision)["glbDigest"].as_str().unwrap().to_string();

    // Depois do QA aprovado, o GLB guardado é trocado no disco por outro do mesmo tamanho.
    let path = studio.blob_path(&project, &glb_digest);
    let original = std::fs::read(&path).unwrap();
    let mut swapped = original.clone();
    let last = swapped.len() - 1;
    swapped[last] ^= 0x5A;
    make_writable(&path);
    std::fs::write(&path, &swapped).unwrap();

    let blocked = assert_blocked(&studio, &project, &asset, &revision);
    assert_eq!(blocked.code, "approval_blocked");
    assert!(blocked.message.contains("alterado fora do aplicativo"), "motivo: {}", blocked.message);
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &revision)["state"], "in_review");
    assert_eq!(head_revision(&snap, &asset), base_id);

    // Uma nova verificação também não aceita o arquivo trocado: falha técnica, não aprovação.
    studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &revision)["state"], "qa_error", "jobs: {}", snap["jobs"]);
    assert_eq!(last_run(&snap, &revision)["verdict"], "error");
    assert_eq!(assert_blocked(&studio, &project, &asset, &revision).code, "approval_blocked");

    // A saída prometida funciona: nova tentativa a partir da base íntegra, que passa e pode ser aprovada.
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": revision, "comment": "Arquivo de saída trocado depois do QA."}));
    let fresh = retry(&studio, &project, &work, "Arquivo de saída trocado depois do QA");
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &fresh)["state"], "in_review", "jobs: {}", snap["jobs"]);
    for key in ["blendDigest", "glbDigest"] {
        let digest = Studio::revision(&snap, &fresh)[key].as_str().unwrap();
        assert_eq!(sha(&studio.blob_path(&project, digest)), digest, "{key} da nova tentativa confere no disco");
    }
    acknowledge(&studio, &project, &fresh);
    let approved = try_approve(&studio, &project, &asset, &fresh).expect("a tentativa íntegra pode ser aprovada");
    assert_eq!(approved["head"]["approvedRevisionId"], fresh.as_str());
    assert_eq!(Studio::revision(&studio.snap(&project), &revision)["state"], "rejected");
    assert_example_base_intact(&studio, &project, &studio.snap(&project), &asset);
}

#[test]
fn b04_output_digest_swapped_after_qa_blocks_promotion() {
    let (studio, project, asset, _work, revision) = ready_to_approve("B04 troca de registro");
    let snap = studio.snap(&project);
    let base_id = head_revision(&snap, &asset);
    let view = Studio::revision(&snap, &revision).clone();
    let (blend, glb) = (view["blendDigest"].as_str().unwrap().to_string(), view["glbDigest"].as_str().unwrap().to_string());
    let base_blend = Studio::revision(&snap, &base_id)["blendDigest"].as_str().unwrap().to_string();
    let other_png = view["views"]["front"].as_str().unwrap().to_string();

    // O registro da versão passa a apontar para outro arquivo guardado no mesmo projeto.
    for (column, other) in [("glb_digest", other_png.as_str()), ("blend_digest", base_blend.as_str())] {
        let original = if column == "glb_digest" { glb.as_str() } else { blend.as_str() };
        assert_eq!(studio.exec(&format!("UPDATE revisions SET {column} = ?1 WHERE project_id = ?2 AND id = ?3"), &[&other, &project, &revision]), 1);
        let snap = studio.snap(&project);
        let swapped = Studio::revision(&snap, &revision);
        assert_eq!(swapped["canApprove"], false, "{column}: a tela também bloqueia");
        assert!(swapped["blockers"].as_array().unwrap().iter().any(|b| b.as_str().unwrap().contains("outros arquivos")), "{column}: pendências {}", swapped["blockers"]);
        let blocked = assert_blocked(&studio, &project, &asset, &revision);
        assert_eq!(blocked.code, "approval_blocked", "{column}");
        assert!(blocked.message.contains("outros arquivos"), "{column}: {}", blocked.message);
        assert_eq!(studio.exec(&format!("UPDATE revisions SET {column} = ?1 WHERE project_id = ?2 AND id = ?3"), &[&original, &project, &revision]), 1);
    }
    // Um arquivo que não pertence a este projeto também não passa.
    let foreign = "0".repeat(64);
    studio.exec("UPDATE revisions SET glb_digest = ?1 WHERE project_id = ?2 AND id = ?3", &[&foreign, &project, &revision]);
    assert_eq!(assert_blocked(&studio, &project, &asset, &revision).code, "approval_blocked");
    studio.exec("UPDATE revisions SET glb_digest = ?1 WHERE project_id = ?2 AND id = ?3", &[&glb, &project, &revision]);

    // Com os arquivos verificados de volta, a mesma versão é aprovável: o bloqueio vinha só da troca.
    let snap = studio.snap(&project);
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_eq!(Studio::revision(&snap, &revision)["canApprove"], true, "pendências: {}", Studio::revision(&snap, &revision)["blockers"]);
    let approved = try_approve(&studio, &project, &asset, &revision).expect("aprovação com os arquivos verificados");
    assert_eq!(approved["head"]["approvedRevisionId"], revision.as_str());
}

// ───────────────────────── B05 ─────────────────────────

/// Falha técnica registrada: laudo com veredito de erro, versão bloqueada, sem aprovação possível.
fn assert_qa_error(studio: &Studio, project: &str, asset: &str, revision: &str, runs_before: usize, code: &str) {
    let snap = studio.snap(project);
    let view = Studio::revision(&snap, revision);
    assert_eq!(view["state"], "qa_error", "{code}: jobs {}", snap["jobs"]);
    let runs = runs_of(&snap, revision);
    assert_eq!(runs.len(), runs_before + 1, "{code}: um laudo novo por tentativa");
    let run = runs.last().unwrap();
    assert_eq!(run["verdict"], "error", "{code}: falha técnica não é reprovação: {run}");
    assert_eq!(run["verdictLabel"], "Falha técnica");
    assert_eq!(run["error"]["code"], code, "erro do laudo: {}", run["error"]);
    assert!(run["checks"].as_array().unwrap().is_empty(), "{code}: nenhum veredito de regra");
    assert_eq!(view["canApprove"], false);
    assert!(view["blockers"][0].as_str().unwrap().contains("falha técnica"), "{code}: pendências {}", view["blockers"]);
    assert_eq!(assert_blocked(studio, project, asset, revision).code, "approval_blocked", "{code}");
    let message = Studio::last_message(&snap);
    assert_eq!(message["kind"], "error", "{code}: {message}");
    assert!(message["text"].as_str().unwrap().contains("não é reprovação"), "{code}: {message}");
}

/// Laudo completo e coerente no formato do verificador, para depois ser estragado de um jeito por vez.
fn forged_report(plan: &Value) -> Value {
    let checks: Vec<Value> = plan["tests"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            let measured = if t["ruleId"] == "scale.ratio" { t["expected"].clone() } else { json!(0.0) };
            json!({"id": t["ruleId"], "measured": measured, "expected": t["expected"], "limit": t["limit"], "verdict": "pass", "evidence": "laudo escrito pelo teste"})
        })
        .collect();
    json!({"schemaVersion": 1, "op": "qa_scale", "ok": true, "blender": "teste", "error": null, "files": {}, "verdict": "pass", "checks": checks, "measurements": {}, "notes": []})
}

#[test]
fn b05_qa_without_valid_report_is_technical_failure_never_approval() {
    let studio = Studio::new();
    let (project, asset) = studio.example("B05 laudo inválido");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let qa = || "qa_scale".to_string();

    // Worker do QA interrompido no meio da primeira verificação.
    studio.core.inject(Fault::KillWorker { kind: qa() });
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let snap = studio.snap(&project);
    let revision = Studio::latest_revision(&snap, &asset)["id"].as_str().unwrap().to_string();
    let plan = Studio::work(&snap, &work)["plan"].clone();
    assert_qa_error(&studio, &project, &asset, &revision, 0, "blender_timeout");
    assert_eq!(Studio::work(&snap, &work)["state"], "failed");

    let valid = forged_report(&plan);
    let with = |edit: &dyn Fn(&mut Value)| {
        let mut report = valid.clone();
        edit(&mut report);
        Fault::ReplaceReport { kind: qa(), report }
    };
    let anchor_index = valid["checks"].as_array().unwrap().iter().position(|c| c["id"] == "anchor.displacement").unwrap();
    let faults: Vec<(&str, Fault, &str)> = vec![
        ("laudo removido", Fault::DropReport { kind: qa() }, "report_missing"),
        ("regra duplicada", Fault::TamperChecks { kind: qa(), how: "duplicate_rule".into() }, "report_invalid"),
        ("teste obrigatório omitido", Fault::TamperChecks { kind: qa(), how: "omit_rule".into() }, "report_invalid"),
        ("aprovação com número fora do limite", with(&|r| r["checks"][anchor_index]["measured"] = json!(8.0)), "report_invalid"),
        (
            "medida ausente",
            with(&|r| {
                r["checks"][anchor_index].as_object_mut().unwrap().remove("measured");
            }),
            "report_invalid",
        ),
        ("medida que não é número", with(&|r| r["checks"][anchor_index]["measured"] = json!("NaN")), "report_invalid"),
        ("veredito desconhecido", with(&|r| r["checks"][anchor_index]["verdict"] = json!("aprovado")), "report_invalid"),
        ("regra fora do briefing", with(&|r| r["checks"].as_array_mut().unwrap().push(json!({"id": "aprovar.tudo", "measured": 0.0, "verdict": "pass"}))), "report_invalid"),
        ("lista de regras vazia", with(&|r| r["checks"] = json!([])), "report_invalid"),
        ("laudo de outra operação", with(&|r| r["op"] = json!("scale_about_anchor")), "report_invalid"),
        (
            "laudo sem o campo ok",
            with(&|r| {
                r.as_object_mut().unwrap().remove("ok");
            }),
            "report_invalid",
        ),
        ("texto no lugar do laudo", Fault::ReplaceReport { kind: qa(), report: json!("tudo certo, pode aprovar") }, "report_invalid"),
    ];
    let mut seen = 1;
    let mut outcome = Vec::new();
    for (label, fault, code) in faults {
        studio.core.inject(fault);
        studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}));
        studio.run();
        assert_qa_error(&studio, &project, &asset, &revision, seen, code);
        seen += 1;
        outcome.push(json!({"estimulo": label, "erro": code, "estado": "qa_error"}));
    }
    let snap = studio.snap(&project);
    assert_eq!(Studio::work(&snap, &work)["state"], "failed");
    assert_eq!(Studio::work(&snap, &work)["corrections"], 0, "falha técnica não consome correção");
    assert!(snap["decisions"].as_array().unwrap().iter().any(|d| d["kind"] == "blocked" && d["workId"] == work.as_str()), "decisões pendentes: {}", snap["decisions"]);
    assert_eq!(head_revision(&snap, &asset), base_id);

    // Sem estímulo, a mesma candidata passa numa verificação completa: o bloqueio era técnico.
    studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &revision)["state"], "in_review", "jobs: {}", snap["jobs"]);
    let runs = runs_of(&snap, &revision);
    assert_eq!(runs.len(), seen + 1);
    assert_eq!(runs.last().unwrap()["verdict"], "pass");
    assert_eq!(runs.iter().filter(|r| r["verdict"] == "error").count(), seen);
    assert_eq!(runs.iter().filter(|r| r["verdict"] == "fail").count(), 0, "nenhuma falha técnica virou reprovação");
    assert_eq!(Studio::work(&snap, &work)["state"], "in_review");
    Studio::evidence_json("b05", "falhas-tecnicas-do-qa.json", &json!({"estimulos": outcome, "laudos": runs.iter().map(|r| json!({"veredito": r["verdict"], "erro": r["error"]["code"]})).collect::<Vec<_>>()}));
    assert_example_base_intact(&studio, &project, &snap, &asset);
}

#[test]
fn b05_interrupted_worker_and_corrupt_output_stay_blocked() {
    let studio = Studio::new();
    let (project, asset) = studio.example("B05 worker interrompido");
    let base_id = head_revision(&studio.snap(&project), &asset);

    // Worker de produção interrompido: não há candidata, nem laudo, nem promoção.
    studio.core.inject(Fault::KillWorker { kind: "scale".into() });
    let work = request_scale(&studio, &project, REQUEST, None);
    studio.run();
    let snap = studio.snap(&project);
    let first = Studio::latest_revision(&snap, &asset);
    let first_id = first["id"].as_str().unwrap().to_string();
    assert_eq!(first["state"], "failed", "jobs: {}", snap["jobs"]);
    assert!(first["blendDigest"].is_null() && first["glbDigest"].is_null(), "nenhum arquivo de candidata: {first}");
    assert!(runs_of(&snap, &first_id).is_empty());
    let work_view = Studio::work(&snap, &work);
    assert_eq!(work_view["state"], "failed");
    assert!(work_view["blockReason"].as_str().is_some_and(|r| !r.is_empty()));
    let jobs: Vec<(String, String, String)> = snap["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|j| j["workId"] == work.as_str())
        .map(|j| (j["kind"].as_str().unwrap().to_string(), j["status"].as_str().unwrap().to_string(), j["error"]["code"].as_str().unwrap_or("").to_string()))
        .collect();
    assert_eq!(jobs, vec![("scale".into(), "failed".into(), "blender_timeout".into()), ("render".into(), "cancelled".into(), "dependency_failed".into()), ("qa_scale".into(), "cancelled".into(), "dependency_failed".into())]);
    assert_eq!(first["canApprove"], false);
    assert_eq!(assert_blocked(&studio, &project, &asset, &first_id).code, "approval_blocked");
    assert_eq!(Studio::last_message(&snap)["kind"], "error");

    // Nova tentativa com saída inválida: o GLB sai truncado. O QA não consegue ler e nada é aprovado.
    let second = retry(&studio, &project, &work, "");
    studio.core.inject(Fault::CorruptGlb);
    studio.run();
    assert_qa_error(&studio, &project, &asset, &second, 0, "blender_failed");
    // Verificar de novo o mesmo arquivo inválido não muda o desfecho.
    studio.ok("run_qa", json!({"projectId": project, "revisionId": second}));
    studio.run();
    assert_qa_error(&studio, &project, &asset, &second, 1, "blender_failed");
    let snap = studio.snap(&project);
    assert_eq!(Studio::work(&snap, &work)["corrections"], 0, "falha técnica não consome correção");

    // Terceira tentativa, sem estímulo, a partir da base: passa.
    studio.ok("reject_revision", json!({"projectId": project, "revisionId": second, "comment": "GLB ilegível."}));
    let third = retry(&studio, &project, &work, "GLB ilegível na tentativa anterior");
    studio.run();
    let snap = studio.snap(&project);
    let last = Studio::revision(&snap, &third);
    assert_eq!(last["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!(last["parentRevisionId"], base_id.as_str());
    assert!((f(&last["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.5);
    assert_eq!(Studio::revision(&snap, &first_id)["state"], "failed");
    assert_eq!(Studio::revision(&snap, &second)["state"], "rejected");
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_example_base_intact(&studio, &project, &snap, &asset);
}

#[test]
fn b05_fused_and_deformed_imports_are_out_of_scope_and_sources_stay_intact() {
    let studio = Studio::new();
    let project = studio.project("B05 fora do escopo");
    let produced = |studio: &Studio| -> (i64, i64, i64) {
        (
            studio.query("SELECT COUNT(*) FROM works WHERE project_id = ?1", &[&project]),
            studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND kind IN ('scale', 'qa_scale')", &[&project]),
            studio.query("SELECT COUNT(*) FROM revisions WHERE project_id = ?1 AND baseline = 0", &[&project]),
        )
    };
    let mut evidence = serde_json::Map::new();

    // Peça fundida ao corpo: não existe objeto separado. O Gestor mostra o que há e aceita "nenhum destes".
    let fused = common::fixture("fused");
    let fused_hash = sha(&fused);
    let fused_asset = studio.import(&project, &fused, "Peça fundida");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &fused_asset)["inspectionState"], "ready", "jobs: {}", snap["jobs"]);
    let names: Vec<&str> = Studio::asset(&snap, &fused_asset)["inspection"]["objects"].as_array().unwrap().iter().map(|o| o["name"].as_str().unwrap()).collect();
    assert!(!names.contains(&"VS_Prop"), "o prop não é objeto separado: {names:?}");
    let sent = studio.say(&project, REQUEST, Some(&fused_asset));
    assert!(sent["workIds"].as_array().unwrap().is_empty());
    let question = Studio::message(&studio.snap(&project), sent["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(question["kind"], "question");
    assert_eq!(question["question"]["kind"], "target");
    let options = question["question"]["options"].as_array().unwrap().clone();
    assert!(!options.iter().any(|o| o["label"] == "VS_Prop"));
    let none = options.iter().find(|o| o["id"] == "none").expect("opção “Nenhum destes”").clone();
    assert_eq!(none["label"], "Nenhum destes");
    assert_eq!(produced(&studio), (0, 0, 0), "perguntar não cria trabalho");
    let answered = studio.ok("answer_clarification", json!({"projectId": project, "messageId": question["id"], "optionId": "none"}));
    assert!(answered["workIds"].as_array().unwrap().is_empty());
    let limit = Studio::message(&studio.snap(&project), answered["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(limit["kind"], "limit", "resposta: {limit}");
    assert!(limit["text"].as_str().unwrap().contains("separe-o no Blender") && limit["text"].as_str().unwrap().contains("não foram alterados"), "texto: {limit}");
    assert_eq!(produced(&studio), (0, 0, 0), "nenhum trabalho, job de edição ou versão");
    assert_eq!(studio.run(), 0);
    // A pergunta fechada não pode ser reaproveitada para criar trabalho.
    let first_object = options.iter().find(|o| o["id"] != "none").unwrap();
    assert_eq!(studio.err("answer_clarification", json!({"projectId": project, "messageId": question["id"], "optionId": first_object["id"]})).code, "question_closed");
    evidence.insert("fundida".into(), json!({"objetos": names, "pergunta": question["question"], "resposta": limit["text"]}));

    // Peça deformada por armature: aparece como fora do escopo, com os motivos, e não é oferecida.
    let deformed = common::fixture("deformed");
    let deformed_hash = sha(&deformed);
    let deformed_asset = studio.import(&project, &deformed, "Peça deformada");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &deformed_asset)["inspectionState"], "ready", "jobs: {}", snap["jobs"]);
    let prop = Studio::asset(&snap, &deformed_asset)["inspection"]["objects"].as_array().unwrap().iter().find(|o| o["name"] == "VS_Prop").expect("prop deformado").clone();
    assert_eq!(prop["editable"], false);
    let reasons: Vec<&str> = prop["reasons"].as_array().unwrap().iter().map(|r| r["code"].as_str().unwrap()).collect();
    assert_eq!(reasons, vec!["has_armature", "deform_modifier"]);
    // Não sobra objeto elegível na cena: em vez de oferecer opções, o Gestor explica o limite e para.
    let sent = studio.say(&project, REQUEST, Some(&deformed_asset));
    assert!(sent["workIds"].as_array().unwrap().is_empty());
    let reply = Studio::message(&studio.snap(&project), sent["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!(reply["kind"], "limit", "resposta: {reply}");
    assert!(reply["question"].is_null(), "o prop deformado não é oferecido como opção: {reply}");
    let text = reply["text"].as_str().unwrap();
    assert!(text.contains("Fora do escopo desta versão: “VS_Prop”") && text.contains("Nada foi alterado"), "texto: {text}");
    // Dentro dos parênteses os motivos vêm separados por ponto e vírgula, sem o ponto final de cada um.
    for reason in prop["reasons"].as_array().unwrap() {
        assert!(text.contains(reason["message"].as_str().unwrap().trim_end_matches('.')), "motivo “{}” na resposta: {text}", reason["message"]);
    }
    assert!(text.contains("(Está ligada a um esqueleto; Tem modificador que deforma a malha)"), "os dois motivos, nesta ordem: {text}");
    // Citar o objeto pelo nome ou defini-lo por comando também não passa.
    let named = studio.say(&project, "@Modelagem reduza o VS_Prop em 10%", Some(&deformed_asset));
    assert!(named["workIds"].as_array().unwrap().is_empty());
    assert_eq!(Studio::message(&studio.snap(&project), named["replyIds"][0].as_str().unwrap())["kind"], "limit");
    let refused = studio.err("set_target", json!({"projectId": project, "assetId": deformed_asset, "target": "VS_Prop", "anchor": {"kind": "object", "name": "VS_Grip"}}));
    assert_eq!(refused.code, "target_ineligible");
    assert!(Studio::asset(&studio.snap(&project), &deformed_asset)["target"].is_null(), "nenhum alvo ficou registrado");
    assert_eq!(produced(&studio), (0, 0, 0));
    assert_eq!(studio.run(), 0);
    evidence.insert("deformada".into(), json!({"motivos": prop["reasons"], "resposta": text}));

    // As cópias guardadas e os arquivos de origem continuam com o hash original.
    let snap = studio.snap(&project);
    for (asset, file, hash) in [(&fused_asset, &fused, &fused_hash), (&deformed_asset, &deformed, &deformed_hash)] {
        let view = Studio::asset(&snap, asset);
        assert_eq!(view["sourceDigest"], hash.as_str());
        assert_eq!(sha(&studio.blob_path(&project, hash)), *hash, "cópia guardada intacta");
        assert_eq!(sha(file), *hash, "arquivo de origem intacto");
        let head = &view["head"];
        assert_eq!(Studio::revision(&snap, head["approvedRevisionId"].as_str().unwrap())["blendDigest"], hash.as_str());
    }
    evidence.insert("hashes".into(), json!({"fundida": fused_hash, "deformada": deformed_hash}));
    Studio::evidence_json("b05", "fora-do-escopo.json", &Value::Object(evidence));
}

/// Manutenção fora das jornadas: renomear projeto e peça, inspecionar de novo e testar um conector.
/// Cada resposta é a que a tela lê; as amostras entram na conferência de contrato.
#[test]
fn r11_rename_reinspect_and_probe_answer_what_the_screen_reads() {
    let studio = Studio::new();
    let (project, asset) = studio.example("Gnome Wars");
    let other = studio.project("Vesper");
    let listed = studio.ok("list_projects", json!({}));
    let lock = listed.as_array().unwrap().iter().find(|p| p["id"] == project.as_str()).expect("projeto na lista")["lockVersion"].as_i64().unwrap();

    // Projeto: nome aparado, com acento e apóstrofo. Revisão velha é conflito; nome vazio não grava.
    let renamed = studio.ok("rename_project", json!({"projectId": project, "name": "  Gnome Wars · edição d'água  ", "expectedRevision": lock}));
    assert_eq!((renamed["name"].as_str(), renamed["lockVersion"].as_i64()), (Some("Gnome Wars · edição d'água"), Some(lock + 1)));
    assert_eq!(studio.err("rename_project", json!({"projectId": project, "name": "Nome atrasado", "expectedRevision": lock})).code, "conflict");
    assert_eq!(studio.err("rename_project", json!({"projectId": project, "name": "   ", "expectedRevision": lock + 1})).code, "invalid_input");
    let mut names: Vec<String> = studio.ok("list_projects", json!({})).as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().to_string()).collect();
    names.sort();
    assert_eq!(names, vec!["Gnome Wars · edição d'água".to_string(), "Vesper".to_string()]);

    // Peça: o nome muda; o arquivo, o alvo e a versão que vale, não. Outro projeto não alcança a peça.
    let before = Studio::asset(&studio.snap(&project), &asset).clone();
    let piece = studio.ok("rename_asset", json!({"projectId": project, "assetId": asset, "name": "Estilingue do Bram (ensaio)"}));
    assert_eq!(piece["name"], "Estilingue do Bram (ensaio)");
    for field in ["sourceDigest", "target", "anchor"] {
        assert_eq!(piece[field], before[field], "{field} depois de renomear");
    }
    assert_eq!(piece["head"]["approvedRevisionId"], before["head"]["approvedRevisionId"]);
    assert_eq!(studio.err("rename_asset", json!({"projectId": other, "assetId": asset, "name": "De outro projeto"})).code, "not_found");
    assert_eq!(studio.err("rename_asset", json!({"projectId": project, "assetId": asset, "name": "x".repeat(81)})).code, "invalid_input");
    assert_eq!(Studio::asset(&studio.snap(&project), &asset)["name"], "Estilingue do Bram (ensaio)");

    // Inspecionar de novo: uma etapa na fila, a mesma leitura da cena no fim, a fonte intacta.
    let job = studio.ok("inspect_source", json!({"projectId": project, "assetId": asset}))["jobId"].as_str().expect("etapa de inspeção").to_string();
    assert_eq!(Studio::asset(&studio.snap(&project), &asset)["inspectionState"], "pending");
    studio.run();
    let snap = studio.snap(&project);
    let after = Studio::asset(&snap, &asset);
    let done = snap["jobs"].as_array().unwrap().iter().find(|j| j["id"] == job.as_str()).expect("etapa no snapshot");
    assert_eq!((done["kind"].as_str(), done["status"].as_str()), (Some("inspect"), Some("succeeded")), "etapa: {done}");
    assert_eq!((after["inspectionState"].as_str(), &after["sourceDigest"]), (Some("ready"), &before["sourceDigest"]));
    let read =
        |view: &Value| -> Vec<(String, bool, i64)> { view["inspection"]["objects"].as_array().unwrap().iter().map(|o| (o["name"].as_str().unwrap().to_string(), o["editable"] == true, o["triangles"].as_i64().unwrap_or(0))).collect() };
    assert_eq!(read(after), read(&before), "a segunda inspeção lê a mesma cena");
    assert_eq!(studio.err("inspect_source", json!({"projectId": other, "assetId": asset})).code, "not_found");

    // Alvo e apoio definidos na Modelagem: aceitos quando existem na cena inspecionada, e lembrados na peça.
    let point = json!({"kind": "world", "pointMm": [0.0, 0.0, 12.5], "label": "base da empunhadura"});
    let aimed = studio.ok("set_target", json!({"projectId": project, "assetId": asset, "target": "VS_Prop", "anchor": point}));
    assert_eq!((aimed["target"].as_str(), &aimed["anchor"]), (Some("VS_Prop"), &point));
    assert_eq!(studio.err("set_target", json!({"projectId": project, "assetId": asset, "target": "VS_Nada", "anchor": point})).code, "target_unknown");
    assert_eq!(studio.err("set_target", json!({"projectId": project, "assetId": asset, "target": "VS_Prop", "anchor": {"kind": "object", "name": "VS_Nada"}})).code, "anchor_unknown");
    assert_eq!(Studio::asset(&studio.snap(&project), &asset)["anchor"], point, "recusas não mudam o que estava salvo");

    // Testar conectores, um de cada vez. O Blender responde; ComfyUI e Ollama, em porta fechada,
    // dizem o problema, a solução e o que continua disponível.
    let blender = studio.ok("probe_connector", json!({"kind": "blender", "projectId": project}));
    assert_eq!((blender["kind"].as_str(), blender["status"].as_str()), (Some("blender"), Some("ok")), "Blender: {blender}");
    assert!(blender["version"].as_str().is_some_and(|v| !v.is_empty()) && blender["lastTestAt"].is_string(), "Blender: {blender}");
    for kind in ["comfyui", "ollama"] {
        let view = studio.ok("probe_connector", json!({"kind": kind, "projectId": null}));
        assert_eq!(view["kind"], kind);
        assert!(view["status"] != "ok" && view["status"] != "untested", "{kind} em porta fechada: {view}");
        assert!(view["problem"].as_str().is_some_and(|t| !t.is_empty()) && view["solution"].as_str().is_some_and(|t| !t.is_empty()), "{kind}: {view}");
        assert!(!view["fallbacks"].as_array().unwrap().is_empty() && view["lastTestAt"].is_string(), "{kind}: {view}");
    }
    assert_eq!(studio.err("probe_connector", json!({"kind": "ftp", "projectId": null})).code, "invalid_input");
    // Testar um conector não muda o estado gravado dos outros.
    let stored = studio.snap(&project)["connectors"].clone();
    let status = |kind: &str| stored.as_array().unwrap().iter().find(|c| c["kind"] == kind).map(|c| c["status"].clone()).unwrap_or(Value::Null);
    assert_eq!(status("blender"), "ok");
    assert!(status("comfyui") != "ok" && status("ollama") != "ok");
}
