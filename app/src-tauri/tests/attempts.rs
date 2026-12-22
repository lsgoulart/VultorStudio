//! Tentativas, fila e decisão fora do caminho feliz: nova verificação pendente, laudo tardio, tentativa
//! substituída, etapa cancelada, job encerrado por outro caminho e pânico num executor.
//! Achados da revisão independente do núcleo. Tudo em projeto descartável, com Blender real.

mod common;

use common::Studio;
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use vultorstudio_lib::jobs::Fault;

const REQUEST: &str = "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem";

fn head_lock(snap: &Value, asset: &str) -> i64 {
    Studio::asset(snap, asset)["head"]["lockVersion"].as_i64().expect("trava da peça")
}

fn request_scale(studio: &Studio, project: &str, text: &str) -> String {
    let sent = studio.say(project, text, None);
    let works = sent["workIds"].as_array().unwrap();
    assert_eq!(works.len(), 1, "um trabalho: {sent} · {}", Studio::last_message(&studio.snap(project)));
    works[0].as_str().unwrap().to_string()
}

fn current(studio: &Studio, project: &str, work: &str) -> String {
    Studio::work(&studio.snap(project), work)["currentRevisionId"].as_str().expect("versão do trabalho").to_string()
}

fn revision_state(studio: &Studio, project: &str, revision: &str) -> String {
    studio.query("SELECT state FROM revisions WHERE project_id = ?1 AND id = ?2", &[&project, &revision])
}

fn work_state(studio: &Studio, project: &str, work: &str) -> String {
    studio.query("SELECT state FROM works WHERE project_id = ?1 AND id = ?2", &[&project, &work])
}

fn job_status(studio: &Studio, job: &str) -> String {
    studio.query("SELECT status FROM jobs WHERE id = ?1", &[&job])
}

fn qa_runs(studio: &Studio, project: &str, revision: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2", &[&project, &revision])
}

fn approve(studio: &Studio, project: &str, asset: &str, revision: &str) -> vultorstudio_lib::error::AppResult<Value> {
    let lock = head_lock(&studio.snap(project), asset);
    studio.cmd("approve_revision", json!({"projectId": project, "revisionId": revision, "expectedRevision": lock}))
}

fn commands_of(work: &Value) -> Vec<String> {
    work["actions"].as_array().unwrap().iter().filter_map(|a| a["command"].as_str()).map(String::from).collect()
}

/// Candidata aprovada pelo QA, com o aviso reconhecido: só falta a decisão.
fn ready_to_approve(name: &str) -> (Studio, String, String, String, String) {
    let studio = Studio::new();
    let (project, asset) = studio.example(name);
    let work = request_scale(&studio, &project, REQUEST);
    studio.run();
    let revision = current(&studio, &project, &work);
    assert_eq!(revision_state(&studio, &project, &revision), "in_review", "jobs: {}", studio.snap(&project)["jobs"]);
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": revision, "code": "anchor_reference_only"}));
    assert_eq!(Studio::revision(&studio.snap(&project), &revision)["canApprove"], true);
    (studio, project, asset, work, revision)
}

/// Pastas de trabalho de etapas que ainda existem no projeto.
fn work_dirs(studio: &Studio, project: &str) -> Vec<String> {
    let root = studio.core.paths.project_dir(project).join("jobs");
    match std::fs::read_dir(&root) {
        Ok(entries) => entries.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).collect(),
        Err(_) => Vec::new(),
    }
}

