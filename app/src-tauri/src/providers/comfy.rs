//! Adaptador ComfyUI local: `probe`, `submit`, `poll`, `collect` e reconciliação por prefixo.
//! Cancelar é local: o app para de esperar e nunca interrompe a fila do servidor.

use super::{client, form_encode, read_limited, sanitize};
use crate::error::{AppError, AppResult};
use serde_json::{Value, json};
use std::time::Duration;

pub const MAX_IMAGE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_IMAGE_PIXELS: u64 = 32_000_000;
const JSON_LIMIT: u64 = 64 * 1024 * 1024;
const EXPECTED: [(&str, &str); 7] = [("3", "KSampler"), ("4", "CheckpointLoaderSimple"), ("5", "EmptyLatentImage"), ("6", "CLIPTextEncode"), ("7", "CLIPTextEncode"), ("8", "VAEDecode"), ("9", "SaveImage")];
const WIRES: [(&str, &str, &str, i64); 9] =
    [("3", "positive", "6", 0), ("3", "negative", "7", 0), ("3", "model", "4", 0), ("3", "latent_image", "5", 0), ("6", "clip", "4", 1), ("7", "clip", "4", 1), ("8", "samples", "3", 0), ("8", "vae", "4", 2), ("9", "images", "8", 0)];
/// Entradas que o grafo define em cada classe e que o servidor precisa conhecer.
const REQUIRED_INPUTS: [(&str, &[&str]); 6] = [
    ("KSampler", &["seed", "steps", "cfg", "sampler_name", "scheduler", "denoise", "model", "positive", "negative", "latent_image"]),
    ("CheckpointLoaderSimple", &["ckpt_name"]),
    ("EmptyLatentImage", &["width", "height", "batch_size"]),
    ("CLIPTextEncode", &["text", "clip"]),
    ("VAEDecode", &["samples", "vae"]),
    ("SaveImage", &["images", "filename_prefix"]),
];

