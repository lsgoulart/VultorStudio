//! Evento `studio:change` do contrato IPC v1.

use serde::Serialize;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    pub project_id: String,
    pub seq: i64,
    pub entity: String,
    pub id: String,
    pub revision: i64,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    pub trace_id: String,
}

/// `project_id` de um aviso que vale para qualquer projeto aberto (estado dos conectores).
/// Não entra no diário de eventos de nenhum projeto e não tem sequência.
pub const GLOBAL_PROJECT: &str = "*";

pub trait EventSink: Send + Sync {
    fn emit(&self, event: &ChangeEvent);
}

/// Usado em testes e em execução sem janela.
#[derive(Default)]
pub struct MemorySink {
    pub events: Mutex<Vec<ChangeEvent>>,
}

impl EventSink for MemorySink {
    fn emit(&self, event: &ChangeEvent) {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event.clone());
        }
    }
}