#[test]
fn d02_pending_reverification_blocks_approval_and_cancelling_it_keeps_the_report() {
    let (studio, project, asset, work, revision) = ready_to_approve("Gnome Wars nova verificação");
    let head_before = Studio::asset(&studio.snap(&project), &asset)["head"].clone();
    // Etapa concluída não deixa cópia de cena para trás: o que vale está guardado por hash.
    assert_eq!(work_dirs(&studio, &project), Vec::<String>::new(), "pastas de trabalho que sobraram");

    // Nova verificação pedida: enquanto ela não termina, a decisão espera. Na tela e por comando direto.
    let job = studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}))["jobId"].as_str().expect("job de verificação").to_string();
    assert_eq!(job_status(&studio, &job), "queued");
    let snap = studio.snap(&project);
    let view = Studio::revision(&snap, &revision);
    assert_eq!(view["canApprove"], false);
    assert!(view["blockers"].as_array().unwrap().iter().any(|b| b.as_str().unwrap().contains("nova verificação")), "pendências: {}", view["blockers"]);
    let refused = approve(&studio, &project, &asset, &revision).unwrap_err();
    assert_eq!(refused.code, "approval_blocked");
    assert!(refused.message.contains("nova verificação"), "{}", refused.message);
    assert_eq!(Studio::asset(&studio.snap(&project), &asset)["head"], head_before, "nada foi promovido");

    // Cancelar a nova verificação não derruba o trabalho nem a versão: o laudo anterior continua valendo.
    let cancelled = studio.ok("cancel_job", json!({"projectId": project, "jobId": job}));
    assert_eq!(cancelled["status"], "cancelled");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &revision).as_str()), ("in_review", "in_review"));
    assert_eq!(qa_runs(&studio, &project, &revision), 1);
    assert_eq!(Studio::revision(&studio.snap(&project), &revision)["canApprove"], true);

    // Verificação repetida até o fim: dois laudos, e a aprovação passa.
    studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}));
    assert_eq!(approve(&studio, &project, &asset, &revision).unwrap_err().code, "approval_blocked");
    studio.run();
    assert_eq!(qa_runs(&studio, &project, &revision), 2);
    assert_eq!(revision_state(&studio, &project, &revision), "in_review");
    approve(&studio, &project, &asset, &revision).expect("aprovação depois do segundo laudo");
    assert_eq!(revision_state(&studio, &project, &revision), "approved");
    let approvals: i64 = studio.query("SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND revision_id = ?2 AND kind = 'approve'", &[&project, &revision]);
    assert_eq!(approvals, 1);
}

#[test]
fn d02_report_that_arrives_after_the_decision_changes_nothing() {
    let (studio, project, _asset, work, revision) = ready_to_approve("Gnome Wars laudo tardio");
    let job = studio.ok("run_qa", json!({"projectId": project, "revisionId": revision}))["jobId"].as_str().unwrap().to_string();

    // A decisão chega enquanto a verificação mede. Simulado por SQL: a rejeição pelo comando cancelaria a
    // verificação ainda na fila, e o caso que interessa é o laudo que já estava a caminho.
    studio.exec("UPDATE revisions SET state = 'rejected' WHERE project_id = ?1 AND id = ?2", &[&project, &revision]);
    studio.exec("UPDATE works SET state = 'rejected' WHERE project_id = ?1 AND id = ?2", &[&project, &work]);
    let measurements: String = studio.query("SELECT measurements FROM revisions WHERE project_id = ?1 AND id = ?2", &[&project, &revision]);
    assert_eq!(studio.run(), 1, "a verificação roda até o fim");

    assert_eq!(job_status(&studio, &job), "succeeded");
    let output: String = studio.query("SELECT output FROM jobs WHERE id = ?1", &[&job]);
    assert!(output.contains("\"discarded\":true"), "saída do job: {output}");
    assert_eq!(qa_runs(&studio, &project, &revision), 1, "nenhum laudo novo foi gravado");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &revision).as_str()), ("rejected", "rejected"));
    assert_eq!(studio.query::<String>("SELECT measurements FROM revisions WHERE project_id = ?1 AND id = ?2", &[&project, &revision]), measurements);
    let noted: i64 = studio.query("SELECT COUNT(*) FROM journal WHERE project_id = ?1 AND job_id = ?2 AND outcome = 'laudo descartado'", &[&project, &job]);
    assert_eq!(noted, 1, "o descarte fica no diário");
}

