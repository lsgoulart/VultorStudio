//! Erro tipado do contrato IPC v1: `{code,message,action,retryable,traceId}` em PT-BR.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub action: Option<String>,
    pub retryable: bool,
    pub trace_id: String,
}

pub type AppResult<T> = Result<T, AppError>;

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into(), action: None, retryable: false, trace_id: crate::util::short_id() }
    }

    pub fn with_action(mut self, action: impl Into<String>) -> Self {
        self.action = Some(action.into());
        self
    }

    pub fn retry(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub fn not_found(what: &str) -> Self {
        Self::new("not_found", format!("{what} não encontrado neste projeto."))
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_input", message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("conflict", message).with_action("Recarregue o estado e tente de novo.")
    }

    pub fn blocked(code: &str, message: impl Into<String>) -> Self {
        Self::new(code, message)
    }

    /// Falha interna: o detalhe vai para o log, nunca para a tela.
    pub fn internal(context: &str, detail: impl std::fmt::Display) -> Self {
        let err = Self::new("internal", format!("Falha interna em {context}. O estado foi preservado.")).with_action("Tente de novo. Se persistir, consulte o diário local.").retry();
        tracing::error!(trace_id = %err.trace_id, context, detail = %detail, "falha interna");
        err
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(value: rusqlite::Error) -> Self {
        AppError::internal("banco local", value)
    }
}

impl From<std::io::Error> for AppError {
    fn from(value: std::io::Error) -> Self {
        let err = AppError::new("io_error", "Não foi possível ler ou gravar um arquivo local.").with_action("Confira espaço em disco e permissões da pasta.").retry();
        tracing::error!(trace_id = %err.trace_id, detail = %value, "falha de E/S");
        err
    }
}

impl From<serde_json::Error> for AppError {
    fn from(value: serde_json::Error) -> Self {
        AppError::internal("serialização", value)
    }
}
