//! Conectores locais: Blender, ComfyUI e Ollama. Testar é sempre uma chamada real ao serviço;
//! o estado guardado só diz quando foi o último teste e o que ele encontrou.

use super::dto::ConnectorView;
use crate::blender::{self, RunSpec, WorkerError};
use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::providers::{self, comfy::Comfy, ollama::Ollama, sanitize};
use crate::util;
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

pub const KINDS: [&str; 3] = ["blender", "comfyui", "ollama"];

fn check_kind(kind: &str) -> AppResult<()> {
    if KINDS.contains(&kind) { Ok(()) } else { Err(AppError::invalid("Conector desconhecido.")) }
}

fn name_of(kind: &str) -> &'static str {
    match kind {
        "blender" => "Blender",
        "comfyui" => "ComfyUI local",
        _ => "Ollama local",
    }
}

fn status_label(status: &str) -> &'static str {
    match status {
        "ok" => "Disponível",
        "missing" => "Não encontrado",
        "error" => "Com problema",
        _ => "Não testado",
    }
}

fn fallbacks(kind: &str) -> Vec<String> {
    let list: &[&str] = match kind {
        "blender" => &["Conversar com o Gestor e ver planos", "Gerar, importar e marcar conceitos em Arte", "Consultar biblioteca, histórico e laudos já gravados"],
        "comfyui" => &["Importar uma referência (PNG, JPEG ou WebP)", "Esboço geométrico, sem IA", "Ajuste de escala de peças importadas"],
        _ => &["Modo guiado do Gestor, determinístico e sem LLM"],
    };
    list.iter().map(|s| s.to_string()).collect()
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value.and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(String::from)
}

/// Checkpoint efetivo: escolha do projeto, depois do conector, depois `VULTOR_CHECKPOINT`, depois o único instalado.
pub fn resolve_checkpoint(project_choice: Option<&str>, config: &Value, env: Option<&str>, installed: &[String]) -> AppResult<String> {
    if installed.is_empty() {
        return Err(AppError::new("checkpoint_missing", "O ComfyUI local não tem nenhum checkpoint instalado.")
            .with_action("Instale um checkpoint pelo próprio ComfyUI. O VultorStudio não baixa pesos. Enquanto isso, importe uma referência ou use o esboço geométrico."));
    }
    let chosen = project_choice.or_else(|| config.get("model").and_then(Value::as_str)).or(env).map(str::trim).filter(|s| !s.is_empty());
    match chosen {
        Some(name) if installed.iter().any(|i| i == name) => Ok(name.to_string()),
        Some(name) => {
            Err(AppError::new("checkpoint_missing", format!("O checkpoint “{}” não está instalado no ComfyUI local.", sanitize(name, 120))).with_action("Escolha um checkpoint instalado em Conectores ou nas configurações do projeto."))
        }
        None if installed.len() == 1 => Ok(installed[0].clone()),
        None => Err(AppError::new("checkpoint_required", format!("Há {} checkpoints instalados e nenhum foi escolhido.", installed.len())).with_action("Escolha o checkpoint em Conectores ou nas configurações do projeto.")),
    }
}