#[test]
fn b02_superseded_attempt_cannot_be_verified_or_decided() {
    let studio = Studio::new();
    let (project, asset) = studio.example("Gnome Wars tentativa antiga");
    let args = json!({"fileName": "mutated.blend", "valueMm": 8.0, "exportGlb": true});
    studio.core.inject(Fault::MutateCandidate { script: common::test_scripts().join("mutate.py"), mutation: "translate_target".into(), args });
    let head = Studio::asset(&studio.snap(&project), &asset)["head"].clone();
    let work = request_scale(&studio, &project, REQUEST);
    studio.run();
    let old = current(&studio, &project, &work);
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &old).as_str()), ("qa_failed", "qa_failed"));

    // Nova tentativa na fila. A anterior fica no histórico e não conduz mais o trabalho.
    let new = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": ""}))["revisionId"].as_str().unwrap().to_string();
    assert_ne!(new, old);
    let queued = |studio: &Studio| -> i64 { studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status = 'queued'", &[&project, &work]) };
    let waiting = queued(&studio);
    assert!(waiting >= 3, "etapas da nova tentativa na fila: {waiting}");

    let verify = studio.err("run_qa", json!({"projectId": project, "revisionId": old}));
    assert_eq!(verify.code, "qa_unavailable");
    assert!(verify.message.contains("substituída"), "{}", verify.message);
    let reject = studio.err("reject_revision", json!({"projectId": project, "revisionId": old, "comment": "Fora do lugar."}));
    assert_eq!(reject.code, "revision_superseded");
    let changes = studio.err("request_changes", json!({"projectId": project, "revisionId": old, "comment": "A pega saiu da mão.", "region": null}));
    assert_eq!(changes.code, "revision_superseded");
    assert_eq!(queued(&studio), waiting, "a fila da tentativa atual não foi tocada");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &old).as_str()), ("ready", "qa_failed"));
    let decided: i64 = studio.query("SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND revision_id = ?2", &[&project, &old]);
    assert_eq!(decided, 0);

    // Pelo Gestor, a nova verificação vai para a tentativa atual, nunca para a antiga.
    studio.run();
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &new).as_str()), ("in_review", "in_review"));
    let said = studio.say(&project, "@Vega verifique de novo o estilingue", None);
    studio.run();
    assert_eq!(qa_runs(&studio, &project, &new), 2, "resposta: {said} · {}", Studio::last_message(&studio.snap(&project)));
    assert_eq!(qa_runs(&studio, &project, &old), 1);
    let now = Studio::asset(&studio.snap(&project), &asset)["head"].clone();
    assert_eq!((&now["approvedRevisionId"], &now["lockVersion"]), (&head["approvedRevisionId"], &head["lockVersion"]), "a versão aprovada da peça não mudou");
}

#[test]
fn d04_cancelling_one_step_ends_the_attempt_and_a_new_attempt_reaches_review() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars etapa cancelada");
    let work = request_scale(&studio, &project, REQUEST);
    let first = current(&studio, &project, &work);
    let step: String = studio.query("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'qa_scale' AND status = 'queued'", &[&project, &work]);

    // Cancelar a verificação antes do primeiro laudo encerra a tentativa inteira, não só aquela etapa.
    let out = studio.ok("cancel_job", json!({"projectId": project, "jobId": step}));
    assert_eq!(out["status"], "cancelled");
    let open: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status IN ('queued', 'running')", &[&project, &work]);
    assert_eq!(open, 0, "nenhuma etapa da tentativa continua na fila");
    assert_eq!(studio.run(), 0, "nada roda depois do cancelamento");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &first).as_str()), ("cancelled", "cancelled"));
    assert_eq!(studio.err("run_qa", json!({"projectId": project, "revisionId": first})).code, "qa_unavailable");
    let snap = studio.snap(&project);
    assert!(commands_of(Studio::work(&snap, &work)).contains(&"retry_work".to_string()), "ações: {}", Studio::work(&snap, &work)["actions"]);

    let second = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": ""}))["revisionId"].as_str().unwrap().to_string();
    studio.run();
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &second).as_str()), ("in_review", "in_review"));
    assert_eq!(revision_state(&studio, &project, &first), "cancelled", "a tentativa cancelada continua no histórico");
}

