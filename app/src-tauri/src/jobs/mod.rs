//! Fila durável local. Um trabalho pesado por vez (Blender ou imagem), lease persistido,
//! dependências em DAG e recuperação no início do app sem repetir efeito remoto.

pub mod exec;

use crate::blender::{Cancel, WorkerError, new_cancel};
use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::events::ChangeEvent;
use crate::storage::append_event;
use crate::util;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

pub const LEASE_SECS: i64 = 45;
pub const MAX_RECOVERIES: i64 = 3;

#[derive(Debug, Clone)]
pub struct JobRow {
    pub id: String,
    pub project_id: String,
    pub work_id: Option<String>,
    pub asset_id: Option<String>,
    pub kind: String,
    pub attempt: i64,
    pub input: Value,
    pub external_handle: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FailKind {
    /// Falha técnica: pode repetir com a mesma intenção.
    Technical,
    /// Recusa de domínio: o pedido está fora do escopo.
    Refused,
    Cancelled,
    /// O resultado remoto é incerto: só retoma com ação explícita.
    Interrupted,
}

#[derive(Debug, Clone)]
pub struct JobFail {
    pub kind: FailKind,
    pub error: AppError,
}

impl JobFail {
    pub fn technical(error: AppError) -> Self {
        Self { kind: FailKind::Technical, error }
    }
    pub fn refused(error: AppError) -> Self {
        Self { kind: FailKind::Refused, error }
    }
    pub fn cancelled() -> Self {
        Self { kind: FailKind::Cancelled, error: AppError::new("job_cancelled", "A tarefa foi cancelada.") }
    }
    pub fn worker(error: &WorkerError, what: &str) -> Self {
        let kind = match error {
            WorkerError::Refused { .. } => FailKind::Refused,
            WorkerError::Cancelled => FailKind::Cancelled,
            _ => FailKind::Technical,
        };
        Self { kind, error: error.to_app(what) }
    }
}

impl From<AppError> for JobFail {
    fn from(error: AppError) -> Self {
        JobFail::technical(error)
    }
}

/// Estímulos de teste. Só existem em testes e na build com `fault-injection`; nunca na build de uso.
#[cfg(any(test, feature = "fault-injection"))]
#[derive(Debug, Clone, PartialEq)]
pub enum Fault {
    /// Depois do worker de escala, aplica uma mutação de `tests/blender/mutate.py` na candidata.
    MutateCandidate { script: std::path::PathBuf, mutation: String, args: Value },
    /// Trunca o GLB antes de guardar.
    CorruptGlb,
    /// Remove o laudo depois que o worker do tipo indicado termina.
    DropReport { kind: String },
    /// Substitui o laudo do worker do tipo indicado por este conteúdo.
    ReplaceReport { kind: String, report: Value },
    /// Altera o laudo do QA: `duplicate_rule`, `omit_rule`.
    TamperChecks { kind: String, how: String },
    /// Encerra o worker do tipo indicado no meio da execução.
    KillWorker { kind: String },
    /// Faz o executor do tipo indicado entrar em pânico antes de chamar o Blender.
    Panic { kind: String },
}

/// Marca procurada pela auditoria do pacote (`scripts/audit-bundle.mjs`): só existe em binário com estímulos de teste.
#[cfg(any(test, feature = "fault-injection"))]
pub const FAULT_SENTINEL: &str = "VULTOR_FAULT_INJECTION_BUILD";

#[cfg(any(test, feature = "fault-injection"))]
impl Core {
    pub fn inject(&self, fault: Fault) {
        if let Ok(mut guard) = self.faults.lock() {
            guard.push(fault);
        }
    }

