//! Regras de negócio puras: sem banco, sem processo externo, sem Tauri.

pub mod labels;
pub mod planner;
pub mod rules;
pub mod sheet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Apoio da escala. `object` aponta para um objeto da cena; `world` é um ponto medido em mm.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum AnchorRef {
    #[serde(rename = "object")]
    Object { name: String },
    #[serde(rename = "world", rename_all = "camelCase")]
    World { point_mm: [f64; 3], label: String },
}

impl AnchorRef {
    /// Forma enviada aos workers Blender (sem o rótulo de tela).
    pub fn to_worker(&self) -> Value {
        match self {
            AnchorRef::Object { name } => json!({"kind": "object", "name": name}),
            AnchorRef::World { point_mm, .. } => json!({"kind": "world", "pointMm": point_mm}),
        }
    }

    pub fn describe(&self) -> String {
        match self {
            AnchorRef::Object { name } => format!("ponto de referência “{name}”"),
            AnchorRef::World { label, .. } => format!("ponto de referência: {label}"),
        }
    }

    pub fn key(&self) -> String {
        match self {
            AnchorRef::Object { name } => format!("o:{name}"),
            AnchorRef::World { point_mm, .. } => format!("w:{:.3},{:.3},{:.3}", point_mm[0], point_mm[1], point_mm[2]),
        }
    }

    pub fn is_finite(&self) -> bool {
        match self {
            AnchorRef::Object { name } => !name.is_empty() && name.chars().count() <= 128,
            AnchorRef::World { point_mm, label } => point_mm.iter().all(|v| v.is_finite() && v.abs() < 1.0e7) && label.chars().count() <= 120,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Gestor,
    Arte,
    Modelagem,
    Qa,
}

impl Agent {
    pub fn as_str(&self) -> &'static str {
        match self {
            Agent::Gestor => "gestor",
            Agent::Arte => "arte",
            Agent::Modelagem => "modelagem",
            Agent::Qa => "qa",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CodeMessage {
    pub code: String,
    pub message: String,
}

impl CodeMessage {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into() }
    }
}
