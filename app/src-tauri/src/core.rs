//! Núcleo do aplicativo: dono do banco, das pastas, da fila e dos eventos. Não depende do Tauri.

use crate::blender::{Cancel, WorkerError};
use crate::error::{AppError, AppResult};
use crate::events::{ChangeEvent, EventSink};
use crate::storage::{DataPaths, Db};
use crate::util;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};

/// Configuração vinda do processo. Nada aqui é escolhido pelo JS.
#[derive(Debug, Clone)]
pub struct Env {
    pub blender_bin: Option<PathBuf>,
    pub checkpoint: Option<String>,
    /// Raiz padrão de exportações quando o projeto não tem pasta escolhida.
    pub export_root: PathBuf,
    pub comfy_poll_ms: u64,
    pub comfy_timeout_s: u64,
    pub ollama_timeout_s: u64,
    /// Quanto o Gestor espera pela inspeção de uma cena antes de pedir para repetir o pedido.
    pub inspect_wait_s: u64,
}

impl Env {
    pub fn from_process(default_export_root: PathBuf) -> Self {
        let non_empty = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
        Self {
            blender_bin: non_empty("BLENDER_BIN").map(PathBuf::from),
            checkpoint: non_empty("VULTOR_CHECKPOINT").and_then(|v| v.into_string().ok()),
            export_root: non_empty("VULTOR_EXPORT_DIR").map(PathBuf::from).unwrap_or(default_export_root),
            comfy_poll_ms: 1500,
            comfy_timeout_s: 600,
            ollama_timeout_s: 90,
            inspect_wait_s: 45,
        }
    }
}

pub struct Core {
    pub paths: DataPaths,
    pub db: Db,
    pub env: Env,
    /// Identidade desta execução do app, dona dos leases da fila.
    pub instance: String,
    sink: RwLock<Arc<dyn EventSink>>,
    pub(crate) wake: (Mutex<u64>, Condvar),
    pub(crate) cancels: Mutex<HashMap<String, Cancel>>,
    inflight: (Mutex<HashSet<String>>, Condvar),
    pub(crate) stopping: AtomicBool,
    #[cfg(any(test, feature = "fault-injection"))]
    pub faults: Mutex<Vec<crate::jobs::Fault>>,
}

impl Core {
    pub fn open(paths: DataPaths, env: Env, sink: Arc<dyn EventSink>) -> AppResult<Arc<Core>> {
        std::fs::create_dir_all(&paths.root)?;
        let db = Db::open(&paths.db_file())?;
        let core = Arc::new(Core {
            paths,
            db,
            env,
            instance: util::new_id(),
            sink: RwLock::new(sink),
            wake: (Mutex::new(0), Condvar::new()),
            cancels: Mutex::new(HashMap::new()),
            inflight: (Mutex::new(HashSet::new()), Condvar::new()),
            stopping: AtomicBool::new(false),
            #[cfg(any(test, feature = "fault-injection"))]
            faults: Mutex::new(Vec::new()),
        });
        core.db.with(|c| {
            for kind in ["blender", "comfyui", "ollama"] {
                c.execute("INSERT OR IGNORE INTO connectors (kind, config, updated_at) VALUES (?1, '{}', ?2)", rusqlite::params![kind, util::now()])?;
            }
            c.execute("DELETE FROM selections", [])?;
            Ok(())
        })?;
        core.recover()?;
        Ok(core)
    }

    pub fn set_sink(&self, sink: Arc<dyn EventSink>) {
        if let Ok(mut guard) = self.sink.write() {
            *guard = sink;
        }
    }

    pub fn emit(&self, events: Vec<ChangeEvent>) {
        if events.is_empty() {
            return;
        }
        if let Ok(sink) = self.sink.read() {
            for event in &events {
                sink.emit(event);
            }
        }
    }