    /// Retira o primeiro estímulo que casa. Cada estímulo vale uma vez.
    pub(crate) fn take_fault(&self, pick: impl Fn(&Fault) -> bool) -> Option<Fault> {
        let mut guard = self.faults.lock().ok()?;
        let index = guard.iter().position(pick)?;
        // A marca fica em código alcançado pelos executores: qualquer binário com estímulos a carrega.
        tracing::warn!(marker = FAULT_SENTINEL, "estímulo de teste aplicado");
        Some(guard.remove(index))
    }
}

fn read_job(row: &rusqlite::Row<'_>) -> rusqlite::Result<JobRow> {
    let input: String = row.get(6)?;
    Ok(JobRow { id: row.get(0)?, project_id: row.get(1)?, work_id: row.get(2)?, asset_id: row.get(3)?, kind: row.get(4)?, attempt: row.get(5)?, input: serde_json::from_str(&input).unwrap_or(Value::Null), external_handle: row.get(7)? })
}

const JOB_COLS: &str = "id, project_id, work_id, asset_id, kind, attempt, input, external_handle";

impl Core {
    /// Insere um job na fila, na transação corrente. `deps` precisam terminar com sucesso antes.
    #[allow(clippy::too_many_arguments)]
    pub fn enqueue_job(c: &Connection, project_id: &str, work_id: Option<&str>, asset_id: Option<&str>, kind: &str, attempt: i64, input: &Value, deps: &[String]) -> AppResult<String> {
        let id = util::new_id();
        let ord: i64 = c.query_row("SELECT COALESCE(MAX(ord), 0) + 1 FROM jobs", [], |r| r.get(0))?;
        c.execute(
            "INSERT INTO jobs (id, project_id, work_id, asset_id, kind, attempt, status, input, ord, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'queued', ?7, ?8, ?9)",
            rusqlite::params![id, project_id, work_id, asset_id, kind, attempt, input.to_string(), ord, util::now()],
        )?;
        for dep in deps {
            c.execute("INSERT INTO job_edges (project_id, from_job, to_job) VALUES (?1, ?2, ?3)", rusqlite::params![project_id, dep, id])?;
        }
        Ok(id)
    }

    pub fn load_job(c: &Connection, job_id: &str) -> AppResult<Option<JobRow>> {
        Ok(c.query_row(&format!("SELECT {JOB_COLS} FROM jobs WHERE id = ?1"), [job_id], read_job).optional()?)
    }

    fn claim_next(&self) -> AppResult<Option<JobRow>> {
        let (job, events) = self.db.tx(|tx| {
            let job = tx
                .query_row(
                    &format!(
                        "SELECT {JOB_COLS} FROM jobs j WHERE status = 'queued' AND NOT EXISTS (
                            SELECT 1 FROM job_edges e JOIN jobs d ON d.id = e.from_job WHERE e.to_job = j.id AND d.status <> 'succeeded')
                         ORDER BY ord LIMIT 1"
                    ),
                    [],
                    read_job,
                )
                .optional()?;
            let Some(job) = job else { return Ok((None, Vec::new())) };
            let now = util::now();
            tx.execute(
                "UPDATE jobs SET status = 'running', lease_owner = ?1, lease_until = ?2, heartbeat_at = ?3, started_at = ?3, progress = 0, cancel_requested = 0 WHERE id = ?4 AND status = 'queued'",
                rusqlite::params![self.instance, util::now_plus_secs(LEASE_SECS), now, job.id],
            )?;
            let mut events = vec![append_event(tx, &job.project_id, "job", &job.id, job.attempt, "running", &job.kind)?];
            if let Some(work_id) = &job.work_id {
                let target = match job.kind.as_str() {
                    "qa_scale" | "qa_create" => Some("validating"),
                    "scale" | "build" | "render" => Some("running"),
                    _ => None,
                };
                if let Some(state) = target {
                    let changed =
                        tx.execute("UPDATE works SET state = ?1, updated_at = ?2 WHERE project_id = ?3 AND id = ?4 AND state IN ('ready', 'running', 'validating') AND state <> ?1", rusqlite::params![state, now, job.project_id, work_id])?;
                    if changed > 0 {
                        events.push(append_event(tx, &job.project_id, "work", work_id, 0, state, "")?);
                    }
                }
            }
            Ok((Some(job), events))
        })?;
        self.emit(events);
        Ok(job)
    }

