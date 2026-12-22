//! Adaptador Ollama em loopback: descoberta de modelos e conversa com saída restrita por JSON Schema.

use super::{client, read_limited, sanitize};
use crate::error::{AppError, AppResult};
use serde_json::{Value, json};
use std::time::Duration;

const LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Probe {
    pub version: Option<String>,
    pub models: Vec<String>,
}

pub struct Ollama {
    pub base: String,
}

fn unreachable(base: &str, detail: impl std::fmt::Display) -> AppError {
    let err = AppError::new("ollama_unreachable", format!("O Ollama não respondeu em {base}.")).with_action("Inicie o Ollama local e teste em Conectores. O modo guiado continua disponível.").retry();
    tracing::warn!(trace_id = %err.trace_id, detail = %detail, "Ollama inacessível");
    err
}

impl Ollama {
    pub fn new(base: &str) -> AppResult<Self> {
        Ok(Self { base: super::loopback_base(base)? })
    }

    fn get(&self, path: &str) -> AppResult<(u16, Value)> {
        let http = client(Duration::from_secs(10))?;
        let response = http.get(format!("{}{}", self.base, path)).send().map_err(|e| unreachable(&self.base, e))?;
        let status = response.status().as_u16();
        let bytes = read_limited(response, LIMIT).map_err(|e| unreachable(&self.base, e))?;
        Ok((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
    }

    /// `GET /api/tags` e `GET /api/version`. Só lista o que já está instalado; nada é baixado.
    pub fn probe(&self) -> AppResult<Probe> {
        let (status, tags) = self.get("/api/tags")?;
        let list = tags.get("models").and_then(Value::as_array);
        if status != 200 || list.is_none() {
            return Err(AppError::new("ollama_incompatible", format!("O serviço em {} não respondeu como um Ollama (HTTP {status}).", self.base)).with_action("Confira o endereço em Conectores."));
        }
        let models = list.into_iter().flatten().filter_map(|m| m.get("name").and_then(Value::as_str)).map(|s| sanitize(s, 120)).filter(|s| !s.is_empty()).collect();
        let version = match self.get("/api/version") {
            Ok((200, v)) => v.get("version").and_then(Value::as_str).map(|s| sanitize(s, 40)),
            _ => None,
        };
        Ok(Probe { version, models })
    }

    /// `POST /api/chat` com `stream:false` e `format` em JSON Schema. Devolve o texto da resposta do modelo.
    pub fn chat(&self, model: &str, messages: &[Value], schema: &Value, timeout: Duration) -> AppResult<String> {
        let http = client(timeout)?;
        let body = json!({
            "model": model,
            "messages": messages,
            "stream": false,
            "format": schema,
            "options": {"temperature": 0},
        });
        let response = http
            .post(format!("{}/api/chat", self.base))
            .json(&body)
            .send()
            .map_err(|e| if e.is_timeout() { AppError::new("ollama_timeout", "O modelo local demorou demais para responder.").with_action("O modo guiado assume este pedido.").retry() } else { unreachable(&self.base, e) })?;
        let status = response.status().as_u16();
        let bytes = read_limited(response, LIMIT).map_err(|why| AppError::new("ollama_invalid", format!("Resposta do Ollama recusada: {why}.")))?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status == 404 {
            return Err(AppError::new("ollama_model_missing", format!("O modelo “{}” não está instalado no Ollama local.", sanitize(model, 80))).with_action("Escolha em Conectores um modelo já instalado. O app não baixa pesos."));
        }
        if status != 200 {
            let detail = value.get("error").and_then(Value::as_str).map(|s| sanitize(s, 200)).unwrap_or_default();
            let err = AppError::new("ollama_error", format!("O Ollama devolveu erro (HTTP {status}).")).with_action("O modo guiado assume este pedido.").retry();
            tracing::warn!(trace_id = %err.trace_id, detail = %detail, "erro do Ollama");
            return Err(err);
        }
        match value.pointer("/message/content").and_then(Value::as_str) {
            Some(content) if !content.trim().is_empty() => Ok(content.to_string()),
            _ => Err(AppError::new("ollama_invalid", "O Ollama respondeu sem conteúdo utilizável.").with_action("O modo guiado assume este pedido.")),
        }
    }
}
