//! SQLite local (WAL, foreign_keys, busy timeout) e armazenamento de arquivos por hash.
//! O lock da conexão nunca fica preso durante processo externo ou chamada HTTP.

pub mod blobs;

use crate::error::{AppError, AppResult};
use rusqlite::{Connection, TransactionBehavior};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const SCHEMA_V1: &str = include_str!("schema.sql");
const SCHEMA_VERSION: i64 = 1;

/// Pastas de dados do aplicativo. Tudo o que o app grava fica sob `root`.
#[derive(Debug, Clone)]
pub struct DataPaths {
    pub root: PathBuf,
    pub resources: PathBuf,
}

impl DataPaths {
    pub fn new(root: PathBuf, resources: PathBuf) -> Self {
        Self { root, resources }
    }
    pub fn db_file(&self) -> PathBuf {
        self.root.join("vultorstudio.sqlite3")
    }
    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }
    pub fn project_dir(&self, project_id: &str) -> PathBuf {
        self.root.join("projects").join(project_id)
    }
    pub fn staging_dir(&self, project_id: &str) -> PathBuf {
        self.project_dir(project_id).join("staging")
    }
    pub fn job_dir(&self, project_id: &str, job_id: &str, attempt: i64) -> PathBuf {
        self.project_dir(project_id).join("jobs").join(job_id).join(format!("attempt-{attempt}"))
    }
    pub fn blender_script(&self, name: &str) -> PathBuf {
        self.resources.join("blender").join(name)
    }
    pub fn art_workflow(&self) -> PathBuf {
        self.resources.join("art").join("comfy.workflow.json")
    }
    pub fn fixture(&self, name: &str) -> PathBuf {
        self.resources.join("fixtures").join(name)
    }
}

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_millis(5000))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&mut conn)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    /// Leitura ou escrita simples, sem transação explícita.
    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let guard = self.lock();
        f(&guard)
    }

    /// Um pânico dentro de uma closure desfaz a transação dela ao desempilhar; a conexão continua
    /// válida. Recuperar o lock evita que um único erro inutilize o banco até reiniciar o aplicativo.
    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| {
            self.conn.clear_poison();
            poisoned.into_inner()
        })
    }

    /// Transação IMMEDIATE: relê e grava sob o mesmo lock de escrita.
    pub fn tx<T>(&self, f: impl FnOnce(&rusqlite::Transaction<'_>) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.lock();
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if current > SCHEMA_VERSION {
        return Err(AppError::new("schema_newer", "Os dados locais foram criados por uma versão mais nova do VultorStudio.").with_action("Abra com a versão mais recente do aplicativo."));
    }
    if current < 1 {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(SCHEMA_V1)?;
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
    }
    Ok(())
}

/// Acrescenta um evento com sequência por projeto, na transação corrente.
pub fn append_event(tx: &Connection, project_id: &str, entity: &str, entity_id: &str, revision: i64, state: &str, summary: &str) -> AppResult<crate::events::ChangeEvent> {
    tx.execute("UPDATE projects SET last_seq = last_seq + 1 WHERE id = ?1", [project_id])?;
    let seq: i64 = tx.query_row("SELECT last_seq FROM projects WHERE id = ?1", [project_id], |r| r.get(0))?;
    let trace_id = crate::util::short_id();
    tx.execute(
        "INSERT INTO events (project_id, seq, entity, entity_id, revision, state, summary, trace_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![project_id, seq, entity, entity_id, revision, state, summary, trace_id, crate::util::now()],
    )?;
    Ok(crate::events::ChangeEvent { project_id: project_id.to_string(), seq, entity: entity.to_string(), id: entity_id.to_string(), revision, state: state.to_string(), progress: None, trace_id })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_idempotent_and_enforce_foreign_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.sqlite3");
        {
            let db = Db::open(&path).unwrap();
            db.with(|c| {
                let fk: i64 = c.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
                assert_eq!(fk, 1);
                let mode: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
                assert_eq!(mode.to_lowercase(), "wal");
                Ok(())
            })
            .unwrap();
        }
        let db = Db::open(&path).unwrap();
        // Asset sem projeto existente viola a chave estrangeira.
        let err = db.with(|c| {
            c.execute("INSERT INTO assets (project_id, id, name, family, origin, created_at, updated_at) VALUES ('x','a','n','generic','created','t','t')", [])?;
            Ok(())
        });
        assert!(err.is_err());
    }

    #[test]
    fn events_and_decisions_are_append_only() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("t.sqlite3")).unwrap();
        db.tx(|tx| {
            tx.execute("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p','P','t','t')", [])?;
            let e1 = append_event(tx, "p", "project", "p", 0, "created", "")?;
            let e2 = append_event(tx, "p", "project", "p", 0, "renamed", "")?;
            assert_eq!((e1.seq, e2.seq), (1, 2));
            tx.execute("INSERT INTO decisions (project_id, id, asset_id, kind, created_at) VALUES ('p','d','a','approve','t')", [])?;
            Ok(())
        })
        .unwrap();
        assert!(db.with(|c| Ok(c.execute("UPDATE events SET state = 'x'", [])?)).is_err());
        assert!(db.with(|c| Ok(c.execute("DELETE FROM events", [])?)).is_err());
        assert!(db.with(|c| Ok(c.execute("UPDATE decisions SET kind = 'x'", [])?)).is_err());
        assert!(db.with(|c| Ok(c.execute("DELETE FROM decisions", [])?)).is_err());
    }
}