    /// Renova o lease do job em execução.
    pub fn heartbeat(&self, job_id: &str) {
        let _ = self.db.with(|c| {
            c.execute("UPDATE jobs SET heartbeat_at = ?1, lease_until = ?2 WHERE id = ?3 AND status = 'running'", rusqlite::params![util::now(), util::now_plus_secs(LEASE_SECS), job_id])?;
            Ok(())
        });
    }

    pub fn set_progress(&self, job: &JobRow, progress: f64, label: &str) {
        let events = self.db.tx(|tx| {
            tx.execute("UPDATE jobs SET progress = ?1, progress_label = ?2, heartbeat_at = ?3, lease_until = ?4 WHERE id = ?5", rusqlite::params![progress, label, util::now(), util::now_plus_secs(LEASE_SECS), job.id])?;
            let mut event = append_event(tx, &job.project_id, "job", &job.id, job.attempt, "running", label)?;
            event.progress = Some(progress);
            Ok(vec![event])
        });
        if let Ok(events) = events {
            self.emit(events);
        }
    }

    pub fn cancel_flag(&self, job_id: &str) -> Cancel {
        let mut guard = self.cancels.lock().unwrap_or_else(|p| p.into_inner());
        guard.entry(job_id.to_string()).or_insert_with(new_cancel).clone()
    }

    /// Marca o job como concluído, na mesma transação dos efeitos de domínio do executor.
    pub fn succeed_job(c: &Connection, job: &JobRow, output: &Value, started: Instant) -> AppResult<ChangeEvent> {
        let ms = started.elapsed().as_millis() as i64;
        let changed = c.execute(
            "UPDATE jobs SET status = 'succeeded', output = ?1, finished_at = ?2, progress = 1, lease_owner = NULL, lease_until = NULL WHERE id = ?3 AND status = 'running'",
            rusqlite::params![output.to_string(), util::now(), job.id],
        )?;
        if changed == 0 {
            // O job foi encerrado por outro caminho: o erro desfaz a transação com os efeitos deste executor.
            return Err(AppError::new("job_finished", "Esta tarefa já tinha sido encerrada; o resultado não foi usado."));
        }
        Self::journal(c, &job.project_id, job.work_id.as_deref(), Some(&job.id), &job.kind, job.attempt, "sucesso", Some(ms), "", "")?;
        append_event(c, &job.project_id, "job", &job.id, job.attempt, "succeeded", &job.kind)
    }