#[derive(Debug, Clone, PartialEq)]
pub struct GenParams {
    pub checkpoint: String,
    pub positive: String,
    pub negative: String,
    pub seed: u64,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub cfg: f64,
    pub sampler: String,
    pub scheduler: String,
    /// Prefixo interno único do nó SaveImage. Serve para reconciliar depois de uma queda.
    pub prefix: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Probe {
    pub version: Option<String>,
    pub checkpoints: Vec<String>,
    pub samplers: Vec<String>,
    pub schedulers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ImageRef {
    pub filename: String,
    pub subfolder: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Poll {
    Pending,
    Done(Vec<ImageRef>),
    Failed(String),
}

/// Erro de envio. `Uncertain` significa que não dá para saber se o servidor aceitou o pedido.
#[derive(Debug, Clone, PartialEq)]
pub enum SubmitError {
    Rejected(AppError),
    Uncertain(String),
}

/// Valida o grafo embarcado: IDs, classes, ligações e lote 1. O mesmo contrato do diagnóstico do kit.
pub fn validate_template(graph: &Value) -> Result<(), String> {
    let map = graph.as_object().ok_or("o grafo não é um objeto")?;
    if map.len() != EXPECTED.len() {
        return Err("conjunto de nós diferente do esperado".into());
    }
    for (id, class) in EXPECTED {
        if graph.pointer(&format!("/{id}/class_type")).and_then(Value::as_str) != Some(class) {
            return Err(format!("nó {id} deveria ser {class}"));
        }
    }
    for (node, field, parent, index) in WIRES {
        if graph.pointer(&format!("/{node}/inputs/{field}")) != Some(&json!([parent, index])) {
            return Err(format!("ligação {field} do nó {node} incorreta"));
        }
    }
    if graph.pointer("/5/inputs/batch_size").and_then(Value::as_i64) != Some(1) {
        return Err("o lote precisa ser 1".into());
    }
    Ok(())
}

/// Monta o grafo final substituindo só campos tipados dos nós 4, 5, 6, 7, 3 e 9.
pub fn build_graph(template: &Value, p: &GenParams) -> AppResult<Value> {
    validate_template(template).map_err(|why| AppError::internal("grafo de referência", why))?;
    let dims_ok = |v: u32| (256..=2048).contains(&v) && v.is_multiple_of(8);
    if !dims_ok(p.width) || !dims_ok(p.height) || (p.width as u64 * p.height as u64) > 2048 * 2048 {
        return Err(AppError::invalid("Dimensões precisam ser múltiplos de 8 entre 256 e 2048 px."));
    }
    if !(1..=150).contains(&p.steps) || !(p.cfg.is_finite() && (0.0..=30.0).contains(&p.cfg)) {
        return Err(AppError::invalid("Passos ou cfg fora da faixa suportada."));
    }
    if p.checkpoint.is_empty() || p.positive.trim().is_empty() || p.prefix.is_empty() {
        return Err(AppError::invalid("Checkpoint e prompt são obrigatórios."));
    }
    let mut graph = template.clone();
    graph["4"]["inputs"]["ckpt_name"] = json!(p.checkpoint);
    graph["5"]["inputs"]["width"] = json!(p.width);
    graph["5"]["inputs"]["height"] = json!(p.height);
    graph["5"]["inputs"]["batch_size"] = json!(1);
    graph["6"]["inputs"]["text"] = json!(p.positive);
    graph["7"]["inputs"]["text"] = json!(p.negative);
    graph["3"]["inputs"]["seed"] = json!(p.seed);
    graph["3"]["inputs"]["steps"] = json!(p.steps);
    graph["3"]["inputs"]["cfg"] = json!(p.cfg);
    graph["3"]["inputs"]["sampler_name"] = json!(p.sampler);
    graph["3"]["inputs"]["scheduler"] = json!(p.scheduler);
    graph["9"]["inputs"]["filename_prefix"] = json!(p.prefix);
    Ok(graph)
}

fn unreachable(base: &str, detail: impl std::fmt::Display) -> AppError {
    let err = AppError::new("comfy_unreachable", format!("O ComfyUI não respondeu em {base}.")).with_action("Inicie o ComfyUI local e teste em Conectores. Sem ele, use “Importar referência” ou “Esboço geométrico”.").retry();
    tracing::warn!(trace_id = %err.trace_id, detail = %detail, "ComfyUI inacessível");
    err
}

/// Opções de um combo em `object_info`, nas duas formas conhecidas: `[[...], {...}]` e `["COMBO", {"options": [...]}]`.
fn combo_options(spec: Option<&Value>) -> Vec<String> {
    let Some(spec) = spec else { return Vec::new() };
    let list = match spec.get(0) {
        Some(Value::Array(items)) => Some(items),
        Some(Value::String(kind)) if kind == "COMBO" => spec.pointer("/1/options").and_then(Value::as_array),
        _ => None,
    };
    list.map(|items| items.iter().filter_map(Value::as_str).map(|s| s.to_string()).collect()).unwrap_or_default()
}

pub struct Comfy {
    pub base: String,
}

impl Comfy {
    pub fn new(base: &str) -> AppResult<Self> {
        Ok(Self { base: super::loopback_base(base)? })
    }

    fn get_json(&self, path: &str, timeout: Duration) -> AppResult<(u16, Value)> {
        let http = client(timeout)?;
        let response = http.get(format!("{}{}", self.base, path)).send().map_err(|e| unreachable(&self.base, e))?;
        let status = response.status().as_u16();
        let bytes = read_limited(response, JSON_LIMIT).map_err(|e| unreachable(&self.base, e))?;
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Ok((status, value))
    }

    /// Inventário do servidor: classes, entradas, amostradores e checkpoints. Lista não garante compatibilidade do modelo.
    pub fn probe(&self) -> AppResult<Probe> {
        let (status, info) = self.get_json("/object_info", Duration::from_secs(25))?;
        if status != 200 || !info.is_object() {
            return Err(AppError::new("comfy_incompatible", format!("O serviço em {} não respondeu como um ComfyUI (HTTP {status}).", self.base)).with_action("Confira o endereço em Conectores."));
        }
        for (class, inputs) in REQUIRED_INPUTS {
            let node = info.get(class).ok_or_else(|| AppError::new("comfy_incompatible", format!("O ComfyUI local não tem o nó {class}.")).with_action("Atualize o ComfyUI ou use importação ou esboço."))?;
            for input in inputs {
                let found = node.pointer(&format!("/input/required/{input}")).is_some() || node.pointer(&format!("/input/optional/{input}")).is_some();
                if !found {
                    return Err(AppError::new("comfy_incompatible", format!("O nó {class} do ComfyUI local não tem a entrada {input}.")).with_action("Atualize o ComfyUI ou use importação ou esboço."));
                }
            }
        }
        let checkpoints = combo_options(info.pointer("/CheckpointLoaderSimple/input/required/ckpt_name"));
        let samplers = combo_options(info.pointer("/KSampler/input/required/sampler_name"));
        let schedulers = combo_options(info.pointer("/KSampler/input/required/scheduler"));
        let version = match self.get_json("/system_stats", Duration::from_secs(5)) {
            Ok((200, stats)) => stats.pointer("/system/comfyui_version").and_then(Value::as_str).map(|s| sanitize(s, 40)),
            _ => None,
        };
        Ok(Probe { version, checkpoints, samplers, schedulers })
    }

    /// `POST /prompt`. Devolve o `prompt_id`. Nunca reenvia por conta própria.
    pub fn submit(&self, graph: &Value, client_id: &str) -> Result<String, SubmitError> {
        let http = client(Duration::from_secs(25)).map_err(SubmitError::Rejected)?;
        let body = json!({"prompt": graph, "client_id": client_id});
        let response = match http.post(format!("{}/prompt", self.base)).json(&body).send() {
            Ok(r) => r,
            Err(e) if e.is_connect() => return Err(SubmitError::Rejected(unreachable(&self.base, e))),
            Err(e) => return Err(SubmitError::Uncertain(e.to_string())),
        };
        let status = response.status().as_u16();
        let bytes = read_limited(response, JSON_LIMIT).map_err(SubmitError::Uncertain)?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let node_errors = node_errors_text(&value);
        if (200..300).contains(&status) {
            if !node_errors.is_empty() {
                return Err(SubmitError::Rejected(rejected(status, &value, &node_errors)));
            }
            return match value.get("prompt_id").and_then(Value::as_str) {
                Some(id) if !id.is_empty() && id.len() <= 128 => Ok(id.to_string()),
                _ => Err(SubmitError::Uncertain("resposta 2xx sem prompt_id".into())),
            };
        }
        if (400..500).contains(&status) {
            return Err(SubmitError::Rejected(rejected(status, &value, &node_errors)));
        }
        Err(SubmitError::Uncertain(format!("HTTP {status}")))
    }

    /// `GET /history/{prompt_id}`. Ausência é transitória: o pedido ainda está na fila ou rodando.
    pub fn poll(&self, prompt_id: &str) -> AppResult<Poll> {
        let (status, history) = self.get_json(&format!("/history/{}", form_encode(prompt_id)), Duration::from_secs(15))?;
        if status != 200 {
            return Ok(Poll::Pending);
        }
        let Some(entry) = history.get(prompt_id) else { return Ok(Poll::Pending) };
        if entry.pointer("/status/status_str").and_then(Value::as_str) == Some("error") {
            return Ok(Poll::Failed(execution_error_text(entry)));
        }
        let images: Vec<ImageRef> = entry
            .pointer("/outputs/9/images")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|im| ImageRef {
                        filename: im.get("filename").and_then(Value::as_str).unwrap_or("").to_string(),
                        subfolder: im.get("subfolder").and_then(Value::as_str).unwrap_or("").to_string(),
                        kind: im.get("type").and_then(Value::as_str).unwrap_or("").to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !images.is_empty() {
            return Ok(Poll::Done(images));
        }
        if entry.pointer("/status/completed").and_then(Value::as_bool) == Some(true) {
            return Ok(Poll::Failed("o servidor concluiu sem devolver imagem no nó de saída".into()));
        }
        Ok(Poll::Pending)
    }

    /// `GET /view`. Só aceita `type=output`. O caminho informado pelo servidor nunca é usado para gravar.
    pub fn collect(&self, image: &ImageRef) -> AppResult<Vec<u8>> {
        if image.kind != "output" {
            return Err(AppError::new("image_unexpected", "O servidor devolveu uma imagem que não é saída do grafo."));
        }
        if image.filename.is_empty() || image.filename.len() > 255 || image.subfolder.len() > 255 {
            return Err(AppError::new("image_unexpected", "O servidor devolveu um nome de imagem inválido."));
        }
        let query = format!("filename={}&type={}&subfolder={}", form_encode(&image.filename), form_encode(&image.kind), form_encode(&image.subfolder));
        let http = client(Duration::from_secs(60))?;
        let response = http.get(format!("{}/view?{}", self.base, query)).send().map_err(|e| unreachable(&self.base, e))?;
        if response.status().as_u16() != 200 {
            return Err(AppError::new("image_unavailable", format!("O ComfyUI não entregou a imagem (HTTP {}).", response.status().as_u16())).retry());
        }
        read_limited(response, MAX_IMAGE_BYTES).map_err(|why| AppError::new("image_invalid", format!("Imagem recusada: {why}.")))
    }

    /// Procura um pedido pelo prefixo único do SaveImage, na fila e no histórico.
    /// Devolve o `prompt_id` se o servidor comprovadamente recebeu o pedido.
    pub fn find_by_prefix(&self, prefix: &str) -> AppResult<Option<String>> {
        if prefix.len() < 16 {
            return Ok(None);
        }
        let (status, queue) = self.get_json("/queue", Duration::from_secs(15))?;
        if status == 200 {
            for key in ["queue_running", "queue_pending"] {
                for item in queue.get(key).and_then(Value::as_array).into_iter().flatten() {
                    if item.to_string().contains(prefix)
                        && let Some(id) = item.get(1).and_then(Value::as_str)
                    {
                        return Ok(Some(id.to_string()));
                    }
                }
            }
        }
        let (status, history) = self.get_json("/history", Duration::from_secs(25))?;
        if status == 200
            && let Some(map) = history.as_object()
        {
            for (id, entry) in map {
                if entry.to_string().contains(prefix) {
                    return Ok(Some(id.clone()));
                }
            }
        }
        Ok(None)
    }
}

fn node_errors_text(value: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(map) = value.get("node_errors").and_then(Value::as_object) {
        for (node, detail) in map {
            let class = detail.get("class_type").and_then(Value::as_str).unwrap_or("");
            let messages: Vec<String> = detail
                .get("errors")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .map(|e| {
                            let message = e.get("message").and_then(Value::as_str).unwrap_or("erro");
                            let details = e.get("details").and_then(Value::as_str).unwrap_or("");
                            sanitize(&format!("{message} {details}"), 160)
                        })
                        .collect()
                })
                .unwrap_or_default();
            out.push(sanitize(&format!("nó {node} {class}: {}", messages.join("; ")), 240));
        }
    }
    out
}

fn rejected(status: u16, value: &Value, node_errors: &[String]) -> AppError {
    let top = value.pointer("/error/message").and_then(Value::as_str).map(|s| sanitize(s, 160)).unwrap_or_default();
    let mut message = format!("O ComfyUI recusou o pedido (HTTP {status}).");
    if !top.is_empty() {
        message.push_str(&format!(" {top}."));
    }
    if !node_errors.is_empty() {
        message.push_str(&format!(" {}.", node_errors.join(" · ")));
    }
    AppError::new("comfy_rejected", message).with_action("Confira checkpoint e parâmetros em Arte. Nenhuma imagem anterior foi alterada.")
}

fn execution_error_text(entry: &Value) -> String {
    let mut parts = Vec::new();
    for message in entry.pointer("/status/messages").and_then(Value::as_array).into_iter().flatten() {
        if message.get(0).and_then(Value::as_str) == Some("execution_error") {
            let node = message.pointer("/1/node_id").map(|v| v.to_string().replace('"', "")).unwrap_or_default();
            let class = message.pointer("/1/node_type").and_then(Value::as_str).unwrap_or("");
            let text = message.pointer("/1/exception_message").and_then(Value::as_str).unwrap_or("erro de execução");
            parts.push(sanitize(&format!("nó {node} {class}: {text}"), 240));
        }
    }
    if parts.is_empty() { "erro de execução no servidor".into() } else { parts.join(" · ") }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ImageInfo {
    pub width: u32,
    pub height: u32,
    pub mime: &'static str,
}

/// Valida bytes de imagem por decodificação completa. PNG truncado reprova aqui.
pub fn validate_image(bytes: &[u8]) -> AppResult<ImageInfo> {
    let bad = |why: &str| AppError::new("image_invalid", format!("Imagem recusada: {why}.")).with_action("Use PNG, JPEG ou WebP íntegro de até 32 MiB e 32 megapixels.");
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(AppError::new("file_too_large", "A imagem passa de 32 MiB.").with_action("Use uma imagem menor."));
    }
    let format = image::guess_format(bytes).map_err(|_| bad("formato desconhecido"))?;
    let mime = match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        image::ImageFormat::WebP => "image/webp",
        _ => return Err(bad("formato não suportado")),
    };
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| bad("arquivo truncado ou corrompido"))?;
    let (width, height) = (decoded.width(), decoded.height());
    if width == 0 || height == 0 || (width as u64 * height as u64) > MAX_IMAGE_PIXELS {
        return Err(bad("dimensões fora do limite de 32 megapixels"));
    }
    Ok(ImageInfo { width, height, mime })
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn template() -> Value {
        serde_json::from_str(include_str!("../../resources/art/comfy.workflow.json")).unwrap()
    }

