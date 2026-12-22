//! Critério D04: matar o aplicativo em três pontos e recuperar sem repetir efeitos remotos nem perder a base.
//!
//! O aplicativo que morre é um processo de verdade: este mesmo binário de teste, iniciado de novo só para
//! abrir o núcleo sobre a pasta de dados do teste e rodar a fila como o app faz, e encerrado à força no
//! ponto escolhido. Nada é marcado à mão no banco. Reabrir é abrir o núcleo outra vez sobre os mesmos dados.
//! O ComfyUI é um servidor HTTP controlado, no processo do teste: ele sobrevive à queda, como o real.

mod common;

use common::{Reply, Request, Server, Studio};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vultorstudio_lib::core::{Core, Env};
use vultorstudio_lib::events::MemorySink;
use vultorstudio_lib::storage::DataPaths;

const REQUEST: &str = "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem";
const CHILD_ROOT: &str = "VS_D04_ROOT";

fn f(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn sha(path: &Path) -> String {
    vultorstudio_lib::util::sha256_file(path).unwrap_or_else(|e| panic!("hash de {}: {e}", path.display())).0
}

fn wait_until(what: &str, seconds: u64, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while !ready() {
        assert!(Instant::now() < deadline, "tempo esgotado esperando: {what}");
        std::thread::sleep(Duration::from_millis(40));
    }
}

// ───────────────────────── O aplicativo como processo ─────────────────────────

/// Processo do aplicativo usado pelos testes de queda: abre o núcleo, sobe a fila e fica de pé até ser morto.
/// Sem a variável de ambiente não faz nada.
#[test]
#[ignore = "processo auxiliar: os testes de queda o iniciam e o matam"]
fn d04_app_process() {
    let Some(root) = std::env::var_os(CHILD_ROOT).map(PathBuf::from) else { return };
    let mut env = Env::from_process(root.join("exportações"));
    env.checkpoint = None;
    env.comfy_poll_ms = 50;
    env.comfy_timeout_s = 300;
    env.ollama_timeout_s = 4;
    env.inspect_wait_s = 0;
    let core = Core::open(DataPaths::new(root.clone(), common::resources()), env, Arc::new(MemorySink::default())).expect("abrir o núcleo");
    let _queue = core.spawn_worker();
    std::fs::write(root.join("processo.pronto"), std::process::id().to_string()).expect("sinal de pronto");
    // O limite só existe para não sobrar processo se o teste que o iniciou falhar antes de matá-lo.
    std::thread::sleep(Duration::from_secs(900));
}

struct AppProcess {
    child: Child,
    log: PathBuf,
}

impl AppProcess {
    /// Inicia o aplicativo em outro processo, sobre a mesma pasta de dados do teste.
    fn start(studio: &Studio) -> AppProcess {
        let ready = studio.root.join("processo.pronto");
        let _ = std::fs::remove_file(&ready);
        let log = studio.root.join("processo.log");
        let out = std::fs::File::create(&log).expect("log do processo");
        let err = out.try_clone().expect("log do processo");
        let child = Command::new(std::env::current_exe().expect("binário de teste"))
            .args(["d04_app_process", "--exact", "--ignored", "--nocapture", "--test-threads=1"])
            .env(CHILD_ROOT, &studio.root)
            .stdin(Stdio::null())
            .stdout(out)
            .stderr(err)
            .spawn()
            .expect("iniciar o processo do aplicativo");
        let mut app = AppProcess { child, log };
        let deadline = Instant::now() + Duration::from_secs(90);
        while !ready.exists() {
            if let Ok(Some(status)) = app.child.try_wait() {
                panic!("o processo do aplicativo saiu antes de abrir os dados ({status}): {}", app.log_text());
            }
            assert!(Instant::now() < deadline, "o processo do aplicativo não abriu os dados: {}", app.log_text());
            std::thread::sleep(Duration::from_millis(40));
        }
        app
    }

    fn log_text(&self) -> String {
        std::fs::read_to_string(&self.log).unwrap_or_default()
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Encerra à força, sem aviso: o processo não fecha o banco, não solta a reserva do job nem para o worker.
    fn kill(mut self) -> u32 {
        let pid = self.child.id();
        assert!(matches!(self.child.try_wait(), Ok(None)), "o processo do aplicativo já tinha saído: {}", self.log_text());
        self.child.kill().expect("matar o processo do aplicativo");
        let status = self.child.wait().expect("fim do processo");
        assert!(!status.success(), "o processo foi morto, não saiu por conta própria");
        pid
    }
}

impl Drop for AppProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Processos do Blender iniciados por um processo e ainda vivos, pela tabela de processos do Windows.
fn blender_children(parent: u32) -> Vec<u32> {
    let script = format!("Get-CimInstance Win32_Process -Filter 'ParentProcessId = {parent}' | Where-Object {{ $_.Name -like 'blender*' }} | ForEach-Object {{ $_.ProcessId }}");
    let out = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &script]).stdin(Stdio::null()).output().expect("consultar os processos do sistema");
    assert!(out.status.success(), "consulta de processos falhou: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).lines().filter_map(|line| line.trim().parse().ok()).collect()
}

// ───────────────────────── Auxiliares do estúdio ─────────────────────────

fn head_revision(snap: &Value, asset: &str) -> String {
    Studio::asset(snap, asset)["head"]["approvedRevisionId"].as_str().expect("versão atual").to_string()
}

fn head_lock(snap: &Value, asset: &str) -> i64 {
    Studio::asset(snap, asset)["head"]["lockVersion"].as_i64().expect("lockVersion")
}

fn request_scale(studio: &Studio, project: &str) -> String {
    let sent = studio.say(project, REQUEST, None);
    let works = sent["workIds"].as_array().unwrap();
    assert_eq!(works.len(), 1, "um trabalho: {sent} · {}", Studio::last_message(&studio.snap(project)));
    works[0].as_str().unwrap().to_string()
}

/// Job mais recente de um tipo dentro de um trabalho.
fn job_of(studio: &Studio, project: &str, work: &str, kind: &str) -> String {
    studio.query("SELECT id FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = ?3 ORDER BY attempt DESC, rowid DESC LIMIT 1", &[&project, &work, &kind])
}

fn job_status(studio: &Studio, job: &str) -> String {
    studio.query("SELECT status FROM jobs WHERE id = ?1", &[&job])
}

fn job_view(snap: &Value, job: &str) -> Value {
    snap["jobs"].as_array().unwrap().iter().find(|j| j["id"] == job).cloned().unwrap_or_else(|| panic!("job {job} no snapshot"))
}

fn current_revision(snap: &Value, work: &str) -> Value {
    let id = Studio::work(snap, work)["currentRevisionId"].as_str().expect("versão do trabalho");
    Studio::revision(snap, id).clone()
}

fn has_png(dir: &Path) -> bool {
    std::fs::read_dir(dir).map(|list| list.flatten().any(|e| e.path().extension().is_some_and(|x| x == "png"))).unwrap_or(false)
}

fn promotions(studio: &Studio, project: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND kind IN ('approve', 'restore')", &[&project])
}

fn recoveries(studio: &Studio, project: &str, outcome: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM journal WHERE project_id = ?1 AND step = 'recuperação' AND outcome = ?2", &[&project, &outcome])
}

fn assert_base_intact(studio: &Studio, project: &str, snap: &Value, asset: &str, base_id: &str) {
    let source = Studio::asset(snap, asset)["sourceDigest"].as_str().unwrap().to_string();
    assert_eq!(Studio::revision(snap, base_id)["blendDigest"], source.as_str());
    assert_eq!(Studio::revision(snap, base_id)["state"], "approved");
    assert_eq!(sha(&studio.blob_path(project, &source)), source, "a base guardada no projeto está intacta");
    assert_eq!(sha(&common::resources().join("fixtures").join("estilingue_exemplo.blend")), source, "o exemplo empacotado está intacto");
}

fn files_of(revision: &Value) -> Value {
    json!({"blend": revision["blendDigest"], "glb": revision["glbDigest"], "views": revision["views"], "baseViews": revision["baseViews"]})
}

fn assert_files_on_disk(studio: &Studio, project: &str, revision: &Value) {
    let mut digests: Vec<String> = [&revision["blendDigest"], &revision["glbDigest"]].iter().map(|d| d.as_str().expect("arquivo da candidata").to_string()).collect();
    for key in ["views", "baseViews"] {
        digests.extend(revision[key].as_object().unwrap().values().map(|d| d.as_str().unwrap().to_string()));
    }
    for digest in digests {
        assert_eq!(sha(&studio.blob_path(project, &digest)), digest, "arquivo guardado confere com o registro");
    }
}

// ───────────────────────── Ponto 1 · durante o render ─────────────────────────

#[test]
fn d04_app_killed_during_render_recovers_and_finishes_from_the_intact_base() {
    let studio = Studio::new();
    let (project, asset) = studio.example("D04 queda no render");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let work = request_scale(&studio, &project);
    let render = job_of(&studio, &project, &work, "render");
    let render_dir = studio.core.paths.job_dir(&project, &render, 1);
    let reports = |dir: &Path| (dir.join("base").join("report.json").exists(), dir.join("candidate").join("report.json").exists());

    // O aplicativo roda a fila em outro processo e morre com o Blender no meio do render.
    let app = AppProcess::start(&studio);
    wait_until("o Blender gravar a primeira vista", 300, || job_status(&studio, &render) == "running" && has_png(&render_dir.join("base")));
    let mut workers = Vec::new();
    for _ in 0..4 {
        workers = blender_children(app.pid());
        if !workers.is_empty() {
            break;
        }
    }
    assert!(!workers.is_empty(), "havia um Blender renderizando para o aplicativo");
    let finished_before = reports(&render_dir);
    assert!(!finished_before.1, "o render ainda não tinha terminado quando o aplicativo morreu");
    assert_eq!(job_status(&studio, &render), "running");
    let pid = app.kill();

    // O Blender do aplicativo morto morre junto: não sobra processo escrevendo na pasta do projeto.
    wait_until("o Blender do aplicativo morto encerrar", 20, || blender_children(pid).is_empty());

    // O que a queda deixou: job reservado e "em execução" por um aplicativo que não existe mais.
    let (status, lease): (String, Option<String>) = (job_status(&studio, &render), studio.query("SELECT lease_owner FROM jobs WHERE id = ?1", &[&render]));
    assert_eq!(status, "running");
    assert!(lease.as_deref().is_some_and(|owner| owner != studio.core.instance), "reserva de outro processo: {lease:?}");
    let snap = studio.snap(&project);
    let left = current_revision(&snap, &work);
    assert_eq!(left["state"], "candidate");
    assert!(left["blendDigest"].is_string() && left["glbDigest"].is_string(), "a escala já tinha gravado a candidata");
    assert_eq!(left["views"], json!({}), "nenhuma vista registrada pelo render que morreu");
    assert_eq!(Studio::work(&snap, &work)["state"], "running");
    assert_eq!(head_revision(&snap, &asset), base_id);

    // Reabrir: o job órfão vira interrompido e nasce uma nova tentativa na mesma posição da fila.
    let studio = studio.restart();
    let snap = studio.snap(&project);
    let orphan = job_view(&snap, &render);
    assert_eq!((orphan["status"].as_str(), orphan["error"]["code"].as_str()), (Some("interrupted"), Some("job_interrupted")), "job órfão: {orphan}");
    let retried = job_of(&studio, &project, &work, "render");
    assert_ne!(retried, render);
    let again = job_view(&snap, &retried);
    assert_eq!((again["status"].as_str(), again["attempt"].as_i64()), (Some("queued"), Some(2)));
    let marks: i64 = studio.query("SELECT json_extract(input, '$.recoveries') FROM jobs WHERE id = ?1", &[&retried]);
    assert_eq!(marks, 1);
    let qa = job_of(&studio, &project, &work, "qa_scale");
    assert_eq!(job_status(&studio, &qa), "queued");
    let edges: i64 = studio.query("SELECT COUNT(*) FROM job_edges WHERE from_job = ?1 AND to_job = ?2", &[&retried, &qa]);
    assert_eq!(edges, 1, "a verificação espera pelo novo render");
    assert_eq!(recoveries(&studio, &project, "nova tentativa após queda"), 1);
    assert_eq!(current_revision(&snap, &work)["state"], "candidate");

    // A fila termina sozinha: render de novo, depois a verificação. A escala não é refeita.
    assert_eq!(studio.run(), 2, "render e verificação");
    let snap = studio.snap(&project);
    let done = current_revision(&snap, &work);
    assert_eq!(done["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!((done["blendDigest"].clone(), done["glbDigest"].clone()), (left["blendDigest"].clone(), left["glbDigest"].clone()), "a candidata é a mesma gravada antes da queda");
    let scales: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]);
    assert_eq!(scales, 1);
    for key in ["views", "baseViews"] {
        assert_eq!(done[key].as_object().unwrap().len(), 4, "{key}: {}", done[key]);
    }
    assert_files_on_disk(&studio, &project, &done);
    let run = snap["qaRuns"].as_array().unwrap().iter().find(|r| r["revisionId"] == done["id"]).expect("laudo").clone();
    assert_eq!(run["verdict"], "pass");
    assert!((f(&done["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.5 && (f(&done["measurements"]["baseHeightMm"]) - 160.0).abs() < 0.5, "medidas: {}", done["measurements"]);
    assert_eq!(reports(&render_dir), finished_before, "o render que morreu não continuou em segundo plano");
    assert_eq!(head_revision(&snap, &asset), base_id, "nada foi promovido pela recuperação");
    assert_eq!(promotions(&studio, &project), 0);
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);
    for view in ["camera", "front"] {
        studio.evidence(&project, "d04-render", &format!("depois-da-queda-candidata-{view}.png"), done["views"][view].as_str().unwrap());
        studio.evidence(&project, "d04-render", &format!("depois-da-queda-base-{view}.png"), done["baseViews"][view].as_str().unwrap());
    }

    // A decisão continua com o diretor, e funciona.
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": done["id"], "code": "anchor_reference_only"}));
    let approved = studio.ok("approve_revision", json!({"projectId": project, "revisionId": done["id"], "expectedRevision": head_lock(&snap, &asset)}));
    assert_eq!(approved["head"]["approvedRevisionId"], done["id"]);
    studio.run();
    Studio::evidence_json(
        "d04-render",
        "queda-durante-o-render.json",
        &json!({"processoMorto": pid, "blenderDoProcesso": workers, "jobOrfao": orphan, "novaTentativa": again, "laudo": {"veredito": run["verdict"], "medidas": done["measurements"]}, "jobsDepois": snap["jobs"]}),
    );
}

/// Quedas repetidas na mesma etapa não viram laço: na terceira a recuperação para, diz a verdade e deixa a
/// decisão de tentar de novo com o diretor.
#[test]
fn d04_repeated_crashes_stop_after_three_recoveries_and_leave_a_truthful_dead_end_free_state() {
    let mut studio = Studio::new();
    let (project, asset) = studio.example("D04 quedas repetidas");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let work = request_scale(&studio, &project);
    let revision = Studio::work(&studio.snap(&project), &work)["currentRevisionId"].as_str().unwrap().to_string();
    let mut killed = Vec::new();
    let mut orphans = Vec::new();
    for round in 1..=3_i64 {
        let scale = job_of(&studio, &project, &work, "scale");
        let app = AppProcess::start(&studio);
        // O gatilho é o estado gravado no banco, conferido a cada 40 ms: a escala dura poucos segundos e uma
        // consulta lenta à tabela de processos poderia cair já no render. A pausa curta deixa o Blender subir.
        wait_until("a escala começar", 120, || job_status(&studio, &scale) == "running");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(job_status(&studio, &scale), "running", "queda {round}: a escala estava em execução");
        let pid = app.kill();
        wait_until("o Blender do aplicativo morto encerrar", 20, || blender_children(pid).is_empty());
        killed.push(pid);
        studio = studio.restart();
        let snap = studio.snap(&project);
        let orphan = job_view(&snap, &scale);
        assert_eq!((orphan["status"].as_str(), orphan["error"]["code"].as_str(), orphan["attempt"].as_i64()), (Some("interrupted"), Some("job_interrupted"), Some(round)), "queda {round}: {orphan}");
        if round < 3 {
            let next = job_of(&studio, &project, &work, "scale");
            assert_ne!(next, scale);
            let marks: i64 = studio.query("SELECT json_extract(input, '$.recoveries') FROM jobs WHERE id = ?1", &[&next]);
            assert_eq!((job_status(&studio, &next).as_str(), marks), ("queued", round));
            assert_eq!(orphan["error"]["action"], "Uma nova tentativa foi criada a partir da base intacta.");
            assert_eq!(Studio::revision(&snap, &revision)["state"], "building", "a tentativa continua viva");
        }
        orphans.push(orphan);
    }

    // Terceira queda: a recuperação automática para. Nada na fila, nada promovido, base intacta.
    let snap = studio.snap(&project);
    let scales: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND work_id = ?2 AND kind = 'scale'", &[&project, &work]);
    assert_eq!(scales, 3, "nenhuma quarta tentativa automática");
    assert_eq!((recoveries(&studio, &project, "nova tentativa após queda"), recoveries(&studio, &project, "desistiu após interrupções repetidas")), (2, 1));
    for kind in ["render", "qa_scale"] {
        let dependent = job_view(&snap, &job_of(&studio, &project, &work, kind));
        assert_eq!((dependent["status"].as_str(), dependent["error"]["code"].as_str()), (Some("cancelled"), Some("dependency_failed")), "{kind}: {dependent}");
    }
    assert_eq!(studio.run(), 0, "a fila ficou vazia");
    assert_eq!(Studio::revision(&snap, &revision)["state"], "failed");
    let stuck = Studio::work(&snap, &work).clone();
    assert_eq!(stuck["state"], "failed");
    assert!(stuck["actions"].as_array().unwrap().iter().any(|a| a["command"] == "retry_work"), "o trabalho oferece nova tentativa: {}", stuck["actions"]);
    // O aviso não promete o que não aconteceu: nesta queda nenhuma tentativa nova foi criada.
    let gave_up = &orphans[2]["error"];
    let said = Studio::last_message(&snap);
    assert_eq!(said["kind"], "error", "mensagem: {said}");
    for text in [gave_up["action"].as_str().unwrap(), said["text"].as_str().unwrap()] {
        assert!(!text.contains("foi criada"), "não houve nova tentativa automática: {text}");
        assert!(text.contains("Peça uma nova tentativa") && text.contains("a base continua intacta"), "o que fazer agora: {text}");
    }
    assert!(gave_up["message"].as_str().unwrap().contains("3 vezes seguidas"), "motivo: {gave_up}");
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_eq!(promotions(&studio, &project), 0);
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);

    // A saída é do diretor: nova tentativa a partir da base, que termina em revisão.
    let retried = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": "O computador desligou três vezes"}));
    assert_ne!(retried["revisionId"], revision.as_str());
    studio.run();
    let snap = studio.snap(&project);
    let done = Studio::revision(&snap, retried["revisionId"].as_str().unwrap()).clone();
    assert_eq!(done["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert!((f(&done["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.5, "medidas: {}", done["measurements"]);
    assert_eq!(Studio::revision(&snap, &revision)["state"], "failed", "a tentativa interrompida continua no histórico");
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);
    Studio::evidence_json(
        "d04-render",
        "quedas-repetidas.json",
        &json!({"processosMortos": killed, "jobsInterrompidos": orphans, "mensagemDoGestor": said["text"], "novaTentativaPedidaPeloDiretor": {"versao": done["id"], "estado": done["state"]}}),
    );
}

// ───────────────────────── Ponto 2 · arquivos gravados, antes da promoção ─────────────────────────

#[test]
fn d04_app_killed_after_candidate_is_written_promotes_nothing_until_the_director_decides() {
    let studio = Studio::new();
    let (project, asset) = studio.example("D04 queda antes da promoção");
    let snap = studio.snap(&project);
    let (base_id, lock) = (head_revision(&snap, &asset), head_lock(&snap, &asset));
    let work = request_scale(&studio, &project);
    let qa = job_of(&studio, &project, &work, "qa_scale");

    // Primeira queda: candidata e vistas gravadas, verificação em andamento.
    let app = AppProcess::start(&studio);
    wait_until("a verificação começar", 300, || job_status(&studio, &qa) == "running");
    let first_pid = app.kill();
    wait_until("o Blender do aplicativo morto encerrar", 20, || blender_children(first_pid).is_empty());
    let snap = studio.snap(&project);
    let written = current_revision(&snap, &work);
    assert_eq!(written["state"], "candidate");
    assert_eq!(written["views"].as_object().unwrap().len(), 4, "as vistas já estavam gravadas: {}", written["views"]);
    assert_files_on_disk(&studio, &project, &written);
    assert_eq!((head_revision(&snap, &asset), head_lock(&snap, &asset)), (base_id.clone(), lock), "nada promovido");
    assert!(snap["qaRuns"].as_array().unwrap().iter().all(|r| r["revisionId"] != written["id"]), "a verificação morta não deixou laudo");

    let studio = studio.restart();
    assert_eq!(job_view(&studio.snap(&project), &qa)["status"], "interrupted");
    assert_eq!(studio.run(), 1, "só a verificação é refeita");
    let snap = studio.snap(&project);
    let reviewed = current_revision(&snap, &work);
    assert_eq!(reviewed["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert_eq!(files_of(&reviewed), files_of(&written), "os arquivos da candidata são os mesmos de antes da queda");
    let runs: Vec<&Value> = snap["qaRuns"].as_array().unwrap().iter().filter(|r| r["revisionId"] == reviewed["id"]).collect();
    assert_eq!(runs.len(), 1, "um laudo, da verificação que terminou");
    assert_eq!(runs[0]["verdict"], "pass");
    assert_eq!((head_revision(&snap, &asset), head_lock(&snap, &asset)), (base_id.clone(), lock));

    // Segunda queda: candidata em revisão, aviso já reconhecido, aplicativo morto antes da decisão.
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": reviewed["id"], "code": "anchor_reference_only"}));
    let app = AppProcess::start(&studio);
    std::thread::sleep(Duration::from_millis(600));
    let second_pid = app.kill();
    let studio = studio.restart();
    assert_eq!(studio.run(), 0, "nada a refazer");
    let snap = studio.snap(&project);
    let waiting = current_revision(&snap, &work);
    assert_eq!(waiting["state"], "in_review");
    assert_eq!(files_of(&waiting), files_of(&written));
    assert_files_on_disk(&studio, &project, &waiting);
    assert_eq!((head_revision(&snap, &asset), head_lock(&snap, &asset)), (base_id.clone(), lock), "a queda não promove a candidata");
    assert_eq!(promotions(&studio, &project), 0);
    assert_eq!(Studio::work(&snap, &work)["state"], "in_review");
    assert!(snap["decisions"].as_array().unwrap().iter().any(|d| d["kind"] == "review_revision" && d["workId"] == work.as_str()), "a decisão continua pendente: {}", snap["decisions"]);
    assert_eq!(waiting["acknowledged"], json!(["anchor_reference_only"]), "o reconhecimento do aviso sobreviveu");
    assert_eq!(waiting["canApprove"], true, "pendências: {}", waiting["blockers"]);
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);

    // Só o diretor promove.
    let approved = studio.ok("approve_revision", json!({"projectId": project, "revisionId": waiting["id"], "expectedRevision": lock}));
    assert_eq!(approved["head"], json!({"activeSheetId": null, "approvedRevisionId": waiting["id"], "versionCounter": Studio::asset(&snap, &asset)["head"]["versionCounter"], "lockVersion": lock + 1}));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(promotions(&studio, &project), 1);
    assert_eq!(Studio::revision(&snap, &base_id)["state"], "approved", "a base continua na biblioteca");
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);
    Studio::evidence_json(
        "d04-promocao",
        "queda-antes-da-promocao.json",
        &json!({"processosMortos": [first_pid, second_pid], "arquivosDaCandidata": files_of(&written), "laudos": runs.len(), "cabecaAntes": {"versao": base_id, "lock": lock}, "cabecaDepoisDaAprovacao": approved["head"]}),
    );
}

// ───────────────────────── ComfyUI controlado ─────────────────────────

const CHECKPOINT: &str = "vultor-teste.safetensors";

#[derive(Clone, Copy, PartialEq, Default)]
enum Post {
    /// Aceita e responde na hora.
    #[default]
    Answer,
    /// Aceita o pedido, mas a resposta não chega ao aplicativo.
    AcceptAndHang,
    /// O pedido se perde: o servidor não o registra e não responde.
    LoseAndHang,
}

struct Prompt {
    id: String,
    number: usize,
    prefix: String,
    width: u32,
    height: u32,
    graph: Value,
}

#[derive(Default)]
struct Remote {
    log: Vec<(String, String)>,
    prompts: Vec<Prompt>,
    posts: usize,
    post: Post,
    /// As imagens ficaram prontas no servidor.
    finished: bool,
    /// Solta as respostas presas.
    released: bool,
}

#[derive(Clone)]
struct FakeComfy {
    base: String,
    inner: Arc<Mutex<Remote>>,
    _server: Arc<Server>,
}

fn object_info() -> Value {
    json!({
        "KSampler": {"input": {"required": {
            "model": ["MODEL"], "seed": ["INT", {"default": 0}], "steps": ["INT", {"default": 20}], "cfg": ["FLOAT", {"default": 8.0}],
            "sampler_name": [["euler", "dpmpp_2m"], {}], "scheduler": [["normal", "karras"], {}],
            "positive": ["CONDITIONING"], "negative": ["CONDITIONING"], "latent_image": ["LATENT"], "denoise": ["FLOAT", {"default": 1.0}]
        }}},
        "CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [[CHECKPOINT], {}]}}},
        "EmptyLatentImage": {"input": {"required": {"width": ["INT", {}], "height": ["INT", {}], "batch_size": ["INT", {}]}}},
        "CLIPTextEncode": {"input": {"required": {"text": ["STRING", {"multiline": true}], "clip": ["CLIP"]}}},
        "VAEDecode": {"input": {"required": {"samples": ["LATENT"], "vae": ["VAE"]}}},
        "SaveImage": {"input": {"required": {"images": ["IMAGE"], "filename_prefix": ["STRING", {"default": "ComfyUI"}]}}}
    })
}

fn queue_item(p: &Prompt) -> Value {
    json!([p.number, p.id, p.graph, {}, ["9"]])
}

fn history_entry(p: &Prompt) -> Value {
    json!({
        "prompt": queue_item(p),
        "outputs": {"9": {"images": [{"filename": format!("{}_00001_.png", p.prefix), "subfolder": "", "type": "output"}]}},
        "status": {"status_str": "success", "completed": true, "messages": []}
    })
}

fn handle(shared: &Mutex<Remote>, request: &Request) -> Reply {
    let route = common::route(&request.path).to_string();
    let mut hang = false;
    let reply = {
        let mut s = shared.lock().unwrap_or_else(|p| p.into_inner());
        s.log.push((request.method.clone(), route.clone()));
        match (request.method.as_str(), route.as_str()) {
            ("GET", "/object_info") => Reply::json(200, object_info()),
            ("GET", "/system_stats") => Reply::json(200, json!({"system": {"comfyui_version": "0.0.0-controlado"}, "devices": []})),
            ("POST", "/prompt") => {
                let body: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
                let graph = body.get("prompt").cloned().unwrap_or(Value::Null);
                let number = s.posts;
                s.posts += 1;
                let id = format!("00000000-0000-4000-8000-{:012}", number + 1);
                if s.post != Post::LoseAndHang {
                    s.prompts.push(Prompt {
                        id: id.clone(),
                        number,
                        prefix: graph.pointer("/9/inputs/filename_prefix").and_then(Value::as_str).unwrap_or("").to_string(),
                        width: graph.pointer("/5/inputs/width").and_then(Value::as_u64).unwrap_or(0) as u32,
                        height: graph.pointer("/5/inputs/height").and_then(Value::as_u64).unwrap_or(0) as u32,
                        graph,
                    });
                }
                if s.post == Post::Answer {
                    Reply::json(200, json!({"prompt_id": id, "number": number, "node_errors": {}}))
                } else {
                    hang = true;
                    Reply::dropped()
                }
            }
            ("GET", "/queue") => {
                let running: Vec<Value> = if s.finished { Vec::new() } else { s.prompts.iter().map(queue_item).collect() };
                Reply::json(200, json!({"queue_running": running, "queue_pending": []}))
            }
            ("GET", "/history") => {
                let map: serde_json::Map<String, Value> = if s.finished { s.prompts.iter().map(|p| (p.id.clone(), history_entry(p))).collect() } else { serde_json::Map::new() };
                Reply::json(200, Value::Object(map))
            }
            ("GET", "/view") => {
                let file = common::query_param(&request.path, "filename").unwrap_or_default();
                match s.prompts.iter().find(|p| !p.prefix.is_empty() && file.starts_with(&p.prefix)) {
                    Some(p) => Reply::bytes("image/png", common::test_png(p.width, p.height, p.number as u64 + 1)),
                    None => Reply::json(404, json!({"error": "arquivo desconhecido"})),
                }
            }
            ("GET", path) if path.starts_with("/history/") => {
                let id = &path["/history/".len()..];
                match s.prompts.iter().find(|p| p.id == id) {
                    Some(p) if s.finished => {
                        let mut map = serde_json::Map::new();
                        map.insert(p.id.clone(), history_entry(p));
                        Reply::json(200, Value::Object(map))
                    }
                    _ => Reply::json(200, json!({})),
                }
            }
            _ => Reply::json(404, json!({"error": "rota fora do contrato do adaptador"})),
        }
    };
    if hang {
        // A resposta fica presa até o teste soltar: do lado do aplicativo, o envio ainda está em curso.
        for _ in 0..1200 {
            if shared.lock().unwrap_or_else(|p| p.into_inner()).released {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    reply
}

impl FakeComfy {
    fn start() -> FakeComfy {
        let inner = Arc::new(Mutex::new(Remote::default()));
        let shared = inner.clone();
        let server = Server::start(move |request| handle(&shared, request));
        FakeComfy { base: server.base.clone(), inner, _server: Arc::new(server) }
    }

    fn with<T>(&self, f: impl FnOnce(&mut Remote) -> T) -> T {
        f(&mut self.inner.lock().unwrap_or_else(|p| p.into_inner()))
    }

    fn count(&self, method: &str, route: &str) -> usize {
        self.with(|s| s.log.iter().filter(|(m, r)| m == method && r == route).count())
    }

    fn posts(&self) -> usize {
        self.count("POST", "/prompt")
    }

    fn views(&self) -> usize {
        self.count("GET", "/view")
    }

    /// Consultas de estado por pedido: `GET /history/{id}`.
    fn polls(&self) -> usize {
        self.with(|s| s.log.iter().filter(|(m, r)| m == "GET" && r.starts_with("/history/")).count())
    }

    /// Pedidos que o servidor tem registrados: `(id, prefixo do SaveImage)`.
    fn accepted(&self) -> Vec<(String, String)> {
        self.with(|s| s.prompts.iter().map(|p| (p.id.clone(), p.prefix.clone())).collect())
    }

    /// Pedidos ainda na fila do servidor.
    fn in_queue(&self) -> usize {
        self.with(|s| if s.finished { 0 } else { s.prompts.len() })
    }

    /// Qualquer coisa fora do que o adaptador pode usar: `POST /interrupt`, `POST /queue`, `POST /free`, `DELETE`…
    fn foreign(&self) -> Vec<(String, String)> {
        self.with(|s| {
            s.log
                .iter()
                .filter(|(m, r)| {
                    let known = match m.as_str() {
                        "GET" => matches!(r.as_str(), "/object_info" | "/system_stats" | "/queue" | "/history" | "/view") || r.starts_with("/history/"),
                        "POST" => r == "/prompt",
                        _ => false,
                    };
                    !known
                })
                .cloned()
                .collect()
        })
    }

    fn set_post(&self, mode: Post) {
        self.with(|s| s.post = mode);
    }

    fn finish(&self) {
        self.with(|s| s.finished = true);
    }

    fn release(&self) {
        self.with(|s| s.released = true);
    }
}

fn connect(studio: &Studio, remote: &FakeComfy) {
    let view = studio.ok("configure_connector", json!({"kind": "comfyui", "selectionToken": null, "baseUrl": remote.base, "model": null}));
    assert_eq!(view["kind"], "comfyui", "conector: {view}");
}

fn new_asset(studio: &Studio, project: &str, name: &str) -> String {
    studio.ok("create_asset", json!({"projectId": project, "name": name, "family": "slingshot"}))["id"].as_str().unwrap().to_string()
}

/// Pede `count` imagens. Devolve os conceitos e os jobs, na ordem.
fn generate(studio: &Studio, project: &str, asset: &str, count: u32) -> (Vec<String>, Vec<String>) {
    let made = studio.ok(
        "generate_concepts",
        json!({"projectId": project, "assetId": asset, "prompt": "estilingue de nogueira com faixa de couro, vista frontal", "negative": "texto", "count": count, "seed": null, "width": 512, "height": 512, "parentConceptId": null}),
    );
    let ids = |key: &str| -> Vec<String> { made[key].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect() };
    (ids("conceptIds"), ids("jobIds"))
}

fn concept(snap: &Value, id: &str) -> Value {
    snap["concepts"].as_array().unwrap().iter().find(|c| c["id"] == id).cloned().expect("conceito no snapshot")
}

fn handle_of(studio: &Studio, job: &str) -> Option<String> {
    studio.query("SELECT external_handle FROM jobs WHERE id = ?1", &[&job])
}

fn image_blobs(studio: &Studio, project: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM blobs WHERE project_id = ?1 AND kind = 'concept_image'", &[&project])
}

// ───────────────────────── Ponto 3 · imagem em fila ─────────────────────────

#[test]
fn d04_app_killed_with_image_in_queue_reattaches_and_never_posts_twice() {
    let remote = FakeComfy::start();
    let studio = Studio::new();
    connect(&studio, &remote);
    let project = studio.project("D04 imagem em fila");
    let asset = new_asset(&studio, &project, "Estilingue em fila");
    let (concepts, jobs) = generate(&studio, &project, &asset, 2);

    // O aplicativo envia o primeiro pedido, fica esperando a imagem e morre com ela na fila do servidor.
    let app = AppProcess::start(&studio);
    wait_until("o primeiro pedido ficar na fila do ComfyUI", 60, || remote.posts() == 1 && remote.polls() >= 3 && handle_of(&studio, &jobs[0]).is_some_and(|h| h.starts_with("prompt:")));
    let pid = app.kill();
    let (remote_id, prefix) = remote.accepted()[0].clone();
    assert_eq!(handle_of(&studio, &jobs[0]), Some(format!("prompt:{remote_id}")));
    assert_eq!((job_status(&studio, &jobs[0]), job_status(&studio, &jobs[1])), ("running".to_string(), "queued".to_string()));
    let snap = studio.snap(&project);
    assert_eq!((concept(&snap, &concepts[0])["state"].as_str(), concept(&snap, &concepts[1])["state"].as_str()), (Some("generating"), Some("queued")));
    assert_eq!(remote.in_queue(), 1, "o pedido continua na fila do servidor");
    std::thread::sleep(Duration::from_millis(300));
    let polls_after_kill = remote.polls();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(remote.polls(), polls_after_kill, "ninguém mais consulta o servidor: o aplicativo morreu");

    // O servidor termina a imagem com o aplicativo fechado.
    remote.finish();
    let studio = studio.restart();
    let (resume, marks): (i64, i64) = (studio.query("SELECT json_extract(input, '$.resume') FROM jobs WHERE id = ?1", &[&jobs[0]]), studio.query("SELECT json_extract(input, '$.recoveries') FROM jobs WHERE id = ?1", &[&jobs[0]]));
    assert_eq!((job_status(&studio, &jobs[0]).as_str(), resume, marks), ("queued", 1, 1), "o mesmo job volta para reanexar");
    assert_eq!(handle_of(&studio, &jobs[0]), Some(format!("prompt:{remote_id}")), "o identificador do pedido remoto foi preservado");
    assert_eq!(recoveries(&studio, &project, "reanexar ao pedido já enviado"), 1);
    assert_eq!((remote.posts(), remote.views()), (1, 0), "reabrir não fala com o servidor");

    // A fila retoma: o primeiro job só consulta e coleta; o segundo, que nunca tinha sido enviado, é enviado uma vez.
    assert_eq!(studio.run(), 2);
    let snap = studio.snap(&project);
    let (first, second) = (concept(&snap, &concepts[0]), concept(&snap, &concepts[1]));
    assert_eq!((first["state"].as_str(), second["state"].as_str()), (Some("ready"), Some("ready")), "conceitos: {first} · {second}");
    assert_eq!(first["provenance"]["promptId"], remote_id.as_str(), "a imagem coletada é a do pedido feito antes da queda");
    assert_ne!(first["digest"], second["digest"]);
    let accepted = remote.accepted();
    assert_eq!(accepted.len(), 2);
    assert_eq!(remote.posts(), 2, "um POST por imagem: o que já tinha sido enviado não foi repetido");
    assert_eq!(accepted.iter().filter(|(_, p)| *p == prefix).count(), 1, "o prefixo do primeiro pedido aparece uma única vez no servidor");
    assert_eq!(remote.views(), 2, "cada imagem foi coletada uma única vez");
    assert_eq!(image_blobs(&studio, &project), 2);
    assert_eq!(remote.foreign(), Vec::<(String, String)>::new());
    for (name, c) in [("primeiro", &first), ("segundo", &second)] {
        let digest = c["digest"].as_str().unwrap();
        assert_eq!(sha(&studio.blob_path(&project, digest)), digest, "{name} conceito guardado íntegro");
    }
    Studio::evidence_json(
        "d04-imagem",
        "queda-com-imagem-em-fila.json",
        &json!({
            "aviso": "ComfyUI controlado pelo teste. As imagens são bytes de teste, não arte.",
            "processoMorto": pid, "pedidoRemoto": remote_id,
            "pedidosAoServidor": {"POST /prompt": remote.posts(), "GET /view": remote.views(), "GET /history/{id}": remote.polls(), "foraDoContrato": remote.foreign().len()},
            "conceitos": [first, second],
        }),
    );
}

#[test]
fn d04_app_killed_during_submit_reconciles_by_prefix_or_stops_without_resending() {
    let remote = FakeComfy::start();
    let studio = Studio::new();
    connect(&studio, &remote);
    let project = studio.project("D04 envio incerto");
    let asset = new_asset(&studio, &project, "Estilingue incerto");

    // Caso A: o servidor recebeu o pedido, mas o aplicativo morre antes de ler a resposta.
    remote.set_post(Post::AcceptAndHang);
    let (concepts, jobs) = generate(&studio, &project, &asset, 1);
    let app = AppProcess::start(&studio);
    wait_until("o envio chegar ao servidor", 60, || remote.posts() == 1 && handle_of(&studio, &jobs[0]).is_some_and(|h| h.starts_with("pending:")));
    let first_pid = app.kill();
    remote.release();
    assert_eq!(job_status(&studio, &jobs[0]), "running");
    let (remote_id, _) = remote.accepted()[0].clone();
    remote.set_post(Post::Answer);
    let studio = studio.restart();
    assert_eq!(job_status(&studio, &jobs[0]), "queued");
    assert!(handle_of(&studio, &jobs[0]).is_some_and(|h| h.starts_with("pending:")), "o envio continua marcado como incerto");
    // O pedido ainda está na fila do servidor quando o aplicativo volta; a imagem fica pronta pouco depois.
    let finisher = {
        let remote = remote.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(20);
            while remote.polls() < 2 && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(20));
            }
            remote.finish();
        })
    };
    assert_eq!(studio.run(), 1);
    finisher.join().expect("thread do servidor");
    let snap = studio.snap(&project);
    let found = concept(&snap, &concepts[0]);
    assert_eq!(found["state"], "ready", "conceito: {found}");
    assert_eq!(found["provenance"]["promptId"], remote_id.as_str());
    assert_eq!(handle_of(&studio, &jobs[0]), Some(format!("prompt:{remote_id}")));
    assert_eq!(remote.posts(), 1, "o pedido foi achado pelo prefixo, não reenviado");
    assert!(remote.count("GET", "/queue") >= 1, "a reconciliação consultou a fila do servidor");
    assert!(remote.polls() >= 2, "o pedido estava na fila e foi acompanhado até terminar");
    assert_eq!(remote.views(), 1);

    // Caso B: o pedido se perde. O aplicativo morre sem saber, e o servidor não tem registro dele.
    remote.set_post(Post::LoseAndHang);
    remote.with(|s| s.released = false);
    let (lost_concepts, lost_jobs) = generate(&studio, &project, &asset, 1);
    let app = AppProcess::start(&studio);
    wait_until("o envio sair do aplicativo", 60, || remote.posts() == 2 && handle_of(&studio, &lost_jobs[0]).is_some_and(|h| h.starts_with("pending:")));
    let second_pid = app.kill();
    remote.release();
    remote.set_post(Post::Answer);
    let studio = studio.restart();
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    let lost = concept(&snap, &lost_concepts[0]);
    assert_eq!((lost["state"].as_str(), lost["error"]["code"].as_str()), (Some("interrupted"), Some("submit_uncertain")), "conceito: {lost}");
    assert!(lost["error"]["message"].as_str().unwrap().contains("Nada foi reenviado"));
    let stopped = job_view(&snap, &lost_jobs[0]);
    assert_eq!((stopped["status"].as_str(), stopped["retryable"].as_bool()), (Some("interrupted"), Some(true)), "job: {stopped}");
    assert_eq!(remote.posts(), 2, "sem confirmação do servidor, o aplicativo não reenvia por conta própria");
    assert_eq!((remote.views(), image_blobs(&studio, &project)), (1, 1));
    assert_eq!(concept(&snap, &concepts[0])["state"], "ready", "a imagem que já existia foi preservada");

    // Repetir é uma decisão do diretor: só então sai um novo pedido, uma vez.
    let retried = studio.ok("retry_job", json!({"projectId": project, "jobId": lost_jobs[0]}));
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    let redone = concept(&snap, &lost_concepts[0]);
    assert_eq!(redone["state"], "ready", "conceito: {redone}");
    assert_ne!(retried["jobId"], lost_jobs[0].as_str());
    assert_eq!((remote.posts(), remote.views(), image_blobs(&studio, &project)), (3, 2, 2));

    // Caso C: o aplicativo morre depois de reservar o job e antes de enviar qualquer coisa. Essa janela não dá
    // para acertar matando um processo, então é o único ponto deste arquivo montado direto no banco: job em
    // execução, reservado por um aplicativo que não existe mais, sem identificador remoto.
    let (fresh_concepts, fresh_jobs) = generate(&studio, &project, &asset, 1);
    assert_eq!(studio.exec("UPDATE jobs SET status = 'running', lease_owner = 'aplicativo-morto' WHERE id = ?1 AND status = 'queued'", &[&fresh_jobs[0]]), 1);
    let studio = studio.restart();
    assert_eq!((job_status(&studio, &fresh_jobs[0]), handle_of(&studio, &fresh_jobs[0])), ("queued".to_string(), None));
    assert_eq!(remote.posts(), 3, "reabrir não envia nada");
    assert_eq!(studio.run(), 1);
    assert_eq!(concept(&studio.snap(&project), &fresh_concepts[0])["state"], "ready");
    assert_eq!((remote.posts(), remote.views(), image_blobs(&studio, &project)), (4, 3, 3), "nada tinha saído: o pedido é enviado agora, uma única vez");
    assert_eq!(remote.foreign(), Vec::<(String, String)>::new());
    Studio::evidence_json(
        "d04-imagem",
        "queda-durante-o-envio.json",
        &json!({
            "aviso": "ComfyUI controlado pelo teste. As imagens são bytes de teste, não arte.",
            "processosMortos": [first_pid, second_pid],
            "servidorRecebeu": {"conceito": found["state"], "pedidoRemoto": remote_id, "achadoPor": "prefixo na fila do servidor"},
            "pedidoPerdido": {"conceitoDepoisDeReabrir": lost["state"], "erro": lost["error"], "depoisDeRepetir": redone["state"]},
            "pedidosAoServidor": {"POST /prompt": remote.posts(), "GET /view": remote.views(), "GET /queue": remote.count("GET", "/queue"), "foraDoContrato": remote.foreign().len()},
        }),
    );
}

// ───────────────────────── Cancelar ─────────────────────────

/// Um Blender que não é do estúdio, como o que o usuário deixa aberto. Encerrado ao fim do teste.
struct Bystander(Child);

impl Drop for Bystander {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn idle_blender(dir: &Path, seconds: u32) -> Bystander {
    let manifest = dir.join("manifest.json");
    std::fs::write(&manifest, json!({"schemaVersion": 1, "op": "idle_session", "outDir": dir.to_string_lossy(), "seconds": seconds}).to_string()).expect("manifesto");
    let child = Command::new(common::blender_exe())
        .args(["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "41", "--python"])
        .arg(common::test_scripts().join("idle_session.py"))
        .arg("--")
        .arg(&manifest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("iniciar o Blender de fora");
    Bystander(child)
}

#[test]
fn d04_cancel_stops_only_what_the_studio_started() {
    // ComfyUI: cancelar um job que espera uma imagem é local. O pedido continua na fila do servidor.
    let remote = FakeComfy::start();
    let studio = Studio::new();
    connect(&studio, &remote);
    let art = studio.project("D04 cancelar imagem");
    let asset = new_asset(&studio, &art, "Estilingue cancelado");
    let (concepts, jobs) = generate(&studio, &art, &asset, 1);
    let queue = {
        let core = studio.core.clone();
        std::thread::spawn(move || core.run_until_idle())
    };
    wait_until("o pedido ficar na fila do ComfyUI", 60, || remote.polls() >= 2);
    let answer = studio.ok("cancel_job", json!({"projectId": art, "jobId": jobs[0]}));
    assert_eq!(answer, json!({"status": "running", "remoteMayFinish": true}), "o aviso de que o servidor pode terminar sozinho");
    assert_eq!(queue.join().expect("fila"), 1);
    let snap = studio.snap(&art);
    assert_eq!(job_view(&snap, &jobs[0])["status"], "cancelled");
    assert_eq!(concept(&snap, &concepts[0])["state"], "cancelled");
    assert_eq!(remote.foreign(), Vec::<(String, String)>::new(), "nenhum /interrupt, nenhuma mudança na fila do servidor");
    assert_eq!((remote.posts(), remote.in_queue()), (1, 1), "o pedido continua na fila do servidor, sem reenvio");
    // O servidor termina depois: o resultado tardio não é coletado.
    remote.finish();
    assert_eq!(studio.run(), 0);
    assert_eq!((remote.views(), image_blobs(&studio, &art)), (0, 0));
    assert_eq!(concept(&studio.snap(&art), &concepts[0])["state"], "cancelled");
    assert_eq!(remote.foreign(), Vec::<(String, String)>::new());

    // Blender: cancelar um render encerra o worker do estúdio e mais nenhum processo.
    let outside = tempfile::tempdir().unwrap();
    let mut bystander = idle_blender(outside.path(), 600);
    wait_until("o Blender de fora iniciar", 120, || outside.path().join("started.json").exists());
    let started: Value = serde_json::from_slice(&std::fs::read(outside.path().join("started.json")).unwrap()).unwrap();
    assert!(blender_children(std::process::id()).contains(&bystander.0.id()), "a consulta de processos enxerga o Blender de fora ({})", started["pid"]);

    let (project, asset) = studio.example("D04 cancelar render");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let work = request_scale(&studio, &project);
    let render = job_of(&studio, &project, &work, "render");
    let render_dir = studio.core.paths.job_dir(&project, &render, 1);
    let queue = {
        let core = studio.core.clone();
        std::thread::spawn(move || core.run_until_idle())
    };
    wait_until("o Blender gravar a primeira vista", 300, || job_status(&studio, &render) == "running" && has_png(&render_dir.join("base")));
    let answer = studio.ok("cancel_job", json!({"projectId": project, "jobId": render}));
    assert_eq!(answer, json!({"status": "running", "remoteMayFinish": false}));
    queue.join().expect("fila");
    let snap = studio.snap(&project);
    let statuses: Vec<(String, String)> = snap["jobs"].as_array().unwrap().iter().filter(|j| j["workId"] == work.as_str()).map(|j| (j["kind"].as_str().unwrap().to_string(), j["status"].as_str().unwrap().to_string())).collect();
    assert_eq!(statuses, vec![("scale".into(), "succeeded".into()), ("render".into(), "cancelled".into()), ("qa_scale".into(), "cancelled".into())]);
    assert_eq!(current_revision(&snap, &work)["state"], "cancelled");
    assert_eq!(Studio::work(&snap, &work)["state"], "cancelled");
    assert!(!render_dir.join("candidate").join("report.json").exists(), "o render cancelado não terminou");
    assert_eq!(head_revision(&snap, &asset), base_id);
    assert_base_intact(&studio, &project, &snap, &asset, &base_id);
    assert!(matches!(bystander.0.try_wait(), Ok(None)), "o Blender que o estúdio não iniciou continua rodando");
    assert!(!outside.path().join("report.json").exists());
    assert!(blender_children(std::process::id()).contains(&bystander.0.id()));

    // Cancelar não é beco sem saída: nova tentativa a partir da base termina em revisão.
    let retried = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": "Cancelado sem querer"}));
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, retried["revisionId"].as_str().unwrap())["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert!(matches!(bystander.0.try_wait(), Ok(None)), "o Blender de fora atravessou o trabalho inteiro");
    Studio::evidence_json(
        "d04-cancelar",
        "cancelar.json",
        &json!({
            "comfyui": {"aviso": "ComfyUI controlado pelo teste.", "resposta": {"status": "running", "remoteMayFinish": true}, "POST /prompt": remote.posts(), "GET /view": remote.views(), "foraDoContrato": remote.foreign().len()},
            "blender": {"jobsDoTrabalhoCancelado": statuses, "blenderDeForaContinuouVivo": true, "pidDoBlenderDeFora": bystander.0.id()},
        }),
    );
}