    /// Cancela, em cascata, os jobs na fila que dependiam de `job_id`.
    fn cancel_dependents(c: &Connection, project_id: &str, job_id: &str, events: &mut Vec<ChangeEvent>) -> AppResult<()> {
        let mut frontier = vec![job_id.to_string()];
        while let Some(current) = frontier.pop() {
            let mut stmt = c.prepare("SELECT j.id, j.attempt FROM job_edges e JOIN jobs j ON j.id = e.to_job WHERE e.from_job = ?1 AND j.status = 'queued'")?;
            let rows: Vec<(String, i64)> = stmt.query_map([&current], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
            for (id, attempt) in rows {
                let error = AppError::new("dependency_failed", "A etapa anterior não foi concluída.");
                c.execute("UPDATE jobs SET status = 'cancelled', error = ?1, finished_at = ?2 WHERE id = ?3", rusqlite::params![serde_json::to_string(&error)?, util::now(), id])?;
                events.push(append_event(c, project_id, "job", &id, attempt, "cancelled", "")?);
                frontier.push(id);
            }
        }
        Ok(())
    }

    /// Registra a falha de um job e aplica os efeitos de domínio correspondentes.
    pub fn fail_job(&self, job: &JobRow, fail: &JobFail, started: Option<Instant>) {
        self.fail_job_from(job, fail, started, "'queued', 'running'");
    }

    /// Como `fail_job`, mas só a partir dos estados dados. Devolve `false` se o job já não estava neles.
    fn fail_job_from(&self, job: &JobRow, fail: &JobFail, started: Option<Instant>, from: &str) -> bool {
        let mut applied = false;
        let result = self.db.tx(|tx| {
            let mut events = Vec::new();
            let status = match fail.kind {
                FailKind::Cancelled => "cancelled",
                FailKind::Interrupted => "interrupted",
                _ => "failed",
            };
            let changed = tx.execute(
                &format!("UPDATE jobs SET status = ?1, error = ?2, finished_at = ?3, lease_owner = NULL, lease_until = NULL WHERE id = ?4 AND status IN ({from})"),
                rusqlite::params![status, serde_json::to_string(&fail.error)?, util::now(), job.id],
            )?;
            if changed == 0 {
                return Ok(events);
            }
            applied = true;
            let ms = started.map(|s| s.elapsed().as_millis() as i64);
            Self::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&job.id), &job.kind, job.attempt, status, ms, &fail.error.code, &fail.error.message)?;
            events.push(append_event(tx, &job.project_id, "job", &job.id, job.attempt, status, &job.kind)?);
            Self::cancel_dependents(tx, &job.project_id, &job.id, &mut events)?;
            exec::failure_effects(tx, job, fail, &mut events)?;
            Ok(events)
        });
        match result {
            Ok(events) => {
                self.emit(events);
                applied
            }
            Err(error) => {
                tracing::error!(job = %job.id, error = %error, "não foi possível registrar a falha do job");
                false
            }
        }
    }

    /// Executa o próximo job disponível. Devolve `false` se a fila estiver vazia.
    pub fn run_next(&self) -> bool {
        let job = match self.claim_next() {
            Ok(Some(job)) => job,
            Ok(None) => return false,
            Err(error) => {
                tracing::error!(error = %error, "falha ao reservar job");
                return false;
            }
        };
        let cancel = self.cancel_flag(&job.id);
        let started = Instant::now();
        tracing::info!(job = %job.id, kind = %job.kind, attempt = job.attempt, "job iniciado");
        // Um pânico num executor não pode encerrar a thread da fila: vira falha técnica deste job.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| exec::execute(self, &job, &cancel, started))).unwrap_or_else(|_| Err(JobFail::technical(AppError::internal("fila", "a etapa parou por um erro interno"))));
        if let Err(fail) = outcome {
            let fail = if cancel.load(Ordering::SeqCst) && fail.kind != FailKind::Interrupted { JobFail::cancelled() } else { fail };
            tracing::warn!(job = %job.id, kind = %job.kind, code = %fail.error.code, "job não concluído");
            self.fail_job(&job, &fail, Some(started));
        } else {
            tracing::info!(job = %job.id, kind = %job.kind, ms = started.elapsed().as_millis() as u64, "job concluído");
            // A pasta de trabalho só serve durante a etapa: o que vale já está guardado por hash.
            let dir = self.paths.job_dir(&job.project_id, &job.id, job.attempt);
            let _ = std::fs::remove_dir_all(&dir);
            if let Some(parent) = dir.parent() {
                let _ = std::fs::remove_dir(parent);
            }
        }
        if let Ok(mut guard) = self.cancels.lock() {
            guard.remove(&job.id);
        }
        true
    }

    /// Roda a fila na thread chamadora até esvaziar. Usado em testes e na recuperação.
    pub fn run_until_idle(&self) -> usize {
        let mut count = 0;
        while self.run_next() {
            count += 1;
        }
        count
    }

    /// Thread única da fila: no máximo um Blender ou uma geração de imagem por vez.
    pub fn spawn_worker(self: &Arc<Self>) -> std::thread::JoinHandle<()> {
        let core = Arc::clone(self);
        std::thread::Builder::new()
            .name("vultor-fila".into())
            .spawn(move || {
                let mut seen = 0u64;
                while !core.stopping.load(Ordering::SeqCst) {
                    if core.run_next() {
                        continue;
                    }
                    let (lock, cv) = &core.wake;
                    let guard = lock.lock().unwrap_or_else(|p| p.into_inner());
                    if *guard == seen {
                        let (guard, _) = cv.wait_timeout(guard, Duration::from_millis(1500)).unwrap_or_else(|p| p.into_inner());
                        seen = *guard;
                    } else {
                        seen = *guard;
                    }
                }
            })
            .expect("thread da fila")
    }

    /// Reconciliação no início do app: leases vencidos, estágio órfão e exportações pela metade.
    pub fn recover(&self) -> AppResult<()> {
        let projects: Vec<String> = self.db.with(|c| {
            let mut stmt = c.prepare("SELECT id FROM projects")?;
            Ok(stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?)
        })?;
        for project in &projects {
            crate::storage::blobs::clear_staging(&self.paths, project);
        }
        let (events, orphans) = self.db.tx(|tx| {
            let mut events = Vec::new();
            let mut stmt = tx.prepare(&format!("SELECT {JOB_COLS} FROM jobs WHERE status = 'running' ORDER BY ord"))?;
            let orphans: Vec<JobRow> = stmt.query_map([], read_job)?.collect::<Result<_, _>>()?;
            drop(stmt);
            for job in &orphans {
                let recoveries = job.input.get("recoveries").and_then(Value::as_i64).unwrap_or(0);
                let cancel_requested: bool = tx.query_row("SELECT cancel_requested FROM jobs WHERE id = ?1", [&job.id], |r| r.get(0))?;
                if cancel_requested {
                    // O diretor já tinha mandado parar esta etapa antes de o aplicativo fechar: ela não volta para a fila.
                    let fail = JobFail::cancelled();
                    tx.execute("UPDATE jobs SET status = 'cancelled', error = ?1, finished_at = ?2, lease_owner = NULL, lease_until = NULL WHERE id = ?3", rusqlite::params![serde_json::to_string(&fail.error)?, util::now(), job.id])?;
                    events.push(append_event(tx, &job.project_id, "job", &job.id, job.attempt, "cancelled", "")?);
                    Self::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&job.id), "recuperação", job.attempt, "cancelamento pedido antes da queda", None, "job_cancelled", "")?;
                    Self::cancel_dependents(tx, &job.project_id, &job.id, &mut events)?;
                    exec::failure_effects(tx, job, &fail, &mut events)?;
                    continue;
                }
                if job.kind == "concept" {
                    // Nunca repetir POST de efeito incerto: o executor reanexa ao pedido já enviado.
                    let mut input = job.input.clone();
                    input["resume"] = json!(true);
                    input["recoveries"] = json!(recoveries + 1);
                    tx.execute("UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_until = NULL, input = ?1 WHERE id = ?2", rusqlite::params![input.to_string(), job.id])?;
                    Self::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&job.id), "recuperação", job.attempt, "reanexar ao pedido já enviado", None, "", "")?;
                    events.push(append_event(tx, &job.project_id, "job", &job.id, job.attempt, "queued", "recuperado")?);
                    continue;
                }
                let giving_up = recoveries + 1 >= MAX_RECOVERIES;
                // O aviso só promete nova tentativa quando ela é criada logo abaixo.
                let error = if giving_up {
                    AppError::new("job_interrupted", format!("O aplicativo fechou durante esta etapa {MAX_RECOVERIES} vezes seguidas."))
                        .with_action("A recuperação automática parou aqui. Peça uma nova tentativa quando quiser: a base continua intacta.")
                        .retry()
                } else {
                    AppError::new("job_interrupted", "O aplicativo fechou durante esta etapa.").with_action("Uma nova tentativa foi criada a partir da base intacta.").retry()
                };
                tx.execute("UPDATE jobs SET status = 'interrupted', error = ?1, finished_at = ?2, lease_owner = NULL, lease_until = NULL WHERE id = ?3", rusqlite::params![serde_json::to_string(&error)?, util::now(), job.id])?;
                events.push(append_event(tx, &job.project_id, "job", &job.id, job.attempt, "interrupted", "")?);
                if giving_up {
                    Self::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&job.id), "recuperação", job.attempt, "desistiu após interrupções repetidas", None, "job_interrupted", "")?;
                    Self::cancel_dependents(tx, &job.project_id, &job.id, &mut events)?;
                    exec::failure_effects(tx, job, &JobFail::technical(error), &mut events)?;
                    continue;
                }
                let mut input = job.input.clone();
                input["recoveries"] = json!(recoveries + 1);
                let new_id = Self::enqueue_job(tx, &job.project_id, job.work_id.as_deref(), job.asset_id.as_deref(), &job.kind, job.attempt + 1, &input, &[])?;
                tx.execute("UPDATE job_edges SET from_job = ?1 WHERE from_job = ?2", rusqlite::params![new_id, job.id])?;
                // O job novo herda a posição do antigo na fila, à frente dos dependentes.
                let ord: i64 = tx.query_row("SELECT ord FROM jobs WHERE id = ?1", [&job.id], |r| r.get(0))?;
                tx.execute("UPDATE jobs SET ord = ?1 WHERE id = ?2", rusqlite::params![ord, new_id])?;
                Self::journal(tx, &job.project_id, job.work_id.as_deref(), Some(&new_id), "recuperação", job.attempt + 1, "nova tentativa após queda", None, "", "")?;
                events.push(append_event(tx, &job.project_id, "job", &new_id, job.attempt + 1, "queued", "recuperado")?);
            }
            let interrupted = AppError::new("export_interrupted", "A cópia foi interrompida antes de terminar.").with_action("Use “Repetir cópia”. A versão aprovada continua na biblioteca.").retry();
            tx.execute("UPDATE exports SET state = 'failed', error = ?1, finished_at = ?2 WHERE state = 'pending'", rusqlite::params![serde_json::to_string(&interrupted)?, util::now()])?;
            Ok((events, orphans.len()))
        })?;
        if orphans > 0 {
            tracing::warn!(orphans, "jobs interrompidos reconciliados no início");
        }
        self.emit(events);
        Ok(())
    }

    /// Cancela um job. Na fila, sai na hora; em execução, o executor para na próxima checagem.
    pub fn cancel_job(&self, project_id: &str, job_id: &str) -> AppResult<(String, bool)> {
        let (job, status) = self.db.with(|c| {
            let job = Self::load_job(c, job_id)?.filter(|j| j.project_id == project_id).ok_or_else(|| AppError::not_found("Tarefa"))?;
            let status: String = c.query_row("SELECT status FROM jobs WHERE id = ?1", [job_id], |r| r.get(0))?;
            Ok((job, status))
        })?;
        let remote = job.kind == "concept" && job.external_handle.is_some();
        // Só cancela na hora o job que ainda está na fila neste instante. Se a fila o reservou entre a
        // leitura e a gravação, ele já tem executor: segue pelo caminho do job em execução.
        if status == "queued" && self.fail_job_from(&job, &JobFail::cancelled(), None, "'queued'") {
            return Ok(("cancelled".into(), false));
        }
        let status: String = self.db.with(|c| Ok(c.query_row("SELECT status FROM jobs WHERE id = ?1", [job_id], |r| r.get(0))?))?;
        match status.as_str() {
            "running" => {
                self.db.with(|c| {
                    c.execute("UPDATE jobs SET cancel_requested = 1 WHERE id = ?1", [job_id])?;
                    Ok(())
                })?;
                self.cancel_flag(job_id).store(true, Ordering::SeqCst);
                Ok(("running".into(), remote))
            }
            "queued" => Err(AppError::internal("fila", "não foi possível cancelar a tarefa agora")),
            _ => Err(AppError::new("job_finished", "Esta tarefa já terminou.")),
        }
    }
}