    fn params() -> GenParams {
        GenParams {
            checkpoint: "modelo.safetensors".into(),
            positive: "estilingue de nogueira".into(),
            negative: "texto".into(),
            seed: 7,
            width: 512,
            height: 512,
            steps: 20,
            cfg: 7.0,
            sampler: "euler".into(),
            scheduler: "normal".into(),
            prefix: "VultorStudio_0123456789abcdef".into(),
        }
    }

    #[test]
    fn bundled_template_is_valid_and_typed_fields_are_replaced() {
        let t = template();
        validate_template(&t).unwrap();
        let g = build_graph(&t, &params()).unwrap();
        assert_eq!(g["4"]["inputs"]["ckpt_name"], "modelo.safetensors");
        assert_eq!(g["6"]["inputs"]["text"], "estilingue de nogueira");
        assert_eq!(g["7"]["inputs"]["text"], "texto");
        assert_eq!(g["3"]["inputs"]["seed"], 7);
        assert_eq!(g["9"]["inputs"]["filename_prefix"], "VultorStudio_0123456789abcdef");
        assert_eq!(g["5"]["inputs"]["batch_size"], 1);
        // As ligações continuam as do grafo de referência.
        validate_template(&g).unwrap();
    }

    #[test]
    fn tampered_template_and_bad_params_are_refused() {
        let mut t = template();
        t["8"]["inputs"]["vae"] = json!(["3", 0]);
        assert!(validate_template(&t).is_err());
        let mut t = template();
        t["10"] = json!({"class_type": "LoadImage", "inputs": {}});
        assert!(validate_template(&t).is_err());
        let t = template();
        let mut p = params();
        p.width = 513;
        assert!(build_graph(&t, &p).is_err());
        let mut p = params();
        p.positive = "  ".into();
        assert!(build_graph(&t, &p).is_err());
    }

    #[test]
    fn combo_options_accepts_both_server_forms() {
        assert_eq!(combo_options(Some(&json!([["a.safetensors", "b.ckpt"], {}]))), vec!["a.safetensors", "b.ckpt"]);
        assert_eq!(combo_options(Some(&json!(["COMBO", {"options": ["a.safetensors"]}]))), vec!["a.safetensors"]);
        assert!(combo_options(Some(&json!(["STRING", {}]))).is_empty());
        assert!(combo_options(None).is_empty());
    }

    #[test]
    fn image_validation_decodes_fully() {
        let mut png = Vec::new();
        let img = image::RgbImage::from_fn(16, 12, |x, y| image::Rgb([x as u8 * 10, y as u8 * 10, 99]));
        image::DynamicImage::ImageRgb8(img).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let info = validate_image(&png).unwrap();
        assert_eq!((info.width, info.height, info.mime), (16, 12, "image/png"));
        let truncated = &png[..png.len() - 20];
        assert_eq!(validate_image(truncated).unwrap_err().code, "image_invalid");
        assert_eq!(validate_image(b"GIF89a....").unwrap_err().code, "image_invalid");
        assert_eq!(validate_image(b"<svg onload=alert(1)>").unwrap_err().code, "image_invalid");
    }
}