fn config_of(c: &Connection, kind: &str) -> AppResult<(Value, Option<Value>)> {
    let row: Option<(String, Option<String>)> = c.query_row("SELECT config, last_test FROM connectors WHERE kind = ?1", [kind], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let (config, last) = row.unwrap_or_else(|| ("{}".into(), None));
    Ok((serde_json::from_str(&config).unwrap_or_else(|_| json!({})), last.and_then(|t| serde_json::from_str(&t).ok())))
}

fn view_of(core: &Core, kind: &str, config: &Value, last: Option<&Value>, project_model: Option<&str>) -> ConnectorView {
    let status = last.and_then(|l| l.get("status")).and_then(Value::as_str).unwrap_or("untested").to_string();
    let models = strings(last.and_then(|l| l.get("models")));
    let endpoint = match kind {
        "blender" => text(config.get("path")).or_else(|| text(last.and_then(|l| l.get("endpoint")))),
        "comfyui" => Some(text(config.get("baseUrl")).unwrap_or_else(|| providers::COMFY_DEFAULT.into())),
        _ => Some(text(config.get("baseUrl")).unwrap_or_else(|| providers::OLLAMA_DEFAULT.into())),
    };
    let selected_model = match kind {
        "comfyui" => project_model.map(String::from).or_else(|| text(config.get("model"))).or_else(|| core.env.checkpoint.clone()).or_else(|| (models.len() == 1).then(|| models[0].clone())),
        "ollama" => project_model.map(String::from).or_else(|| text(config.get("model"))),
        _ => None,
    };
    ConnectorView {
        kind: kind.into(),
        name: name_of(kind).into(),
        status_label: status_label(&status).into(),
        status,
        version: text(last.and_then(|l| l.get("version"))),
        capabilities: strings(last.and_then(|l| l.get("capabilities"))),
        models,
        selected_model,
        endpoint,
        last_test_at: text(last.and_then(|l| l.get("at"))),
        problem: text(last.and_then(|l| l.get("problem"))),
        solution: text(last.and_then(|l| l.get("solution"))),
        fallbacks: fallbacks(kind),
    }
}

/// Estado guardado dos três conectores. Lê só pela conexão recebida: é chamado dentro do snapshot.
pub fn stored_views(core: &Arc<Core>, c: &Connection) -> AppResult<Vec<ConnectorView>> {
    let mut out = Vec::new();
    for kind in KINDS {
        let (config, last) = config_of(c, kind)?;
        out.push(view_of(core, kind, &config, last.as_ref(), None));
    }
    Ok(out)
}

fn failure(status: &str, error: &AppError) -> Value {
    json!({"status": status, "problem": error.message, "solution": error.action})
}

fn test_blender(core: &Core) -> Value {
    let exe = match core.blender_exe() {
        Ok(exe) => exe,
        Err(e) => return failure("missing", &e.to_app("O teste")),
    };
    let out_dir = core.paths.root.join("probe").join(util::new_id());
    let manifest = json!({"schemaVersion": 1, "op": "probe", "outDir": out_dir.to_string_lossy()});
    let script = core.paths.blender_script("probe.py");
    let spec = RunSpec { exe: &exe, script: &script, manifest: &manifest, out_dir: &out_dir, timeout: Duration::from_secs(90), threads: core.threads(), cancel: None, tick: None, after_exit: None };
    let result = blender::run_worker(&spec);
    let _ = std::fs::remove_dir_all(&out_dir);
    let endpoint = exe.to_string_lossy().to_string();
    match result {
        Ok(report) => {
            let version = report.get("versionString").and_then(Value::as_str).map(|s| sanitize(s, 40));
            let major = report.pointer("/version/0").and_then(Value::as_i64).unwrap_or(0);
            let flag = |key: &str| report.get(key).and_then(Value::as_bool).unwrap_or(false);
            let mut capabilities = Vec::new();
            let mut absent = Vec::new();
            for (key, label) in [("cycles", "Render Cycles"), ("gltfExport", "Exportação glTF"), ("gltfImport", "Importação glTF")] {
                if flag(key) { capabilities.push(label) } else { absent.push(label) }
            }
            let mut value = json!({"status": "ok", "version": version, "capabilities": capabilities, "endpoint": endpoint});
            if major < 4 {
                value["status"] = json!("error");
                value["problem"] = json!("Esta versão do Blender é anterior à 4.2 e não é compatível com os processos do estúdio.");
                value["solution"] = json!("Instale o Blender 4.2 LTS ou mais novo e escolha o executável aqui.");
            } else if !absent.is_empty() {
                value["status"] = json!("error");
                value["problem"] = json!(format!("O Blender abriu, mas falta: {}.", absent.join(", ")));
                value["solution"] = json!("Use uma instalação oficial do Blender, com os complementos de fábrica.");
            }
            value
        }
        Err(WorkerError::Missing) => failure("missing", &WorkerError::Missing.to_app("O teste")),
        Err(e) => {
            let mut value = failure("error", &e.to_app("O teste do Blender"));
            value["endpoint"] = json!(endpoint);
            value
        }
    }
}

fn test_comfy(core: &Core, project_checkpoint: Option<&str>) -> Value {
    let probe = core.comfy_base().and_then(|base| Comfy::new(&base)).and_then(|c| c.probe());
    match probe {
        Ok(found) => {
            let mut capabilities = vec!["Texto para imagem pelo grafo de referência".to_string(), format!("{} checkpoint(s) instalado(s)", found.checkpoints.len())];
            if found.samplers.iter().any(|s| s == "euler") && found.schedulers.iter().any(|s| s == "normal") {
                capabilities.push("Amostrador euler e agendador normal".into());
            }
            let mut value = json!({"status": "ok", "version": found.version, "capabilities": capabilities, "models": found.checkpoints});
            let config = core.connector_config("comfyui").unwrap_or_else(|_| json!({}));
            if let Err(e) = resolve_checkpoint(project_checkpoint, &config, core.env.checkpoint.as_deref(), &found.checkpoints) {
                if found.checkpoints.is_empty() {
                    value["status"] = json!("error");
                }
                value["problem"] = json!(e.message);
                value["solution"] = json!(e.action);
            }
            value
        }
        Err(e) => failure(if e.code == "comfy_unreachable" { "missing" } else { "error" }, &e),
    }
}

fn test_ollama(core: &Core, project_model: Option<&str>) -> Value {
    let probe = core.ollama_base().and_then(|base| Ollama::new(&base)).and_then(|o| o.probe());
    match probe {
        Ok(found) => {
            let mut value = json!({"status": "ok", "version": found.version, "capabilities": ["Leitura do pedido com saída restrita por JSON Schema"], "models": found.models});
            let config = core.connector_config("ollama").unwrap_or_else(|_| json!({}));
            let chosen = project_model.map(String::from).or_else(|| text(config.get("model")));
            if found.models.is_empty() {
                value["status"] = json!("error");
                value["problem"] = json!("O Ollama respondeu, mas não há nenhum modelo instalado.");
                value["solution"] = json!("Instale um modelo pelo próprio Ollama. O VultorStudio não baixa pesos. O modo guiado continua disponível.");
            } else if let Some(model) = chosen.filter(|m| !found.models.iter().any(|i| i == m)) {
                value["problem"] = json!(format!("O modelo “{}” não está instalado no Ollama local.", sanitize(&model, 80)));
                value["solution"] = json!("Escolha um modelo da lista. O modo guiado continua disponível.");
            }
            value
        }
        Err(e) => failure(if e.code == "ollama_unreachable" { "missing" } else { "error" }, &e),
    }
}

/// Testa o conector agora, grava o resultado e devolve o estado.
fn run_probe(core: &Arc<Core>, kind: &str, project_id: Option<&str>) -> AppResult<ConnectorView> {
    let project_model: Option<String> = match project_id {
        Some(project) => core.db.with(|c| {
            let settings = Core::project_settings(c, project)?;
            Ok(match kind {
                "comfyui" => text(settings.get("checkpoint")),
                "ollama" => text(settings.pointer("/planner/model")),
                _ => None,
            })
        })?,
        None => None,
    };
    let mut result = match kind {
        "blender" => test_blender(core),
        "comfyui" => test_comfy(core, project_model.as_deref()),
        _ => test_ollama(core, project_model.as_deref()),
    };
    result["at"] = json!(util::now());
    core.db.with(|c| {
        c.execute("UPDATE connectors SET last_test = ?1, updated_at = ?2 WHERE kind = ?3", rusqlite::params![result.to_string(), util::now(), kind])?;
        let (config, last) = config_of(c, kind)?;
        Ok(view_of(core, kind, &config, last.as_ref(), project_model.as_deref()))
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeIn {
    kind: String,
    project_id: Option<String>,
}

pub fn probe(core: &Arc<Core>, input: ProbeIn) -> AppResult<ConnectorView> {
    check_kind(&input.kind)?;
    run_probe(core, &input.kind, input.project_id.as_deref())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigureIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    kind: String,
    selection_token: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
}

pub fn configure(core: &Arc<Core>, input: ConfigureIn) -> AppResult<ConnectorView> {
    check_kind(&input.kind)?;
    let mut config = core.connector_config(&input.kind)?;
    if !config.is_object() {
        config = json!({});
    }
    let map = config.as_object_mut().ok_or_else(|| AppError::internal("conectores", "configuração inválida"))?;
    if input.kind == "blender" {
        if input.base_url.is_some() || input.model.is_some() {
            return Err(AppError::invalid("O Blender é configurado só pelo executável."));
        }
        match &input.selection_token {
            Some(token) => {
                let path = core.take_selection(token, "blender_exe")?;
                let stem = path.file_stem().and_then(|n| n.to_str()).unwrap_or("").to_lowercase();
                // Só o executável: um `blender.bat` ou `blender.cmd` rodaria pelo interpretador de comandos.
                let executable = !cfg!(windows) || path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("exe"));
                if !path.is_file() || stem != "blender" || !executable {
                    return Err(AppError::new("path_refused", "O arquivo escolhido não é o executável do Blender.").with_action("Escolha blender.exe na pasta de instalação do Blender."));
                }
                map.insert("path".into(), json!(path.to_string_lossy()));
            }
            None => {
                map.remove("path");
            }
        }
    } else {
        if input.selection_token.is_some() {
            return Err(AppError::invalid("Este conector é configurado por endereço local, não por arquivo."));
        }
        match &input.base_url {
            Some(url) => {
                map.insert("baseUrl".into(), json!(providers::loopback_base(url)?));
            }
            None => {
                map.remove("baseUrl");
            }
        }
        match &input.model {
            Some(model) => {
                map.insert("model".into(), json!(util::check_name("Modelo", model, 200)?));
            }
            None => {
                map.remove("model");
            }
        }
    }
    core.db.with(|c| {
        c.execute("UPDATE connectors SET config = ?1, last_test = NULL, updated_at = ?2 WHERE kind = ?3", rusqlite::params![config.to_string(), util::now(), input.kind])?;
        Ok(())
    })?;
    // Configurar e testar numa ação só: o estado devolvido já é o do serviço real.
    run_probe(core, &input.kind, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_is_never_guessed_among_several_g01() {
        let two = vec!["a.safetensors".to_string(), "b.safetensors".to_string()];
        let none = json!({});
        assert_eq!(resolve_checkpoint(None, &none, None, &two).unwrap_err().code, "checkpoint_required");
        assert_eq!(resolve_checkpoint(None, &none, None, &two[..1]).unwrap(), "a.safetensors");
        assert_eq!(resolve_checkpoint(None, &none, None, &[]).unwrap_err().code, "checkpoint_missing");
        // Ordem: projeto, conector, ambiente.
        assert_eq!(resolve_checkpoint(Some("b.safetensors"), &json!({"model": "a.safetensors"}), Some("a.safetensors"), &two).unwrap(), "b.safetensors");
        assert_eq!(resolve_checkpoint(None, &json!({"model": "a.safetensors"}), Some("b.safetensors"), &two).unwrap(), "a.safetensors");
        assert_eq!(resolve_checkpoint(None, &none, Some("b.safetensors"), &two).unwrap(), "b.safetensors");
        // Escolha que não está instalada nunca vira outra.
        assert_eq!(resolve_checkpoint(Some("c.safetensors"), &none, None, &two).unwrap_err().code, "checkpoint_missing");
    }
}