    pub fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        self.wake_queue();
    }

    pub fn wake_queue(&self) {
        if let Ok(mut guard) = self.wake.0.lock() {
            *guard += 1;
        }
        self.wake.1.notify_all();
    }

    // ───────────── Idempotência de comandos ─────────────

    /// Executa `f` uma única vez por `requestId`. Repetir com o mesmo payload devolve o resultado
    /// gravado; reusar o ID com payload diferente é conflito.
    pub fn once(&self, request_id: &str, project_id: Option<&str>, command: &str, input_hash: &str, f: impl FnOnce() -> AppResult<Value>) -> AppResult<Value> {
        if request_id.len() < 8 || request_id.len() > 64 || !request_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(AppError::invalid("requestId inválido."));
        }
        {
            let (lock, cv) = &self.inflight;
            let mut guard = lock.lock().unwrap_or_else(|p| p.into_inner());
            while guard.contains(request_id) {
                guard = cv.wait(guard).unwrap_or_else(|p| p.into_inner());
            }
            guard.insert(request_id.to_string());
        }
        // Libera o identificador mesmo se `f` entrar em pânico: sem isto, repetir o pedido esperaria para sempre.
        struct Release<'a>(&'a (Mutex<HashSet<String>>, Condvar), &'a str);
        impl Drop for Release<'_> {
            fn drop(&mut self) {
                self.0.0.lock().unwrap_or_else(|p| p.into_inner()).remove(self.1);
                self.0.1.notify_all();
            }
        }
        let _release = Release(&self.inflight, request_id);
        (|| {
            let stored: Option<(String, String, String)> =
                self.db.with(|c| Ok(c.query_row("SELECT command, input_hash, result FROM requests WHERE request_id = ?1", [request_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?))?;
            if let Some((stored_command, stored_hash, stored_result)) = stored {
                if stored_command != command || stored_hash != input_hash {
                    return Err(AppError::new("request_conflict", "Este identificador de pedido já foi usado com outro conteúdo.").with_action("Recarregue o estado e repita a ação."));
                }
                return Ok(serde_json::from_str(&stored_result)?);
            }
            let out = f()?;
            self.db.with(|c| {
                c.execute(
                    "INSERT INTO requests (request_id, project_id, command, input_hash, result, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![request_id, project_id, command, input_hash, out.to_string(), util::now()],
                )?;
                Ok(())
            })?;
            Ok(out)
        })()
    }

    // ───────────── Seleções da caixa nativa ─────────────

    /// Registra um caminho escolhido pelo usuário na caixa nativa e devolve um token opaco de uso único.
    pub fn register_selection(&self, purpose: &str, path: &Path) -> AppResult<crate::commands::dto::Selection> {
        let checked = util::check_local_path(path)?;
        let bytes = std::fs::metadata(&checked).ok().filter(|m| m.is_file()).map(|m| m.len());
        let token = util::new_id();
        self.db.with(|c| {
            c.execute("INSERT INTO selections (token, purpose, path, created_at) VALUES (?1, ?2, ?3, ?4)", rusqlite::params![token, purpose, checked.to_string_lossy(), util::now()])?;
            Ok(())
        })?;
        Ok(crate::commands::dto::Selection { token, label: checked.to_string_lossy().to_string(), bytes })
    }

    /// Consome um token. Token desconhecido, de outro propósito ou vencido é recusado.
    pub fn take_selection(&self, token: &str, purpose: &str) -> AppResult<PathBuf> {
        let refuse = || AppError::new("selection_invalid", "A seleção de arquivo expirou ou não é válida.").with_action("Escolha de novo pela caixa de seleção.");
        // Lê e apaga na mesma transação: dois comandos com o mesmo token não recebem os dois o caminho.
        let row: Option<(String, String, String)> = self.db.tx(|tx| {
            let row = tx.query_row("SELECT purpose, path, created_at FROM selections WHERE token = ?1", [token], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
            tx.execute("DELETE FROM selections WHERE token = ?1", [token])?;
            Ok(row)
        })?;
        let (stored_purpose, path, created_at) = row.ok_or_else(refuse)?;
        let fresh = chrono::DateTime::parse_from_rfc3339(&created_at).map(|t| chrono::Utc::now().signed_duration_since(t).num_minutes() < 30).unwrap_or(false);
        if stored_purpose != purpose || !fresh {
            return Err(refuse());
        }
        util::check_local_path(Path::new(&path))
    }

    // ───────────── Configuração ─────────────

    pub fn connector_config(&self, kind: &str) -> AppResult<Value> {
        self.db.with(|c| {
            let text: Option<String> = c.query_row("SELECT config FROM connectors WHERE kind = ?1", [kind], |r| r.get(0)).optional()?;
            Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({})))
        })
    }

    pub fn comfy_base(&self) -> AppResult<String> {
        let config = self.connector_config("comfyui")?;
        Ok(config.get("baseUrl").and_then(Value::as_str).unwrap_or(crate::providers::COMFY_DEFAULT).to_string())
    }

    pub fn ollama_base(&self) -> AppResult<String> {
        let config = self.connector_config("ollama")?;
        Ok(config.get("baseUrl").and_then(Value::as_str).unwrap_or(crate::providers::OLLAMA_DEFAULT).to_string())
    }

    /// Executável do Blender: configurado, depois `BLENDER_BIN`, depois PATH e instalações usuais.
    pub fn blender_exe(&self) -> Result<PathBuf, WorkerError> {
        let config = self.connector_config("blender").unwrap_or_else(|_| json!({}));
        let configured = config.get("path").and_then(Value::as_str).map(PathBuf::from);
        crate::blender::candidates(configured.as_deref(), self.env.blender_bin.as_deref()).into_iter().next().ok_or(WorkerError::Missing)
    }

    pub fn threads(&self) -> u32 {
        let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(4);
        (cores / 2).clamp(2, 8)
    }

    // ───────────── Auxiliares de banco ─────────────

    pub fn require_project(c: &Connection, project_id: &str) -> AppResult<()> {
        let found: Option<i64> = c.query_row("SELECT 1 FROM projects WHERE id = ?1", [project_id], |r| r.get(0)).optional()?;
        found.map(|_| ()).ok_or_else(|| AppError::not_found("Projeto"))
    }

    pub fn project_settings(c: &Connection, project_id: &str) -> AppResult<Value> {
        let text: Option<String> = c.query_row("SELECT settings FROM projects WHERE id = ?1", [project_id], |r| r.get(0)).optional()?;
        let text = text.ok_or_else(|| AppError::not_found("Projeto"))?;
        Ok(serde_json::from_str(&text).unwrap_or_else(|_| json!({})))
    }

    pub fn thread_id(c: &Connection, project_id: &str) -> AppResult<String> {
        let id: Option<String> = c.query_row("SELECT id FROM threads WHERE project_id = ?1 ORDER BY created_at LIMIT 1", [project_id], |r| r.get(0)).optional()?;
        id.ok_or_else(|| AppError::not_found("Projeto"))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn journal(c: &Connection, project_id: &str, work_id: Option<&str>, job_id: Option<&str>, step: &str, attempt: i64, outcome: &str, duration_ms: Option<i64>, error_code: &str, detail: &str) -> AppResult<()> {
        let detail: String = detail.chars().take(300).collect();
        c.execute(
            "INSERT INTO journal (project_id, work_id, job_id, step, attempt, outcome, duration_ms, error_code, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![project_id, work_id, job_id, step, attempt, outcome, duration_ms, error_code, detail, util::now()],
        )?;
        Ok(())
    }

    /// Mensagem do Gestor na conversa do projeto. Devolve o ID.
    #[allow(clippy::too_many_arguments)]
    pub fn manager_say(c: &Connection, project_id: &str, kind: &str, text: &str, payload: &Value, work_id: Option<&str>, asset_id: Option<&str>) -> AppResult<String> {
        let thread = Self::thread_id(c, project_id)?;
        let id = util::new_id();
        c.execute(
            "INSERT INTO messages (project_id, id, thread_id, author, kind, text, mentions, payload, work_id, asset_id, created_at) VALUES (?1, ?2, ?3, 'manager', ?4, ?5, '[]', ?6, ?7, ?8, ?9)",
            rusqlite::params![project_id, id, thread, kind, text, payload.to_string(), work_id, asset_id, util::now()],
        )?;
        Ok(id)
    }
}