#[test]
fn d04_job_closed_by_another_path_never_applies_its_result() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars corrida de cancelamento");
    let work = request_scale(&studio, &project, REQUEST);
    let revision = current(&studio, &project, &work);
    let scale: String = studio.query("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]);

    // A corrida perdida, simulada: o job já tem executor e o estado dele é fechado por fora, sem sinal de
    // cancelamento. O Blender termina e o resultado chega para um job que não está mais em execução.
    let core = studio.core.clone();
    let runner = std::thread::spawn(move || core.run_until_idle());
    let deadline = Instant::now() + Duration::from_secs(120);
    while job_status(&studio, &scale) != "running" {
        assert!(Instant::now() < deadline, "o job de escala não começou");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(studio.exec("UPDATE jobs SET status = 'cancelled' WHERE id = ?1 AND status = 'running'", &[&scale]), 1);
    runner.join().expect("a fila terminou");

    assert_eq!(job_status(&studio, &scale), "cancelled", "o resultado não reabriu o job");
    let stored: Option<String> = studio.query("SELECT blend_digest FROM revisions WHERE project_id = ?1 AND id = ?2", &[&project, &revision]);
    assert_eq!(stored, None, "a candidata do job encerrado não foi guardada");
    assert_eq!(revision_state(&studio, &project, &revision), "building");
    assert_eq!(qa_runs(&studio, &project, &revision), 0);
    let succeeded: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status = 'succeeded'", &[&project, &work]);
    assert_eq!(succeeded, 0, "nenhuma etapa seguinte rodou sobre o resultado descartado");
}

#[test]
fn d04_panic_in_one_step_fails_that_step_and_the_queue_keeps_working() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars pânico na etapa");
    studio.core.inject(Fault::Panic { kind: "scale".into() });
    let work = request_scale(&studio, &project, REQUEST);
    let first = current(&studio, &project, &work);
    studio.run();

    let (status, error): (String, String) = (
        studio.query("SELECT status FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]),
        studio.query("SELECT error FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]),
    );
    assert_eq!(status, "failed", "erro: {error}");
    assert!(error.contains("\"code\":\"internal\""), "erro: {error}");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &first).as_str()), ("failed", "failed"));

    // A fila e o banco seguem de pé: a nova tentativa do mesmo trabalho vai até a revisão.
    let second = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": ""}))["revisionId"].as_str().unwrap().to_string();
    studio.run();
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &second).as_str()), ("in_review", "in_review"));
}

#[test]
fn u03_adjustment_inside_the_measuring_tolerance_is_refused_before_any_work() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars ajuste mínimo");
    for text in ["@Modelagem reduza o estilingue em 1% mantendo a empunhadura na mão", "@Modelagem deixe o estilingue em 99,5% mantendo a empunhadura na mão"] {
        let sent = studio.say(&project, text, None);
        assert_eq!(sent["workIds"], json!([]), "{text}: {sent}");
        let last = Studio::last_message(&studio.snap(&project));
        assert_eq!(last["kind"], "limit", "{text}: {last}");
        assert!(last["text"].as_str().unwrap().contains("1%"), "{text}: {last}");
    }
    let works: i64 = studio.query("SELECT COUNT(*) FROM works WHERE project_id = ?1 AND kind = 'scale'", &[&project]);
    assert_eq!(works, 0);
    assert_eq!(studio.run(), 0, "nenhum job de ajuste foi criado");

    // 2% já é distinguível: vira trabalho normalmente.
    let sent = studio.say(&project, "@Modelagem reduza o estilingue em 2% mantendo a empunhadura na mão", None);
    assert_eq!(sent["workIds"].as_array().unwrap().len(), 1, "{sent} · {}", Studio::last_message(&studio.snap(&project)));
}

#[test]
fn d04_step_cancelled_before_a_crash_does_not_come_back_after_reopening() {
    let studio = Studio::new();
    let (project, _asset) = studio.example("Gnome Wars cancelado antes da queda");
    let work = request_scale(&studio, &project, REQUEST);
    let revision = current(&studio, &project, &work);
    let scale: String = studio.query("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]);
    let jobs_before: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1", &[&project]);

    // O que a queda deixa no banco, montado pelo teste: a etapa em execução, com o pedido de parar já gravado.
    assert_eq!(studio.exec("UPDATE jobs SET status = 'running', cancel_requested = 1 WHERE id = ?1 AND status = 'queued'", &[&scale]), 1);
    let studio = studio.restart();

    assert_eq!(job_status(&studio, &scale), "cancelled", "a etapa parada pelo diretor não é marcada como interrompida");
    let jobs_after: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1", &[&project]);
    assert_eq!(jobs_after, jobs_before, "nenhuma nova tentativa foi criada na recuperação");
    let open: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND status IN ('queued', 'running')", &[&project, &work]);
    assert_eq!(open, 0);
    assert_eq!(studio.run(), 0, "o Blender não é aberto para uma etapa cancelada");
    assert_eq!((work_state(&studio, &project, &work).as_str(), revision_state(&studio, &project, &revision).as_str()), ("cancelled", "cancelled"));
    let noted: i64 = studio.query("SELECT COUNT(*) FROM journal WHERE project_id = ?1 AND job_id = ?2 AND outcome = 'cancelamento pedido antes da queda'", &[&project, &scale]);
    assert_eq!(noted, 1);
}
