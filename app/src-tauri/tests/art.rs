//! Direção de Arte pelo caminho real dos comandos: G01, G03 e G04.
//!
//! O ComfyUI destes testes é um servidor HTTP controlado em loopback. Ele prova **só o contrato do
//! adaptador** (rotas, corpo do pedido, estados, erros e ausência de reenvio). Os PNGs que ele devolve
//! são bytes de teste, não são arte gerada: nenhum deles conta para G02.

mod artkit;
mod common;

use artkit::{LEATHER, LEATHER_BLUE, SheetSpec, approve_sheet, draft_sheet, head_lock, import_png, jobs_of_work, kit_sheet, new_asset, overwrite_blob, revision_of_work, schematic_png, sheet_of, sheet_payload};
use common::{Reply, Request, Server, Studio};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vultorstudio_lib::domain::sheet;
use vultorstudio_lib::util;

// ───────────────────────── ComfyUI controlado ─────────────────────────

const CHECKPOINT: &str = "vultor-teste.safetensors";
const FAKE_VERSION: &str = "0.3.99-controlado";

/// O que o servidor controlado faz com o enésimo `POST /prompt` (na ordem de chegada).
#[derive(Clone, Debug, PartialEq)]
enum Plan {
    /// Aceita, conclui e entrega um PNG do tamanho pedido.
    Ok,
    /// Responde 400 com `node_errors`. O pedido não entra na fila.
    Reject,
    /// Aceita, mas o histórico não traz o pedido enquanto `late` não for ligado.
    Silent,
    /// Aceita e conclui, mas `/view` entrega um PNG cortado.
    Truncated,
    /// Aceita; o histórico traz erro de execução.
    ExecError,
    /// Aceita e conclui com exatamente os bytes do pedido de índice indicado.
    SameAs(usize),
    /// Põe o pedido na fila e derruba a conexão sem responder.
    AcceptThenDrop,
    /// Responde 500 sem registrar o pedido.
    ServerError,
}

struct Shot {
    id: String,
    number: usize,
    plan: Plan,
    prefix: String,
    width: u32,
    height: u32,
    graph: Value,
}

#[derive(Default)]
struct Inner {
    checkpoints: Vec<String>,
    plans: Vec<Plan>,
    /// Método e rota (sem query) de cada pedido recebido.
    log: Vec<(String, String)>,
    /// Corpo de cada `POST /prompt`, na ordem.
    posts: Vec<Value>,
    shots: Vec<Shot>,
    /// Libera no histórico os pedidos `Silent` (resultado tardio).
    late: bool,
}

struct FakeComfy {
    server: Server,
    inner: Arc<Mutex<Inner>>,
}

fn object_info(checkpoints: &[String]) -> Value {
    json!({
        "KSampler": {"input": {"required": {
            "model": ["MODEL"], "seed": ["INT", {"default": 0}], "steps": ["INT", {"default": 20}], "cfg": ["FLOAT", {"default": 8.0}],
            "sampler_name": [["euler", "dpmpp_2m"], {}], "scheduler": [["normal", "karras"], {}],
            "positive": ["CONDITIONING"], "negative": ["CONDITIONING"], "latent_image": ["LATENT"], "denoise": ["FLOAT", {"default": 1.0}]
        }}},
        "CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [checkpoints, {}]}}},
        "EmptyLatentImage": {"input": {"required": {"width": ["INT", {}], "height": ["INT", {}], "batch_size": ["INT", {}]}}},
        "CLIPTextEncode": {"input": {"required": {"text": ["STRING", {"multiline": true}], "clip": ["CLIP"]}}},
        "VAEDecode": {"input": {"required": {"samples": ["LATENT"], "vae": ["VAE"]}}},
        "SaveImage": {"input": {"required": {"images": ["IMAGE"], "filename_prefix": ["STRING", {"default": "ComfyUI"}]}}}
    })
}

fn history_entry(shot: &Shot) -> Value {
    let prompt = json!([shot.number, shot.id, shot.graph, {}, ["9"]]);
    if shot.plan == Plan::ExecError {
        return json!({
            "prompt": prompt,
            "outputs": {},
            "status": {"status_str": "error", "completed": false, "messages": [["execution_error", {"node_id": "3", "node_type": "KSampler", "exception_message": "memória de vídeo insuficiente (erro controlado)"}]]}
        });
    }
    json!({
        "prompt": prompt,
        "outputs": {"9": {"images": [{"filename": format!("{}_00001_.png", shot.prefix), "subfolder": "", "type": "output"}]}},
        "status": {"status_str": "success", "completed": true, "messages": []}
    })
}

fn handle(inner: &Mutex<Inner>, request: &Request) -> Reply {
    let mut s = inner.lock().unwrap_or_else(|p| p.into_inner());
    let route = common::route(&request.path).to_string();
    s.log.push((request.method.clone(), route.clone()));
    match (request.method.as_str(), route.as_str()) {
        ("GET", "/object_info") => Reply::json(200, object_info(&s.checkpoints)),
        ("GET", "/system_stats") => Reply::json(200, json!({"system": {"comfyui_version": FAKE_VERSION, "os": "controlado"}, "devices": []})),
        ("POST", "/prompt") => {
            let body: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
            let number = s.posts.len();
            s.posts.push(body.clone());
            let plan = s.plans.get(number).cloned().unwrap_or(Plan::Ok);
            match plan {
                Plan::Reject => {
                    return Reply::json(
                        400,
                        json!({
                            "error": {"type": "prompt_outputs_failed_validation", "message": "Prompt outputs failed validation", "details": "", "extra_info": {}},
                            "node_errors": {"4": {"class_type": "CheckpointLoaderSimple", "dependent_outputs": ["9"], "errors": [{"type": "value_not_in_list", "message": "Value not in list", "details": "ckpt_name: 'vultor-teste.safetensors' not in []", "extra_info": {}}]}}
                        }),
                    );
                }
                Plan::ServerError => return Reply::json(500, json!({"error": "falha controlada"})),
                _ => {}
            }
            let graph = body.get("prompt").cloned().unwrap_or(Value::Null);
            let id = format!("00000000-0000-4000-8000-{:012}", number + 1);
            let dropped = plan == Plan::AcceptThenDrop;
            s.shots.push(Shot {
                id: id.clone(),
                number,
                plan,
                prefix: graph.pointer("/9/inputs/filename_prefix").and_then(Value::as_str).unwrap_or("").to_string(),
                width: graph.pointer("/5/inputs/width").and_then(Value::as_u64).unwrap_or(0) as u32,
                height: graph.pointer("/5/inputs/height").and_then(Value::as_u64).unwrap_or(0) as u32,
                graph,
            });
            if dropped { Reply::dropped() } else { Reply::json(200, json!({"prompt_id": id, "number": number, "node_errors": {}})) }
        }
        ("GET", "/queue") => {
            let late = s.late;
            let running: Vec<Value> = s.shots.iter().filter(|x| x.plan == Plan::Silent && !late).map(|x| json!([x.number, x.id, x.graph, {}, ["9"]])).collect();
            Reply::json(200, json!({"queue_running": running, "queue_pending": []}))
        }
        ("GET", "/history") => {
            let late = s.late;
            let map: serde_json::Map<String, Value> = s.shots.iter().filter(|x| x.plan != Plan::Silent || late).map(|x| (x.id.clone(), history_entry(x))).collect();
            Reply::json(200, Value::Object(map))
        }
        ("GET", "/view") => {
            let file = common::query_param(&request.path, "filename").unwrap_or_default();
            let Some(shot) = s.shots.iter().find(|x| !x.prefix.is_empty() && file.starts_with(&x.prefix)) else {
                return Reply::json(404, json!({"error": "arquivo desconhecido"}));
            };
            // Os bytes dependem da ordem do pedido, nunca da semente: pedidos diferentes dão imagens diferentes.
            let image = match shot.plan {
                Plan::SameAs(other) => other,
                _ => shot.number,
            };
            let png = common::test_png(shot.width, shot.height, image as u64 + 1);
            if shot.plan == Plan::Truncated { Reply::bytes("image/png", png[..png.len() * 6 / 10].to_vec()) } else { Reply::bytes("image/png", png) }
        }
        ("GET", path) if path.starts_with("/history/") => {
            let id = &path["/history/".len()..];
            let late = s.late;
            match s.shots.iter().find(|x| x.id == id) {
                Some(shot) if shot.plan != Plan::Silent || late => {
                    let mut map = serde_json::Map::new();
                    map.insert(shot.id.clone(), history_entry(shot));
                    Reply::json(200, Value::Object(map))
                }
                _ => Reply::json(200, json!({})),
            }
        }
        _ => Reply::json(404, json!({"error": "rota fora do contrato do adaptador"})),
    }
}

impl FakeComfy {
    fn start(checkpoints: &[&str], plans: &[Plan]) -> FakeComfy {
        let inner = Arc::new(Mutex::new(Inner { checkpoints: checkpoints.iter().map(|s| s.to_string()).collect(), plans: plans.to_vec(), ..Inner::default() }));
        let shared = inner.clone();
        FakeComfy { server: Server::start(move |request| handle(&shared, request)), inner }
    }

    fn base(&self) -> String {
        self.server.base.clone()
    }

    fn with<T>(&self, f: impl FnOnce(&mut Inner) -> T) -> T {
        f(&mut self.inner.lock().unwrap_or_else(|p| p.into_inner()))
    }

    fn count(&self, method: &str, route: &str) -> usize {
        self.with(|s| s.log.iter().filter(|(m, r)| m == method && r == route).count())
    }

    /// Consultas de estado por pedido: `GET /history/{id}`.
    fn polls(&self) -> usize {
        self.with(|s| s.log.iter().filter(|(m, r)| m == "GET" && r.starts_with("/history/")).count())
    }

    fn posts(&self) -> usize {
        self.count("POST", "/prompt")
    }

    fn views(&self) -> usize {
        self.count("GET", "/view")
    }

    /// Pedidos fora do conjunto que o adaptador pode usar. Cancelar nunca fala com o servidor:
    /// `POST /interrupt`, `POST /queue`, `POST /free` e qualquer `DELETE` aparecem aqui.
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

    fn post(&self, index: usize) -> Value {
        self.with(|s| s.posts[index].clone())
    }

    fn release_late_results(&self) {
        self.with(|s| s.late = true);
    }

    /// Pedidos recebidos, contados por rota (as consultas `/history/{id}` ficam agrupadas).
    fn requests(&self) -> Value {
        self.with(|s| {
            let mut counts = std::collections::BTreeMap::new();
            for (method, route) in &s.log {
                let route = if route.starts_with("/history/") { "/history/{id}" } else { route.as_str() };
                *counts.entry(format!("{method} {route}")).or_insert(0u32) += 1;
            }
            json!(counts)
        })
    }
}

// ───────────────────────── Auxiliares ─────────────────────────

const PROMPT: &str = "estilingue de nogueira com faixa de couro e pedra verde, vista frontal";
const NEGATIVE: &str = "texto, marca d'água";

fn connect(studio: &Studio, fake: &FakeComfy, model: Option<&str>) -> Value {
    studio.ok("configure_connector", json!({"kind": "comfyui", "selectionToken": null, "baseUrl": fake.base(), "model": model}))
}

fn generate_payload(project: &str, asset: &str, count: u32, parent: Option<&str>) -> Value {
    json!({"projectId": project, "assetId": asset, "prompt": PROMPT, "negative": NEGATIVE, "count": count, "seed": null, "width": 512, "height": 512, "parentConceptId": parent})
}

fn generate(studio: &Studio, project: &str, asset: &str, count: u32, parent: Option<&str>) -> Value {
    studio.ok("generate_concepts", generate_payload(project, asset, count, parent))
}

fn ids(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
}

fn concept<'a>(snap: &'a Value, id: &str) -> &'a Value {
    snap["concepts"].as_array().unwrap().iter().find(|c| c["id"] == id).expect("conceito no snapshot")
}

fn job<'a>(snap: &'a Value, id: &str) -> &'a Value {
    snap["jobs"].as_array().unwrap().iter().find(|j| j["id"] == id).expect("job no snapshot")
}

fn concept_work<'a>(snap: &'a Value, asset: &str) -> Option<&'a Value> {
    snap["works"].as_array().unwrap().iter().find(|w| w["kind"] == "concept" && w["assetId"] == asset)
}

fn manager_messages(snap: &Value, kind: &str) -> Vec<String> {
    snap["thread"]["messages"].as_array().unwrap().iter().filter(|m| m["author"] == "manager" && m["kind"] == kind).map(|m| m["text"].as_str().unwrap_or("").to_string()).collect()
}

fn is_prefix(text: &str) -> bool {
    text.strip_prefix("VultorStudio_").is_some_and(|hex| hex.len() == 32 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn concept_image_blobs(studio: &Studio, project: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM blobs WHERE project_id = ?1 AND kind = 'concept_image'", &[&project])
}

/// Bytes guardados de um blob, conferidos contra o próprio digest.
fn stored_bytes(studio: &Studio, project: &str, digest: &str) -> Vec<u8> {
    let bytes = std::fs::read(studio.blob_path(project, digest)).expect("blob no disco");
    assert_eq!(util::sha256_hex(&bytes), digest, "o arquivo guardado confere com o digest");
    bytes
}

const CONTROLLED: &str = "Servidor HTTP controlado pelo teste. Prova só o contrato do adaptador; os PNGs são bytes de teste, não arte gerada, e não contam para G02.";
const DRAWN: &str = "Referência desenhada pelo próprio teste e identificada no aplicativo como sem IA. Não é arte gerada.";

/// Retrato do cenário para a pasta de evidências: o estímulo, o que o servidor controlado recebeu e como o projeto ficou.
fn record(studio: &Studio, project: &str, folder: &str, name: &str, stimulus: &str, fake: Option<&FakeComfy>) {
    let snap = studio.snap(project);
    let list = |key: &str, row: &dyn Fn(&Value) -> Value| -> Vec<Value> { snap[key].as_array().unwrap().iter().map(row).collect() };
    Studio::evidence_json(
        folder,
        name,
        &json!({
            "aviso": if fake.is_some() { CONTROLLED } else { DRAWN },
            "estimulo": stimulus,
            "pedidosRecebidosPeloServidor": fake.map(FakeComfy::requests),
            "conceitos": list("concepts", &|c| json!({"estado": c["state"], "origem": c["originLabel"], "erro": c["error"], "imagemSha256": c["digest"]})),
            "fichas": list("sheets", &|f| json!({"revisao": f["revision"], "estado": f["state"], "pendencias": f["missing"]})),
            "jobs": list("jobs", &|j| json!({"etapa": j["kind"], "estado": j["status"], "erro": j["error"]["code"], "tentativa": j["attempt"]})),
            "trabalhos": list("works", &|w| json!({"tipo": w["kind"], "estado": w["state"], "motivo": w["blockReason"]})),
            "versoes": list("revisions", &|r| json!({"numero": r["version"], "estado": r["state"], "motivoDeObsoleta": r["staleReason"]})),
            "avisosDoGestor": snap["thread"]["messages"].as_array().unwrap().iter().filter(|m| m["author"] == "manager").map(|m| json!({"tipo": m["kind"], "texto": m["text"]})).collect::<Vec<_>>(),
        }),
    );
}

// ───────────────────────── G01 · contrato do adaptador ─────────────────────────

#[test]
fn g01_two_variants_follow_the_adapter_contract() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[]);
    let studio = Studio::new();
    let view = connect(&studio, &fake, None);
    assert_eq!(view["status"], "ok", "conector: {view}");
    assert_eq!(view["models"], json!([CHECKPOINT]));
    assert_eq!(view["selectedModel"], CHECKPOINT);
    assert_eq!(view["version"], FAKE_VERSION);

    let project = studio.project("Contrato do adaptador");
    let asset = new_asset(&studio, &project, "Estilingue do Bram", "slingshot");
    let made = generate(&studio, &project, &asset, 2, None);
    let concepts = ids(&made["conceptIds"]);
    let jobs = ids(&made["jobIds"]);
    assert_eq!((concepts.len(), jobs.len()), (2, 2));
    let snap = studio.snap(&project);
    assert!(concepts.iter().all(|c| concept(&snap, c)["state"] == "queued"));
    assert_eq!(concept_work(&snap, &asset).unwrap()["state"], "running");
    assert_eq!(fake.posts(), 0, "nada é enviado antes de a fila rodar");

    assert_eq!(studio.run(), 2);
    let snap = studio.snap(&project);
    let template: Value = serde_json::from_slice(&std::fs::read(common::resources().join("art").join("comfy.workflow.json")).unwrap()).unwrap();
    let mut digests = Vec::new();
    let mut seeds = Vec::new();
    let mut prefixes = Vec::new();
    let mut evidence = Vec::new();
    for (index, id) in concepts.iter().enumerate() {
        let c = concept(&snap, id);
        assert_eq!(c["state"], "ready", "variante {index}: {c}");
        assert_eq!(c["origin"], "comfyui");
        assert_eq!(c["variantIndex"], index);
        assert_eq!((c["width"].as_u64(), c["height"].as_u64()), (Some(512), Some(512)));
        assert!(c["error"].is_null());
        let digest = c["digest"].as_str().unwrap().to_string();
        let decoded = image::load_from_memory(&stored_bytes(&studio, &project, &digest)).expect("PNG decodificável");
        assert_eq!((decoded.width(), decoded.height()), (512, 512));
        let seed: u64 = c["seed"].as_str().unwrap().parse().expect("semente numérica");

        // O corpo enviado é o grafo embarcado com só os campos tipados trocados.
        let body = fake.post(index);
        let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        assert_eq!(keys, vec!["client_id", "prompt"]);
        assert!(body["client_id"].as_str().is_some_and(|s| !s.is_empty()));
        let graph = &body["prompt"];
        let prefix = graph["9"]["inputs"]["filename_prefix"].as_str().unwrap().to_string();
        assert!(is_prefix(&prefix), "prefixo interno: {prefix}");
        let mut expected = template.clone();
        expected["4"]["inputs"]["ckpt_name"] = json!(CHECKPOINT);
        expected["5"]["inputs"]["width"] = json!(512);
        expected["5"]["inputs"]["height"] = json!(512);
        expected["5"]["inputs"]["batch_size"] = json!(1);
        expected["6"]["inputs"]["text"] = c["promptEffective"].clone();
        expected["7"]["inputs"]["text"] = c["negative"].clone();
        expected["3"]["inputs"]["seed"] = json!(seed);
        expected["3"]["inputs"]["steps"] = json!(20);
        expected["3"]["inputs"]["cfg"] = json!(7.0);
        expected["3"]["inputs"]["sampler_name"] = json!("euler");
        expected["3"]["inputs"]["scheduler"] = json!("normal");
        expected["9"]["inputs"]["filename_prefix"] = json!(prefix);
        assert_eq!(graph, &expected, "grafo enviado na variante {index}");
        assert_eq!(graph["5"]["inputs"]["batch_size"], 1);
        assert!(c["promptEffective"].as_str().unwrap().starts_with(PROMPT));
        assert_eq!(c["promptOriginal"], PROMPT);
        assert!(c["negative"].as_str().unwrap().starts_with(NEGATIVE));

        // Proveniência: ID do pedido, parâmetros, hash do grafo e hash da imagem.
        let p = &c["provenance"];
        assert_eq!(p["promptId"], format!("00000000-0000-4000-8000-{:012}", index + 1));
        assert_eq!(p["graphSha256"], util::hash_json(graph));
        assert_eq!(p["imageSha256"], digest.as_str());
        assert_eq!(p["seed"], seed.to_string());
        assert_eq!(p["checkpoint"], CHECKPOINT);
        assert_eq!((p["width"].as_u64(), p["height"].as_u64(), p["steps"].as_u64()), (Some(512), Some(512), Some(20)));
        assert_eq!(p["cfg"].as_f64(), Some(7.0));
        assert_eq!((p["sampler"].as_str(), p["scheduler"].as_str()), (Some("euler"), Some("normal")));
        assert_eq!(p["provider"], "ComfyUI local");
        assert_eq!(p["version"], FAKE_VERSION);
        assert_eq!(p["cost"], "desconhecido");
        assert!(p["generatedAt"].is_string() && p["durationMs"].is_number());
        assert_eq!(job(&snap, &jobs[index])["status"], "succeeded");
        evidence.push(json!({"variante": index, "sementeEnviada": seed, "prefixo": prefix, "proveniencia": p, "corpoDoPost": body}));
        digests.push(digest);
        seeds.push(seed);
        prefixes.push(prefix);
    }
    assert_ne!(digests[0], digests[1], "imagens distintas");
    assert_ne!(seeds[0], seeds[1], "sementes diferentes");
    assert_ne!(prefixes[0], prefixes[1], "um prefixo por pedido");

    // Um POST e uma coleta por variante; nenhuma rota fora do contrato.
    assert_eq!((fake.posts(), fake.views()), (2, 2));
    assert_eq!(fake.count("GET", "/object_info"), 2, "uma sondagem ao configurar e uma ao gerar");
    assert!(fake.polls() >= 2);
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());

    // O Gestor avisa uma vez pelo lote e o trabalho de arte espera a escolha do diretor.
    let status = manager_messages(&snap, "status");
    assert_eq!(status.iter().filter(|t| t.contains("@Iris terminou as 2 opções")).count(), 1, "mensagens: {status:?}");
    assert_eq!(concept_work(&snap, &asset).unwrap()["state"], "in_review");
    Studio::evidence_json(
        "g01",
        "contrato-duas-variantes.json",
        &json!({
            "aviso": "Servidor HTTP controlado pelo teste. Prova só o contrato do adaptador; os PNGs são bytes de teste, não arte gerada, e não contam para G02.",
            "pedidos": {"POST /prompt": fake.posts(), "GET /view": fake.views(), "GET /history/{id}": fake.polls(), "GET /object_info": fake.count("GET", "/object_info"), "foraDoContrato": fake.foreign().len()},
            "variantes": evidence,
        }),
    );
}

fn wait_until(what: &str, seconds: u64, ready: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while !ready() {
        assert!(Instant::now() < deadline, "tempo esgotado esperando: {what}");
        std::thread::sleep(Duration::from_millis(15));
    }
}

fn error_code(view: &Value) -> &str {
    view["error"]["code"].as_str().unwrap_or("")
}

fn error_message(view: &Value) -> &str {
    view["error"]["message"].as_str().unwrap_or("")
}

#[test]
fn g01_checkpoint_missing_or_ambiguous_blocks_without_job() {
    // Servidor sem nenhum checkpoint: o conector acusa o problema e gerar é recusado antes de qualquer job.
    let empty = FakeComfy::start(&[], &[]);
    let studio = Studio::new();
    let view = connect(&studio, &empty, None);
    assert_eq!(view["status"], "error", "conector: {view}");
    assert!(view["problem"].as_str().unwrap().contains("nenhum checkpoint"));
    assert!(view["solution"].as_str().unwrap().contains("não baixa pesos"));
    let project = studio.project("Sem checkpoint");
    let asset = new_asset(&studio, &project, "Estilingue sem modelo", "slingshot");
    let refused = studio.err("generate_concepts", generate_payload(&project, &asset, 2, None));
    assert_eq!(refused.code, "checkpoint_missing");
    let snap = studio.snap(&project);
    assert_eq!(snap["jobs"], json!([]));
    assert_eq!(snap["concepts"], json!([]));
    let work = concept_work(&snap, &asset).expect("trabalho de arte com o impedimento");
    assert_eq!(work["state"], "blocked");
    assert!(work["blockReason"].as_str().unwrap().contains("nenhum checkpoint instalado"), "motivo: {}", work["blockReason"]);
    assert_eq!((empty.posts(), studio.run()), (0, 0));

    record(&studio, &project, "g01", "sem-checkpoint.json", "O servidor não lista nenhum checkpoint.", Some(&empty));

    // Vários checkpoints e nenhum escolhido: o app não adivinha.
    let several = FakeComfy::start(&["a-sd15.safetensors", "b-sd15.safetensors"], &[]);
    let view = connect(&studio, &several, None);
    assert_eq!(view["status"], "ok");
    assert!(view["selectedModel"].is_null(), "nenhum modelo presumido: {view}");
    assert!(view["problem"].as_str().unwrap().contains("nenhum foi escolhido"));
    let other = new_asset(&studio, &project, "Estilingue com dois modelos", "slingshot");
    let refused = studio.err("generate_concepts", generate_payload(&project, &other, 2, None));
    assert_eq!(refused.code, "checkpoint_required");
    assert!(refused.message.contains("2 checkpoints"));
    let snap = studio.snap(&project);
    assert_eq!(concept_work(&snap, &other).unwrap()["state"], "blocked");
    assert!(concept_work(&snap, &other).unwrap()["blockReason"].as_str().unwrap().contains("nenhum foi escolhido"));
    assert_eq!(snap["jobs"], json!([]));

    record(&studio, &project, "g01", "varios-checkpoints-sem-escolha.json", "O servidor lista dois checkpoints e nenhum foi escolhido em Conectores.", Some(&several));

    // Escolha que não está instalada nunca vira outro modelo.
    connect(&studio, &several, Some("ausente.safetensors"));
    let refused = studio.err("generate_concepts", generate_payload(&project, &other, 2, None));
    assert_eq!(refused.code, "checkpoint_missing");
    assert!(refused.message.contains("ausente.safetensors"));
    assert_eq!(several.posts(), 0);
    assert_eq!(studio.snap(&project)["jobs"], json!([]));

    // Com a escolha feita em Conectores, o pedido segue com exatamente esse checkpoint.
    let view = connect(&studio, &several, Some("b-sd15.safetensors"));
    assert_eq!(view["selectedModel"], "b-sd15.safetensors");
    assert!(view["problem"].is_null());
    let made = generate(&studio, &project, &other, 1, None);
    assert_eq!(concept_work(&studio.snap(&project), &other).unwrap()["state"], "running");
    assert_eq!(studio.run(), 1);
    assert_eq!(several.post(0)["prompt"]["4"]["inputs"]["ckpt_name"], "b-sd15.safetensors");
    let snap = studio.snap(&project);
    let ready = concept(&snap, &ids(&made["conceptIds"])[0]);
    assert_eq!((ready["state"].as_str(), ready["provenance"]["checkpoint"].as_str()), (Some("ready"), Some("b-sd15.safetensors")));
    let work = concept_work(&snap, &other).unwrap();
    assert_eq!(work["state"], "in_review");
    assert!(work["blockReason"].is_null());
}

#[test]
fn g01_http_4xx_with_node_errors_fails_readably_and_is_not_resent() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Reject]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Pedido recusado");
    let asset = new_asset(&studio, &project, "Estilingue recusado", "slingshot");
    let made = generate(&studio, &project, &asset, 1, None);
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    let c = concept(&snap, &ids(&made["conceptIds"])[0]);
    assert_eq!(c["state"], "failed");
    assert_eq!(error_code(c), "comfy_rejected");
    let message = error_message(c);
    for part in ["HTTP 400", "Prompt outputs failed validation", "nó 4 CheckpointLoaderSimple", "Value not in list"] {
        assert!(message.contains(part), "mensagem legível com “{part}”: {message}");
    }
    assert!(c["digest"].is_null());
    assert_eq!(job(&snap, &ids(&made["jobIds"])[0])["status"], "failed");
    // Um único POST; nada é consultado, coletado nem reenviado.
    assert_eq!((fake.posts(), fake.polls(), fake.views()), (1, 0, 0));
    assert_eq!(studio.run(), 0);
    assert_eq!(fake.posts(), 1);
    assert_eq!(concept_image_blobs(&studio, &project), 0);
    let work = concept_work(&snap, &asset).unwrap();
    assert_eq!(work["state"], "failed");
    assert!(work["blockReason"].as_str().unwrap().starts_with("Nenhuma imagem ficou pronta."));
    let errors = manager_messages(&snap, "error");
    assert_eq!(errors.len(), 1, "um aviso do Gestor: {errors:?}");
    assert!(errors[0].contains("HTTP 400") && errors[0].contains("importar uma referência"));
    assert!(errors[0].starts_with("A imagem de “Estilingue recusado” não ficou pronta: "), "pedido de uma imagem só, aviso no singular: {}", errors[0]);
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    record(&studio, &project, "g01", "http-400-com-node-errors.json", "POST /prompt responde 400 com node_errors.", Some(&fake));
}

#[test]
fn g01_missing_history_times_out_and_late_result_is_ignored() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Silent]);
    let studio = Studio::with_env(|env| env.comfy_timeout_s = 1);
    connect(&studio, &fake, None);
    let project = studio.project("Tempo excedido");
    let asset = new_asset(&studio, &project, "Estilingue sem histórico", "slingshot");
    let made = generate(&studio, &project, &asset, 1, None);
    let started = Instant::now();
    assert_eq!(studio.run(), 1);
    let waited = started.elapsed();
    assert!(waited >= Duration::from_secs(1) && waited < Duration::from_secs(4), "espera de {waited:?} para o limite configurado de 1 s");
    let id = ids(&made["conceptIds"])[0].clone();
    let snap = studio.snap(&project);
    let c = concept(&snap, &id);
    assert_eq!(c["state"], "failed");
    assert_eq!(error_code(c), "comfy_timeout");
    assert!(error_message(c).contains("1 s") && error_message(c).contains("o resultado tardio não será usado"), "mensagem: {}", error_message(c));
    assert_eq!(c["error"]["retryable"], true);
    assert!(fake.polls() >= 5, "consultou o histórico até o limite: {}", fake.polls());
    assert_eq!((fake.posts(), fake.views()), (1, 0));

    // O servidor termina depois do prazo: o app não consulta, não coleta e não muda o conceito.
    fake.release_late_results();
    let polls = fake.polls();
    assert_eq!(studio.run(), 0);
    let studio = studio.restart();
    assert_eq!(studio.run(), 0);
    let c = concept(&studio.snap(&project), &id).clone();
    assert_eq!(c["state"], "failed");
    assert!(c["digest"].is_null());
    assert_eq!((fake.posts(), fake.views(), fake.polls()), (1, 0, polls));
    assert_eq!(concept_image_blobs(&studio, &project), 0);
    record(&studio, &project, "g01", "sem-historico-tempo-excedido.json", "O histórico nunca traz o pedido dentro do limite de 1 s; o servidor só termina depois do prazo.", Some(&fake));
}

#[test]
fn g01_truncated_png_is_rejected_and_nothing_is_stored() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Truncated]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("PNG truncado");
    let asset = new_asset(&studio, &project, "Estilingue cortado", "slingshot");
    let made = generate(&studio, &project, &asset, 1, None);
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    let c = concept(&snap, &ids(&made["conceptIds"])[0]);
    assert_eq!(c["state"], "failed");
    assert_eq!(error_code(c), "image_invalid");
    assert!(error_message(c).contains("truncado ou corrompido"), "mensagem: {}", error_message(c));
    assert!(c["digest"].is_null() && c["width"].is_null());
    assert_eq!(concept_image_blobs(&studio, &project), 0, "nenhum byte do PNG cortado vira imagem de conceito");
    assert!(Studio::asset(&snap, &asset)["thumbDigest"].is_null());
    assert_eq!((fake.posts(), fake.views()), (1, 1));
    record(&studio, &project, "g01", "png-truncado.json", "GET /view entrega um PNG cortado.", Some(&fake));
}

#[test]
fn g01_error_in_one_variant_keeps_the_good_one_and_retry_resends_only_it() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Ok, Plan::ExecError, Plan::Ok]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Uma de duas");
    let asset = new_asset(&studio, &project, "Estilingue parcial", "slingshot");
    let made = generate(&studio, &project, &asset, 2, None);
    let (concepts, jobs) = (ids(&made["conceptIds"]), ids(&made["jobIds"]));
    assert_eq!(studio.run(), 2);
    let snap = studio.snap(&project);
    let good = concept(&snap, &concepts[0]).clone();
    let bad = concept(&snap, &concepts[1]).clone();
    assert_eq!(good["state"], "ready");
    assert_eq!(bad["state"], "failed");
    assert_eq!(error_code(&bad), "comfy_exec_error");
    assert!(error_message(&bad).contains("nó 3 KSampler") && error_message(&bad).contains("memória de vídeo insuficiente"), "mensagem: {}", error_message(&bad));
    let good_digest = good["digest"].as_str().unwrap().to_string();
    let good_bytes = stored_bytes(&studio, &project, &good_digest);
    assert_eq!((fake.posts(), fake.views()), (2, 1));
    assert_eq!(concept_work(&snap, &asset).unwrap()["state"], "in_review");
    // Um aviso por lote, dizendo o que ficou pronto e o que falhou.
    let partial = |snap: &Value| manager_messages(snap, "status").iter().filter(|t| t.contains("com 1 de 2 opções")).count();
    let complete = |snap: &Value| manager_messages(snap, "status").iter().filter(|t| t.contains("terminou as 2 opções")).count();
    assert_eq!((partial(&snap), complete(&snap), manager_messages(&snap, "error").len()), (1, 0, 0));

    // A variante íntegra pode ser escolhida e marcada enquanto a outra está falha.
    let frame = (good["width"].as_u64().unwrap() as u32, good["height"].as_u64().unwrap() as u32);
    let blank = sheet_payload(&SheetSpec { frame, points: Vec::new(), height_mm: None, materials: Vec::new(), rights: "", slingshot: true });
    let chosen = draft_sheet(&studio, &project, &asset, &concepts[0], &blank);
    assert_eq!((chosen["state"].as_str(), chosen["conceptId"].as_str(), chosen["imageDigest"].as_str()), (Some("draft"), Some(concepts[0].as_str()), Some(good_digest.as_str())));
    let unready = studio.err("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": concepts[1], "sheetId": null, "expectedRevision": 0, "payload": blank}));
    assert_eq!(unready.code, "concept_not_ready");

    // Repetir só a que falhou: job novo, prefixo novo, um POST a mais.
    let finished = studio.err("retry_job", json!({"projectId": project, "jobId": jobs[0]}));
    assert_eq!(finished.code, "job_not_retryable");
    let retried = studio.ok("retry_job", json!({"projectId": project, "jobId": jobs[1]}));
    let new_job = retried["jobId"].as_str().unwrap().to_string();
    assert!(!jobs.contains(&new_job));
    let snap = studio.snap(&project);
    assert_eq!(concept(&snap, &concepts[1])["state"], "queued");
    assert_eq!(concept(&snap, &concepts[1])["jobId"], new_job.as_str());
    assert_eq!(job(&snap, &new_job)["attempt"], 2);
    assert_eq!(fake.posts(), 2, "repetir só enfileira; o envio acontece na fila");
    let again = studio.err("retry_job", json!({"projectId": project, "jobId": jobs[1]}));
    assert_eq!(again.code, "job_not_retryable");
    assert_eq!(studio.run(), 1);
    assert_eq!((fake.posts(), fake.views()), (3, 2), "um POST e uma coleta a mais, só da variante repetida");
    let (first, failed, repeated) = (fake.post(0), fake.post(1), fake.post(2));
    let prefix = |body: &Value| body["prompt"]["9"]["inputs"]["filename_prefix"].as_str().unwrap().to_string();
    assert!(is_prefix(&prefix(&repeated)));
    assert_ne!(prefix(&repeated), prefix(&failed));
    assert_ne!(prefix(&repeated), prefix(&first));
    assert_eq!(repeated["prompt"]["3"]["inputs"]["seed"], failed["prompt"]["3"]["inputs"]["seed"], "mesma semente: a falha não foi de imagem repetida");

    let snap = studio.snap(&project);
    assert_eq!(concept(&snap, &concepts[0]), &good, "a variante íntegra não foi regenerada nem tocada");
    assert_eq!(stored_bytes(&studio, &project, &good_digest), good_bytes);
    let fixed = concept(&snap, &concepts[1]);
    assert_eq!(fixed["state"], "ready");
    assert!(fixed["error"].is_null());
    assert_ne!(fixed["digest"], good["digest"]);
    assert_eq!(fixed["provenance"]["promptId"], "00000000-0000-4000-8000-000000000003");
    assert_eq!((partial(&snap), complete(&snap)), (1, 1), "um aviso por estado final do lote");
    assert_eq!(snap["concepts"].as_array().unwrap().len(), 2);
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    record(&studio, &project, "g01", "erro-em-uma-de-duas-variantes.json", "A segunda de duas variantes falha na execução; depois só ela é repetida.", Some(&fake));
}

#[test]
fn g01_duplicate_bytes_fail_the_second_variant() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Ok, Plan::SameAs(0), Plan::Ok]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Imagem repetida");
    let asset = new_asset(&studio, &project, "Estilingue repetido", "slingshot");
    let made = generate(&studio, &project, &asset, 2, None);
    let (concepts, jobs) = (ids(&made["conceptIds"]), ids(&made["jobIds"]));
    assert_eq!(studio.run(), 2);
    let snap = studio.snap(&project);
    let good = concept(&snap, &concepts[0]).clone();
    let duplicate = concept(&snap, &concepts[1]).clone();
    assert_eq!(good["state"], "ready");
    assert_eq!(duplicate["state"], "failed");
    assert_eq!(error_code(&duplicate), "duplicate_output");
    assert!(duplicate["digest"].is_null());
    assert_eq!(concept_image_blobs(&studio, &project), 1, "os bytes repetidos não viram uma segunda imagem");
    stored_bytes(&studio, &project, good["digest"].as_str().unwrap());

    // Repetir troca a semente e o prefixo; a variante íntegra continua igual.
    studio.ok("retry_job", json!({"projectId": project, "jobId": jobs[1]}));
    assert_eq!(studio.run(), 1);
    assert_eq!(fake.posts(), 3);
    let (failed, repeated) = (fake.post(1), fake.post(2));
    assert_ne!(repeated["prompt"]["3"]["inputs"]["seed"], failed["prompt"]["3"]["inputs"]["seed"]);
    assert_ne!(repeated["prompt"]["9"]["inputs"]["filename_prefix"], failed["prompt"]["9"]["inputs"]["filename_prefix"]);
    let snap = studio.snap(&project);
    let fixed = concept(&snap, &concepts[1]);
    assert_eq!(fixed["state"], "ready");
    assert_eq!(fixed["seed"].as_str().unwrap().parse::<u64>().ok(), repeated["prompt"]["3"]["inputs"]["seed"].as_u64());
    assert_ne!(fixed["digest"], good["digest"]);
    assert_eq!(concept(&snap, &concepts[0]), &good);
    assert_eq!(concept_image_blobs(&studio, &project), 2);
    record(&studio, &project, "g01", "bytes-duplicados.json", "O servidor devolve para a segunda variante os mesmos bytes da primeira; depois só ela é repetida.", Some(&fake));
}

#[test]
fn g01_cancel_while_polling_is_local_only() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::Silent]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Cancelamento");
    let asset = new_asset(&studio, &project, "Estilingue cancelado", "slingshot");
    let made = generate(&studio, &project, &asset, 1, None);
    let (concept_id, job_id) = (ids(&made["conceptIds"])[0].clone(), ids(&made["jobIds"])[0].clone());
    let queue = {
        let core = studio.core.clone();
        std::thread::spawn(move || core.run_until_idle())
    };
    wait_until("primeira consulta ao histórico", 20, || fake.polls() >= 1);
    let answer = studio.ok("cancel_job", json!({"projectId": project, "jobId": job_id}));
    assert_eq!(answer, json!({"status": "running", "remoteMayFinish": true}));
    assert_eq!(queue.join().expect("fila"), 1);
    let snap = studio.snap(&project);
    assert_eq!(job(&snap, &job_id)["status"], "cancelled");
    let c = concept(&snap, &concept_id);
    assert_eq!(c["state"], "cancelled");
    assert_eq!(error_code(c), "job_cancelled");
    // Cancelar é local: nenhum POST /interrupt, nenhuma remoção na fila do servidor, nenhum reenvio.
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    assert_eq!((fake.posts(), fake.views(), fake.count("GET", "/queue")), (1, 0, 0));
    assert!(manager_messages(&snap, "status").is_empty() && manager_messages(&snap, "error").is_empty(), "o diretor parou tudo: nada a anunciar");
    // Regressão: parar tudo é decisão do diretor. O trabalho de arte fica cancelado, não em falha técnica.
    let work = concept_work(&snap, &asset).unwrap();
    assert_eq!(work["state"], "cancelled", "trabalho de arte depois de parar tudo: {work}");
    assert_eq!(work["blockReason"], "Você parou a geração. Nenhuma imagem ficou pronta.");

    // O servidor conclui depois: o resultado tardio não é usado.
    fake.release_late_results();
    let polls = fake.polls();
    assert_eq!(studio.run(), 0);
    let snap = studio.snap(&project);
    assert_eq!(concept(&snap, &concept_id)["state"], "cancelled");
    assert_eq!((fake.views(), fake.polls(), concept_image_blobs(&studio, &project)), (0, polls, 0));
    let finished = studio.err("cancel_job", json!({"projectId": project, "jobId": job_id}));
    assert_eq!(finished.code, "job_finished");

    // Na fila, antes de qualquer envio, cancelar encerra na hora e nada chega ao servidor.
    let waiting = generate(&studio, &project, &asset, 1, None);
    let answer = studio.ok("cancel_job", json!({"projectId": project, "jobId": ids(&waiting["jobIds"])[0]}));
    assert_eq!(answer, json!({"status": "cancelled", "remoteMayFinish": false}));
    assert_eq!(studio.run(), 0);
    assert_eq!(fake.posts(), 1);
    assert_eq!(concept(&studio.snap(&project), &ids(&waiting["conceptIds"])[0])["state"], "cancelled");
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    record(&studio, &project, "g01", "cancelamento-durante-a-consulta.json", "O diretor cancela enquanto o aplicativo consulta o histórico.", Some(&fake));
}

#[test]
fn g01_same_request_id_submits_one_batch() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Envio duplo");
    let asset = new_asset(&studio, &project, "Estilingue de um lote só", "slingshot");
    let mut payload = generate_payload(&project, &asset, 2, None);
    payload["requestId"] = json!(util::new_id());
    let first = studio.ok("generate_concepts", payload.clone());
    let second = studio.ok("generate_concepts", payload.clone());
    assert_eq!(first, second, "o segundo clique devolve o mesmo lote");
    let batches: i64 = studio.query("SELECT COUNT(*) FROM concept_batches WHERE project_id = ?1", &[&project]);
    let jobs: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND kind = 'concept'", &[&project]);
    assert_eq!((batches, jobs, studio.snap(&project)["concepts"].as_array().unwrap().len()), (1, 2, 2));
    assert_eq!(studio.run(), 2);
    let third = studio.ok("generate_concepts", payload.clone());
    assert_eq!(first, third);
    assert_eq!(studio.run(), 0);
    assert_eq!((fake.posts(), fake.views()), (2, 2), "dois POSTs para duas variantes, sem duplicar");
    // O mesmo identificador com outro conteúdo é conflito, não um segundo lote.
    payload["count"] = json!(1);
    assert_eq!(studio.err("generate_concepts", payload).code, "request_conflict");
    let batches: i64 = studio.query("SELECT COUNT(*) FROM concept_batches WHERE project_id = ?1", &[&project]);
    assert_eq!((batches, fake.posts()), (1, 2));
    record(&studio, &project, "g01", "mesmo-request-id.json", "generate_concepts chamado duas vezes com o mesmo requestId; depois com o mesmo requestId e outro conteúdo.", Some(&fake));
}

#[test]
fn g01_uncertain_submit_is_reconciled_by_prefix_and_never_resent() {
    // O servidor recebe o pedido e a conexão cai antes da resposta: o app localiza pelo prefixo e segue.
    let fake = FakeComfy::start(&[CHECKPOINT], &[Plan::AcceptThenDrop, Plan::ServerError, Plan::Ok]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Envio incerto");
    let asset = new_asset(&studio, &project, "Estilingue de envio incerto", "slingshot");
    let made = generate(&studio, &project, &asset, 1, None);
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    let c = concept(&snap, &ids(&made["conceptIds"])[0]);
    assert_eq!(c["state"], "ready", "conceito: {c}");
    assert_eq!(c["provenance"]["promptId"], "00000000-0000-4000-8000-000000000001");
    assert_eq!((fake.posts(), fake.views()), (1, 1), "o pedido aceito não foi reenviado");
    assert!(fake.count("GET", "/queue") >= 1 && fake.count("GET", "/history") >= 1, "reconciliação pela fila e pelo histórico");

    // Erro 5xx e nenhum sinal do pedido no servidor: fica incerto, nada é reenviado sozinho.
    let made = generate(&studio, &project, &asset, 1, None);
    let (concept_id, job_id) = (ids(&made["conceptIds"])[0].clone(), ids(&made["jobIds"])[0].clone());
    assert_eq!(studio.run(), 1);
    let snap = studio.snap(&project);
    assert_eq!(concept(&snap, &concept_id)["state"], "interrupted");
    assert_eq!(error_code(concept(&snap, &concept_id)), "submit_uncertain");
    assert!(error_message(concept(&snap, &concept_id)).contains("Nada foi reenviado"));
    assert_eq!(job(&snap, &job_id)["status"], "interrupted");
    assert_eq!(fake.posts(), 2);
    assert_eq!(studio.run(), 0);
    assert_eq!(fake.posts(), 2);
    // Só a ação explícita do diretor repete o envio.
    studio.ok("retry_job", json!({"projectId": project, "jobId": job_id}));
    assert_eq!(studio.run(), 1);
    assert_eq!(fake.posts(), 3);
    assert_eq!(concept(&studio.snap(&project), &concept_id)["state"], "ready");
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    record(&studio, &project, "g01", "envio-incerto-reconciliado.json", "A resposta do POST /prompt se perde depois de o servidor aceitar o pedido; outro POST recebe 500.", Some(&fake));
}

// ───────────────────────── G03 · marcação, aprovação e passagem para Atlas ─────────────────────────

/// O que a tela faz ao marcar: a imagem aparece ampliada por `zoom` e deslocada por `pan`; o clique chega
/// em coordenadas de tela e volta ao quadro intrínseco antes de gravar. A conta real da tela é coberta
/// pelos testes de UI; aqui ela só produz valores não redondos para provar a persistência.
struct Viewport {
    zoom: f64,
    pan: [f64; 2],
}

impl Viewport {
    fn to_screen(&self, px: [f64; 2]) -> [f64; 2] {
        [px[0] * self.zoom + self.pan[0], px[1] * self.zoom + self.pan[1]]
    }
    fn to_normalized(&self, screen: [f64; 2], size: (u32, u32)) -> [f64; 2] {
        [(screen[0] - self.pan[0]) / self.zoom / size.0 as f64, (screen[1] - self.pan[1]) / self.zoom / size.1 as f64]
    }
    fn click(&self, px: [f64; 2], size: (u32, u32)) -> [f64; 2] {
        self.to_normalized(self.to_screen(px), size)
    }
}

const VIEWPORTS: [Viewport; 6] = [
    Viewport { zoom: 1.0, pan: [0.0, 0.0] },
    Viewport { zoom: 2.35, pan: [-417.6, -233.9] },
    Viewport { zoom: 3.7, pan: [-311.25, 96.4] },
    Viewport { zoom: 0.62, pan: [148.3, 57.75] },
    Viewport { zoom: 5.15, pan: [-1290.8, -2051.3] },
    Viewport { zoom: 1.618, pan: [-73.4, -402.6] },
];

/// Pontos escolhidos sobre a imagem original, em pixels intrínsecos, com frações de pixel.
fn pixel_targets(size: (u32, u32)) -> Vec<(&'static str, [f64; 2])> {
    let (w, h) = (size.0 as f64, size.1 as f64);
    vec![
        ("top", [0.5 * w + 0.37, 0.1 * h + 0.61]),
        ("bottom", [0.5 * w - 0.42, 0.9 * h - 0.23]),
        ("leftTip", [0.245 * w + 0.18, 0.15 * h + 0.74]),
        ("rightTip", [0.755 * w - 0.66, 0.15 * h + 0.29]),
        ("fork", [0.5 * w + 0.11, 0.55 * h - 0.48]),
        ("grip", [0.5 * w - 0.07, 0.7 * h + 0.83]),
    ]
}

fn size_of(concept: &Value) -> (u32, u32) {
    (concept["width"].as_u64().unwrap() as u32, concept["height"].as_u64().unwrap() as u32)
}

fn pair(value: &Value) -> [f64; 2] {
    [value[0].as_f64().unwrap(), value[1].as_f64().unwrap()]
}

/// Amostra do conta-gotas: material, posição normalizada e cor lida da imagem guardada.
type Sample = (&'static str, [f64; 2], [u8; 3]);

/// Ficha completa marcada sobre o conceito, como o diretor faria com zoom, deslocamento e conta-gotas.
/// Devolve o payload e as amostras usadas.
fn marked_payload(studio: &Studio, project: &str, concept: &Value, rights: &str) -> (Value, Vec<Sample>) {
    let size = size_of(concept);
    let pixels = image::load_from_memory(&stored_bytes(studio, project, concept["digest"].as_str().unwrap())).unwrap().to_rgb8();
    assert_eq!((pixels.width(), pixels.height()), size, "o conceito registra o tamanho intrínseco da imagem");
    let points: Vec<(&str, [f64; 2])> = pixel_targets(size).into_iter().zip(VIEWPORTS.iter()).map(|((key, px), view)| (key, view.click(px, size))).collect();
    let dropper = Viewport { zoom: 4.2, pan: [-903.3, -1288.1] };
    let mut samples = Vec::new();
    for (key, spot) in artkit::sample_spots(0.245) {
        let at = dropper.click([spot[0] * size.0 as f64 + 0.31, spot[1] * size.1 as f64 - 0.27], size);
        let color = pixels.get_pixel((at[0] * size.0 as f64).floor() as u32, (at[1] * size.1 as f64).floor() as u32).0;
        samples.push((key, at, color));
    }
    let materials = samples.iter().map(|(key, at, color)| (*key, artkit::hex(*color), "amostra", Some(*at))).collect();
    (sheet_payload(&SheetSpec { frame: size, points, height_mm: Some(160.0), materials, rights, slingshot: true }), samples)
}

#[test]
fn g03_markup_survives_zoom_pan_and_reopen_within_one_pixel() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Marcação");
    // Uma imagem importada, não quadrada, e uma vinda do servidor controlado (bytes de teste, não arte).
    let imported_asset = new_asset(&studio, &project, "Estilingue importado", "slingshot");
    let imported = import_png(&studio, &project, &imported_asset, "referencia-desenhada.png", &schematic_png(640, 832, 0.245, 0.755, LEATHER, 1));
    assert_eq!((imported["origin"].as_str(), size_of(&imported)), (Some("import"), (640, 832)));
    let served_asset = new_asset(&studio, &project, "Estilingue do servidor controlado", "slingshot");
    let made = generate(&studio, &project, &served_asset, 1, None);
    assert_eq!(studio.run(), 1);
    let served = concept(&studio.snap(&project), &ids(&made["conceptIds"])[0]).clone();
    assert_eq!((served["state"].as_str(), size_of(&served)), (Some("ready"), (512, 512)));

    let mut sheets = Vec::new();
    for (asset, c) in [(&imported_asset, &imported), (&served_asset, &served)] {
        let size = size_of(c);
        let (full, samples) = marked_payload(&studio, &project, c, "Desenho esquemático de teste, sem IA. Uso só neste projeto descartável.");
        // Primeiro só os pontos; depois amostras e altura, com controle de revisão.
        let mut partial = full.clone();
        partial["heightMm"] = Value::Null;
        partial["materials"] = json!({});
        let draft = draft_sheet(&studio, &project, asset, c["id"].as_str().unwrap(), &partial);
        assert_eq!((draft["state"].as_str(), draft["revision"].as_i64(), draft["lockVersion"].as_i64()), (Some("draft"), Some(1), Some(0)));
        assert_eq!(draft["payload"]["annotationFrame"], json!({"width": size.0, "height": size.1}));
        assert!(draft["derived"].is_null(), "sem altura não há medida derivada");
        let codes: Vec<&str> = draft["missing"].as_array().unwrap().iter().map(|m| m["code"].as_str().unwrap()).collect();
        assert_eq!(codes.iter().filter(|c| **c == "material_missing").count(), 5);
        assert!(codes.contains(&"height_missing") && !codes.contains(&"point_missing"), "pendências: {codes:?}");

        // O quadro de anotação é o da imagem intrínseca; o tamanho ampliado da tela é recusado.
        let mut zoomed = full.clone();
        zoomed["annotationFrame"] = json!({"width": (size.0 as f64 * 2.35) as u32, "height": (size.1 as f64 * 2.35) as u32});
        let refused = studio.err("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": c["id"], "sheetId": draft["id"], "expectedRevision": 0, "payload": zoomed}));
        assert_eq!(refused.code, "invalid_input");
        assert!(refused.message.contains("dimensões reais da imagem"));

        let saved = studio.ok("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": c["id"], "sheetId": draft["id"], "expectedRevision": 0, "payload": full}));
        assert_eq!((saved["lockVersion"].as_i64(), saved["missing"].as_array().unwrap().len()), (Some(1), 0));
        // Gravação com a revisão antiga não passa por cima da mais nova.
        let mut stale = full.clone();
        stale["heightMm"] = json!(211.0);
        let conflict = studio.err("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": c["id"], "sheetId": draft["id"], "expectedRevision": 0, "payload": stale}));
        assert_eq!(conflict.code, "conflict");
        sheets.push((asset.clone(), c.clone(), saved["id"].as_str().unwrap().to_string(), samples));
    }

    // Reabrir: cada ponto volta ao pixel original da imagem guardada.
    let studio = studio.restart();
    let snap = studio.snap(&project);
    let mut evidence = Vec::new();
    for (_, c, sheet_id, samples) in &sheets {
        let size = size_of(c);
        let stored = image::load_from_memory(&stored_bytes(&studio, &project, c["digest"].as_str().unwrap())).unwrap().to_rgb8();
        let view = sheet_of(&snap, sheet_id);
        assert_eq!((view["state"].as_str(), view["lockVersion"].as_i64(), view["payload"]["heightMm"].as_f64()), (Some("draft"), Some(1), Some(160.0)));
        assert_eq!(view["payload"]["annotationFrame"], json!({"width": stored.width(), "height": stored.height()}), "quadro igual à imagem intrínseca");
        assert_eq!(view["imageDigest"], c["digest"]);
        let mut worst: f64 = 0.0;
        for (key, target) in pixel_targets(size) {
            let p = pair(&view["payload"]["points"][key]);
            let back = [p[0] * size.0 as f64, p[1] * size.1 as f64];
            let error = ((back[0] - target[0]).powi(2) + (back[1] - target[1]).powi(2)).sqrt();
            assert!(error <= 1.0, "ponto {key} deslocou {error} px");
            worst = worst.max(error);
        }
        assert!(worst < 1e-6, "sem arredondamento na gravação: {worst} px");
        for (key, at, color) in samples {
            let m = &view["payload"]["materials"][*key];
            let kept = pair(&m["at"]);
            assert!(((kept[0] - at[0]) * size.0 as f64).abs() < 1e-6 && ((kept[1] - at[1]) * size.1 as f64).abs() < 1e-6);
            let pixel = stored.get_pixel((kept[0] * size.0 as f64).floor() as u32, (kept[1] * size.1 as f64).floor() as u32).0;
            assert_eq!((m["color"].as_str(), m["source"].as_str()), (Some(artkit::hex(pixel).as_str()), Some("amostra")), "amostra de {key}");
            assert_eq!(pixel, *color);
        }
        // Medidas derivadas dos pontos reabertos, em pixels intrínsecos.
        let t = pixel_targets(size);
        let mm_per_px = 160.0 / (t[1].1[1] - t[0].1[1]);
        assert!((view["derived"]["mmPerPx"].as_f64().unwrap() - mm_per_px).abs() < 1e-9);
        assert!((view["derived"]["spanMm"].as_f64().unwrap() - (t[3].1[0] - t[2].1[0]) * mm_per_px).abs() < 1e-6);
        evidence.push(json!({"origem": c["origin"], "rotuloDeOrigem": c["originLabel"], "imagem": {"largura": size.0, "altura": size.1, "sha256": c["digest"]}, "erroMaximoPx": worst, "limitePx": 1.0, "pontosGravados": view["payload"]["points"], "amostras": view["payload"]["materials"], "derivado": view["derived"]}));
    }
    Studio::evidence_json(
        "g03",
        "marcacao-reaberta.json",
        &json!({
            "aviso": "Imagens de teste (desenho esquemático importado e PNG do servidor controlado), não arte gerada. O teste reproduz a conta de zoom e deslocamento e prova a persistência; a transformação da tela em si é verificada nos testes de UI.",
            "zoomEDeslocamentoPorPonto": VIEWPORTS.iter().map(|v| json!({"zoom": v.zoom, "pan": v.pan})).collect::<Vec<_>>(),
            "fichas": evidence,
        }),
    );

    // Aprovar uma alternativa fecha a ficha; mudanças viram nova revisão e só rascunhos antigos são substituídos.
    let (asset, c, sheet_id, _) = &sheets[0];
    let approved = approve_sheet(&studio, &project, asset, sheet_of(&snap, sheet_id));
    assert_eq!(approved["sheet"]["state"], "approved");
    let payload = approved["sheet"]["payload"].clone();
    let locked = studio.err("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": c["id"], "sheetId": sheet_id, "expectedRevision": approved["sheet"]["lockVersion"], "payload": payload}));
    assert_eq!(locked.code, "sheet_locked");
    let mut wider = payload.clone();
    wider["heightMm"] = json!(172.5);
    let second = draft_sheet(&studio, &project, asset, c["id"].as_str().unwrap(), &wider);
    let third = draft_sheet(&studio, &project, asset, c["id"].as_str().unwrap(), &wider);
    assert_eq!((second["revision"].as_i64(), third["revision"].as_i64()), (Some(2), Some(3)));
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, sheet_id)["state"], "approved", "a ficha aprovada continua valendo");
    assert_eq!(sheet_of(&snap, sheet_id)["payload"], payload, "e não foi alterada");
    assert_eq!(sheet_of(&snap, second["id"].as_str().unwrap())["state"], "superseded");
    assert_eq!(sheet_of(&snap, third["id"].as_str().unwrap())["state"], "draft");
    assert_eq!(Studio::asset(&snap, asset)["head"]["activeSheetId"], sheet_id.as_str());
}

#[test]
fn g03_atlas_receives_the_same_concept_values_and_hash() {
    let studio = Studio::new();
    let project = studio.project("Passagem para Atlas");
    let asset = new_asset(&studio, &project, "Estilingue do Bram", "slingshot");
    let chosen = import_png(&studio, &project, &asset, "opcao-a.png", &schematic_png(640, 832, 0.245, 0.755, LEATHER, 2));
    let other = import_png(&studio, &project, &asset, "opcao-b.png", &schematic_png(640, 832, 0.245, 0.755, LEATHER_BLUE, 3));
    assert_ne!(chosen["digest"], other["digest"]);

    // Ficha incompleta não passa: o erro diz a primeira pendência e a ficha lista todas.
    let blank = sheet_payload(&SheetSpec { frame: (640, 832), points: Vec::new(), height_mm: None, materials: Vec::new(), rights: "", slingshot: true });
    let draft = draft_sheet(&studio, &project, &asset, chosen["id"].as_str().unwrap(), &blank);
    let codes: Vec<&str> = draft["missing"].as_array().unwrap().iter().map(|m| m["code"].as_str().unwrap()).collect();
    assert_eq!((codes.iter().filter(|c| **c == "point_missing").count(), codes.iter().filter(|c| **c == "material_missing").count()), (6, 5));
    assert!(codes.contains(&"height_missing") && codes.contains(&"rights_missing"));
    let refused = studio.err("approve_concept", json!({"projectId": project, "assetId": asset, "sheetId": draft["id"], "expectedRevision": draft["lockVersion"]}));
    assert_eq!(refused.code, "sheet_incomplete");
    assert!(refused.message.contains(draft["missing"][0]["message"].as_str().unwrap()), "mensagem: {}", refused.message);
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, draft["id"].as_str().unwrap())["state"], "draft");
    assert!(Studio::asset(&snap, &asset)["head"]["activeSheetId"].is_null());
    assert!(snap["works"].as_array().unwrap().iter().all(|w| w["kind"] != "create"));

    // Ficha completa sobre a alternativa escolhida.
    let (full, _) = marked_payload(&studio, &project, &chosen, "Desenho esquemático de teste, sem IA.");
    let saved = studio.ok("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": chosen["id"], "sheetId": draft["id"], "expectedRevision": draft["lockVersion"], "payload": full}));
    let approved = approve_sheet(&studio, &project, &asset, &saved);
    let view = &approved["sheet"];
    let work = approved["workId"].as_str().expect("trabalho de criação").to_string();
    assert_eq!(view["state"], "approved");
    assert!(view["approvedAt"].is_string());
    let package = view["packageHash"].as_str().unwrap().to_string();

    // O hash do pacote cobre projeto, peça, ficha, revisão, conceito, bytes da imagem, valores e autor.
    let record =
        sheet::package_record(&project, &asset, view["id"].as_str().unwrap(), view["revision"].as_i64().unwrap(), chosen["id"].as_str().unwrap(), chosen["digest"].as_str().unwrap(), &view["payload"], view["author"].as_str().unwrap());
    assert_eq!(sheet::package_hash(&record), package);
    let swapped =
        sheet::package_record(&project, &asset, view["id"].as_str().unwrap(), view["revision"].as_i64().unwrap(), other["id"].as_str().unwrap(), other["digest"].as_str().unwrap(), &view["payload"], view["author"].as_str().unwrap());
    assert_ne!(sheet::package_hash(&swapped), package);

    // O briefing que Atlas recebe: mesmo conceito, mesma imagem, mesmos valores, mesmo hash.
    let brief: Value = serde_json::from_str(&studio.query::<String>("SELECT b.payload FROM briefs b JOIN works w ON w.project_id = b.project_id AND w.brief_id = b.id WHERE w.project_id = ?1 AND w.id = ?2", &[&project, &work])).unwrap();
    assert_eq!(brief["sheetId"], view["id"]);
    assert_eq!(brief["conceptId"], chosen["id"]);
    assert_eq!(brief["imageDigest"], chosen["digest"]);
    assert_eq!(brief["packageHash"], package.as_str());
    let p = &view["payload"];
    let colors: serde_json::Map<String, Value> = p["materials"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v["color"].clone())).collect();
    let expected = json!({"recipe": "slingshot.v1", "annotationFrame": p["annotationFrame"], "points": p["points"], "heightMm": p["heightMm"], "materials": colors, "inferred": p["inferred"], "budget": p["budget"]});
    assert_eq!(brief["brief"], expected, "valores recebidos por Atlas");
    assert_eq!(brief["heightMm"], p["heightMm"]);
    assert_eq!(brief["spanMm"], view["derived"]["spanMm"]);
    let sealed: String = studio.query("SELECT b.rules_hash FROM briefs b JOIN works w ON w.project_id = b.project_id AND w.brief_id = b.id WHERE w.project_id = ?1 AND w.id = ?2", &[&project, &work]);
    let rules = vultorstudio_lib::domain::rules::create_rules(160.0, view["derived"]["spanMm"].as_f64().unwrap(), 5000.0);
    assert_eq!(sealed, vultorstudio_lib::domain::rules::rules_hash(&rules), "regras de aceite seladas com a altura e o vão da ficha");

    let snap = studio.snap(&project);
    let model = Studio::work(&snap, &work);
    assert_eq!((model["kind"].as_str(), model["state"].as_str(), model["agent"].as_str()), (Some("create"), Some("ready"), Some("modelagem")));
    assert_eq!(model["plan"]["reference"], json!({"sheetId": view["id"], "conceptId": chosen["id"], "baseRevisionId": null, "sourceDigest": chosen["digest"]}));
    let revision = revision_of_work(&snap, &work);
    assert_eq!((revision["state"].as_str(), revision["kind"].as_str()), (Some("building"), Some("create")));
    assert_eq!(revision["sheetId"], view["id"]);
    let handoff = manager_messages(&snap, "handoff");
    assert_eq!(handoff.len(), 1);
    assert!(handoff[0].contains(&package[..12]) && handoff[0].contains("@Atlas"), "passagem: {}", handoff[0]);
    assert_eq!(jobs_of_work(&snap, &work).iter().map(|j| j["kind"].as_str().unwrap()).collect::<Vec<_>>(), vec!["build", "render", "qa_create"]);
    assert_eq!(Studio::asset(&snap, &asset)["head"]["activeSheetId"], view["id"]);
    assert_eq!(snap["history"].as_array().unwrap().iter().filter(|d| d["kind"] == "approve_concept" && d["sheetId"] == view["id"]).count(), 1);

    // Aprovar de novo devolve o mesmo trabalho; iniciar de novo é recusado.
    let again = approve_sheet(&studio, &project, &asset, view);
    assert_eq!(again["workId"], work.as_str());
    assert_eq!(studio.err("start_model", json!({"projectId": project, "assetId": asset, "sheetId": view["id"]})).code, "work_exists");
    let snap = studio.snap(&project);
    assert_eq!(snap["works"].as_array().unwrap().iter().filter(|w| w["kind"] == "create").count(), 1);
    Studio::evidence_json(
        "g03",
        "passagem-para-atlas.json",
        &json!({"aviso": "Referência desenhada pelo teste e importada, sem IA.", "ficha": view, "briefingRecebidoPorAtlas": brief, "hashDoPacoteRecalculado": sheet::package_hash(&record)}),
    );
}

/// Peça com ficha aprovada sobre uma imagem própria (os blobs são endereçados por conteúdo: uma imagem por cenário).
fn approved_asset(studio: &Studio, project: &str, name: &str, mark: u8) -> (String, Value, Value) {
    let asset = new_asset(studio, project, name, "slingshot");
    let image = import_png(studio, project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, mark));
    let draft = draft_sheet(studio, project, &asset, image["id"].as_str().unwrap(), &kit_sheet(0.245, 0.755, LEATHER));
    let approved = approve_sheet(studio, project, &asset, &draft);
    (asset, image, approved)
}

#[test]
fn g03_replaced_image_or_tampered_record_blocks_the_build() {
    let studio = Studio::new();
    let project = studio.project("Integridade da passagem");
    let cases = [
        ("imagem substituída", "integrity_mismatch", "alterado fora do aplicativo"),
        ("hash do pacote trocado", "integrity_mismatch", "não confere com o hash do pacote"),
        ("valores da ficha alterados", "integrity_mismatch", "não confere com o hash do pacote"),
    ];
    let mut evidence = Vec::new();
    for (index, (what, code, phrase)) in cases.iter().enumerate() {
        let (asset, image, approved) = approved_asset(&studio, &project, &format!("Estilingue {}", index + 1), 10 + index as u8);
        let sheet_id = approved["sheet"]["id"].as_str().unwrap().to_string();
        let work = approved["workId"].as_str().unwrap().to_string();
        match index {
            0 => overwrite_blob(&studio, &project, image["digest"].as_str().unwrap(), &schematic_png(1000, 1000, 0.2144, 0.7856, LEATHER_BLUE, 99)),
            1 => assert_eq!(studio.exec("UPDATE sheets SET package_hash = ?1 WHERE project_id = ?2 AND id = ?3", &[&"0".repeat(64), &project, &sheet_id]), 1),
            _ => assert_eq!(studio.exec("UPDATE sheets SET payload = json_set(payload, '$.heightMm', 175.0) WHERE project_id = ?1 AND id = ?2", &[&project, &sheet_id]), 1),
        }
        assert_eq!(studio.run(), 1, "só o job de construção roda; os seguintes dependem dele");
        let snap = studio.snap(&project);
        let jobs = jobs_of_work(&snap, &work);
        let build = jobs.iter().find(|j| j["kind"] == "build").unwrap();
        assert_eq!(build["status"], "failed", "{what}");
        assert_eq!(build["error"]["code"], *code, "{what}: {}", build["error"]);
        assert!(build["error"]["message"].as_str().unwrap().contains(phrase), "{what}: {}", build["error"]["message"]);
        for later in jobs.iter().filter(|j| j["kind"] != "build") {
            assert_eq!((later["status"].as_str(), later["error"]["code"].as_str()), (Some("cancelled"), Some("dependency_failed")));
        }
        // A recusa acontece antes de qualquer processo: a pasta de trabalho do job nem existe.
        assert!(!studio.core.paths.job_dir(&project, build["id"].as_str().unwrap(), 1).exists(), "{what}: Blender não foi iniciado");
        let blocked = Studio::work(&snap, &work);
        assert_eq!(blocked["state"], "blocked", "{what}");
        assert!(blocked["blockReason"].as_str().unwrap().contains(phrase));
        let revision = revision_of_work(&snap, &work);
        assert_eq!(revision["state"], "failed");
        assert!(revision["blendDigest"].is_null() && revision["glbDigest"].is_null() && revision["views"] == json!({}));
        assert_eq!(revision["canApprove"], false);
        let head = &Studio::asset(&snap, &asset)["head"];
        assert!(head["approvedRevisionId"].is_null(), "nada foi promovido");
        let refused = studio.err("approve_revision", json!({"projectId": project, "revisionId": revision["id"], "expectedRevision": head["lockVersion"]}));
        assert_eq!(refused.code, "approval_blocked");
        let limits: Vec<String> = snap["thread"]["messages"].as_array().unwrap().iter().filter(|m| m["kind"] == "limit" && m["workId"] == work.as_str()).map(|m| m["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(limits.len(), 1, "{what}: um aviso do Gestor");
        assert!(limits[0].contains(phrase));
        evidence.push(json!({"cenario": what, "jobDeConstrucao": build, "trabalho": {"estado": blocked["state"], "motivo": blocked["blockReason"]}, "versao": revision["state"], "avisoDoGestor": limits[0]}));
        if index == 0 {
            // Saída para o diretor: o trabalho bloqueado não se repete; importar de novo a mesma imagem devolve os
            // bytes originais e uma nova revisão da ficha reabre a passagem (cancelada aqui para não abrir o Blender).
            assert_eq!(studio.err("retry_work", json!({"projectId": project, "workId": work, "reason": ""})).code, "work_not_retryable");
            let again = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 10));
            assert_eq!(again["digest"], image["digest"]);
            stored_bytes(&studio, &project, image["digest"].as_str().unwrap());
            let draft = draft_sheet(&studio, &project, &asset, image["id"].as_str().unwrap(), &kit_sheet(0.245, 0.755, LEATHER));
            let reopened = approve_sheet(&studio, &project, &asset, &draft);
            assert_ne!(reopened["workId"].as_str().expect("nova passagem para Atlas"), work);
            studio.ok("cancel_work", json!({"projectId": project, "workId": reopened["workId"]}));
        }
    }
    Studio::evidence_json("g03", "imagem-ou-registro-alterado-bloqueia.json", &json!({"aviso": "Referências desenhadas pelo teste, sem IA. Adulteração feita pelo teste em projeto descartável.", "cenarios": evidence}));

    // Imagem trocada antes da aprovação: a própria aprovação é recusada e a ficha continua rascunho.
    let asset = new_asset(&studio, &project, "Estilingue 4", "slingshot");
    let image = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 20));
    let draft = draft_sheet(&studio, &project, &asset, image["id"].as_str().unwrap(), &kit_sheet(0.245, 0.755, LEATHER));
    overwrite_blob(&studio, &project, image["digest"].as_str().unwrap(), b"conteudo trocado por fora");
    let refused = studio.err("approve_concept", json!({"projectId": project, "assetId": asset, "sheetId": draft["id"], "expectedRevision": draft["lockVersion"]}));
    assert_eq!(refused.code, "integrity_mismatch");
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, draft["id"].as_str().unwrap())["state"], "draft");
    assert!(Studio::asset(&snap, &asset)["head"]["activeSheetId"].is_null());
    assert!(snap["works"].as_array().unwrap().iter().all(|w| w["assetId"] != asset.as_str() || w["kind"] != "create"));
    assert_eq!(studio.run(), 0);
}

// ───────────────────────── G04 · variantes, referência nova e serviço desligado ─────────────────────────

#[test]
fn g04_new_variant_preserves_previous_concepts() {
    let fake = FakeComfy::start(&[CHECKPOINT], &[]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Variantes");
    let asset = new_asset(&studio, &project, "Estilingue com variantes", "slingshot");
    let first = generate(&studio, &project, &asset, 2, None);
    assert_eq!(studio.run(), 2);
    let before = studio.snap(&project);
    let originals: Vec<Value> = ids(&first["conceptIds"]).iter().map(|id| concept(&before, id).clone()).collect();
    let bytes: Vec<Vec<u8>> = originals.iter().map(|c| stored_bytes(&studio, &project, c["digest"].as_str().unwrap())).collect();

    let parent = originals[0]["id"].as_str().unwrap();
    let second = generate(&studio, &project, &asset, 2, Some(parent));
    assert_ne!(second["batchId"], first["batchId"]);
    assert_eq!(studio.run(), 2);
    let after = studio.snap(&project);
    assert_eq!(after["concepts"].as_array().unwrap().len(), 4);
    for (original, kept) in originals.iter().zip(bytes.iter()) {
        assert_eq!(concept(&after, original["id"].as_str().unwrap()), original, "a variante anterior continua idêntica");
        assert_eq!(&stored_bytes(&studio, &project, original["digest"].as_str().unwrap()), kept);
    }
    let mut digests: Vec<String> = originals.iter().map(|c| c["digest"].as_str().unwrap().to_string()).collect();
    for id in ids(&second["conceptIds"]) {
        let c = concept(&after, &id);
        assert_eq!((c["state"].as_str(), c["parentConceptId"].as_str(), c["batchId"].as_str()), (Some("ready"), Some(parent), second["batchId"].as_str()));
        let digest = c["digest"].as_str().unwrap().to_string();
        assert!(!digests.contains(&digest));
        stored_bytes(&studio, &project, &digest);
        digests.push(digest);
    }
    let listed = studio.ok("list_concepts", json!({"projectId": project, "assetId": asset}));
    assert_eq!(listed.as_array().unwrap().len(), 4);
    assert_eq!(fake.posts(), 4);

    // A origem de uma variante precisa ser um conceito da mesma peça.
    let stranger = new_asset(&studio, &project, "Outra peça", "slingshot");
    assert_eq!(studio.err("generate_concepts", generate_payload(&project, &stranger, 1, Some(parent))).code, "not_found");
    assert_eq!(studio.snap(&project)["concepts"].as_array().unwrap().len(), 4);
    record(&studio, &project, "g04", "nova-variante-preserva-as-anteriores.json", "Nova geração a partir de um conceito já pronto (parentConceptId).", Some(&fake));
}

/// Prepara uma segunda referência aprovável para a mesma peça: outra imagem e a ficha com a abertura maior.
fn second_reference(studio: &Studio, project: &str, asset: &str, mark: u8) -> Value {
    let image = import_png(studio, project, asset, "referencia-nova.png", &schematic_png(1000, 1000, 0.2144, 0.7856, LEATHER_BLUE, mark));
    draft_sheet(studio, project, asset, image["id"].as_str().unwrap(), &kit_sheet(0.2144, 0.7856, LEATHER_BLUE))
}

#[test]
fn g04_new_reference_makes_the_waiting_attempt_stale() {
    let studio = Studio::new();
    let project = studio.project("Referência nova com a anterior na fila");
    let (asset, _, first) = approved_asset(&studio, &project, "Estilingue do Bram", 30);
    let old_work = first["workId"].as_str().unwrap().to_string();
    let old_sheet = first["sheet"]["id"].as_str().unwrap().to_string();
    let old_revision = revision_of_work(&studio.snap(&project), &old_work)["id"].as_str().unwrap().to_string();

    // A tentativa anterior ainda está na fila quando o diretor aprova outra referência.
    let draft = second_reference(&studio, &project, &asset, 31);
    let second = approve_sheet(&studio, &project, &asset, &draft);
    let new_work = second["workId"].as_str().unwrap().to_string();
    assert_ne!(new_work, old_work);
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, &old_sheet)["state"], "superseded");
    assert_eq!(Studio::asset(&snap, &asset)["head"]["activeSheetId"], draft["id"]);
    let stale = Studio::revision(&snap, &old_revision);
    assert_eq!(stale["state"], "stale");
    assert!(stale["staleReason"].as_str().unwrap().contains("conceito aprovado desta peça mudou"));
    assert_eq!(Studio::work(&snap, &old_work)["state"], "stale");
    for old in jobs_of_work(&snap, &old_work) {
        assert_eq!((old["status"].as_str(), old["error"]["code"].as_str()), (Some("cancelled"), Some("stale")), "job antigo: {old}");
    }
    assert_eq!(Studio::work(&snap, &new_work)["state"], "ready");
    assert_eq!(jobs_of_work(&snap, &new_work).iter().filter(|j| j["status"] == "queued").count(), 3);

    // O resultado obsoleto não pode ser promovido nem repetido.
    let refused = studio.err("approve_revision", json!({"projectId": project, "revisionId": old_revision, "expectedRevision": head_lock(&snap, &asset)}));
    assert_eq!(refused.code, "stale");
    assert_eq!(studio.err("retry_work", json!({"projectId": project, "workId": old_work, "reason": ""})).code, "work_not_retryable");
    // A fila roda sem nenhum job da tentativa antiga (a nova é cancelada aqui para o teste não abrir o Blender).
    studio.ok("cancel_work", json!({"projectId": project, "workId": new_work}));
    assert_eq!(studio.run(), 0);
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &old_revision)["state"], "stale");
    assert!(Studio::revision(&snap, &old_revision)["blendDigest"].is_null());
    assert!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"].is_null());
    record(
        &studio,
        &project,
        "g04",
        "nova-referencia-com-tentativa-na-fila.json",
        "Uma nova referência é aprovada enquanto a tentativa da anterior espera na fila. A tentativa nova é cancelada pelo teste no fim, para não abrir o Blender.",
        None,
    );
}

#[test]
fn g04_new_reference_stops_the_build_in_progress() {
    // Aqui a tentativa anterior está de fato em execução: o Blender real já foi iniciado pelo job de construção.
    let studio = Studio::new();
    let project = studio.project("Referência nova com a anterior processando");
    let (asset, _, first) = approved_asset(&studio, &project, "Estilingue do Bram", 40);
    let old_work = first["workId"].as_str().unwrap().to_string();
    let snap = studio.snap(&project);
    let old_revision = revision_of_work(&snap, &old_work)["id"].as_str().unwrap().to_string();
    let old_build = jobs_of_work(&snap, &old_work).iter().find(|j| j["kind"] == "build").unwrap()["id"].as_str().unwrap().to_string();
    let draft = second_reference(&studio, &project, &asset, 41);

    let queue = {
        let core = studio.core.clone();
        std::thread::spawn(move || core.run_until_idle())
    };
    let manifest = studio.core.paths.job_dir(&project, &old_build, 1).join("out").join("manifest.json");
    wait_until("o Blender da tentativa anterior começar", 120, || manifest.is_file());
    assert_eq!(job(&studio.snap(&project), &old_build)["status"], "running");
    let second = approve_sheet(&studio, &project, &asset, &draft);
    let new_work = second["workId"].as_str().unwrap().to_string();
    studio.ok("cancel_work", json!({"projectId": project, "workId": new_work}));
    queue.join().expect("fila");

    let snap = studio.snap(&project);
    assert_eq!(job(&snap, &old_build)["status"], "cancelled", "o processo da tentativa antiga foi encerrado: {}", job(&snap, &old_build));
    let stale = Studio::revision(&snap, &old_revision);
    assert_eq!(stale["state"], "stale");
    assert!(stale["blendDigest"].is_null(), "nenhum arquivo da tentativa obsoleta foi guardado");
    assert_eq!(Studio::work(&snap, &old_work)["state"], "stale");
    assert!(jobs_of_work(&snap, &old_work).iter().all(|j| j["status"] == "cancelled"));
    let refused = studio.err("approve_revision", json!({"projectId": project, "revisionId": old_revision, "expectedRevision": head_lock(&snap, &asset)}));
    assert_eq!(refused.code, "stale");
    assert!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"].is_null());
    assert_eq!(Studio::asset(&snap, &asset)["head"]["activeSheetId"], draft["id"]);
    assert_eq!(studio.run(), 0);
    record(
        &studio,
        &project,
        "g04",
        "nova-referencia-com-construcao-em-andamento.json",
        "Uma nova referência é aprovada enquanto o Blender constrói a tentativa da anterior. A tentativa nova é cancelada pelo teste no fim, para não abrir outro Blender.",
        None,
    );
}

#[test]
fn g04_service_off_keeps_import_and_sketch_labelled() {
    let studio = Studio::new();
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let base = format!("http://127.0.0.1:{port}");
    let view = studio.ok("configure_connector", json!({"kind": "comfyui", "selectionToken": null, "baseUrl": base, "model": null}));
    assert_eq!(view["status"], "missing", "conector: {view}");
    assert!(view["problem"].as_str().unwrap().contains("não respondeu"));
    let fallbacks: Vec<&str> = view["fallbacks"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(fallbacks.iter().any(|f| f.contains("Importar uma referência")) && fallbacks.iter().any(|f| f.contains("Esboço geométrico")));

    let project = studio.project("Serviço desligado");
    let asset = new_asset(&studio, &project, "Estilingue sem serviço", "slingshot");
    let refused = studio.err("generate_concepts", generate_payload(&project, &asset, 2, None));
    assert_eq!(refused.code, "comfy_unreachable");
    assert!(refused.message.contains(&base));
    assert!(refused.action.as_deref().unwrap().contains("Importar referência") && refused.action.as_deref().unwrap().contains("Esboço geométrico"));
    let snap = studio.snap(&project);
    assert_eq!((snap["concepts"].clone(), snap["jobs"].clone()), (json!([]), json!([])));
    let work = concept_work(&snap, &asset).unwrap();
    assert_eq!(work["state"], "blocked");
    assert!(work["blockReason"].as_str().unwrap().contains("não respondeu"), "motivo: {}", work["blockReason"]);

    record(
        &studio,
        &project,
        "g04",
        "servico-desligado-geracao-recusada.json",
        &format!("O conector do ComfyUI aponta para uma porta fechada. generate_concepts recusou com {}: {} {}", refused.code, refused.message, refused.action.as_deref().unwrap_or("")),
        None,
    );

    // Importação e esboço continuam disponíveis e ficam identificados como não sendo IA.
    let imported = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(640, 832, 0.245, 0.755, LEATHER, 50));
    assert_eq!((imported["state"].as_str(), imported["origin"].as_str(), imported["originLabel"].as_str()), (Some("ready"), Some("import"), Some("Importada · sem IA")));
    let p = &imported["provenance"];
    assert_eq!((p["ai"].as_bool(), p["origin"].as_str(), p["provider"].as_str(), p["cost"].as_str()), (Some(false), Some("importação"), Some("arquivo local"), Some("nenhum")));
    assert_eq!((p["fileName"].as_str(), p["mime"].as_str(), p["imageSha256"].as_str()), (Some("referencia-desenhada.png"), Some("image/png"), imported["digest"].as_str()));
    let sketch_bytes = schematic_png(512, 512, 0.245, 0.755, LEATHER, 51);
    let sketch = artkit::save_sketch(&studio, &project, &asset, &sketch_bytes, LEATHER);
    assert_eq!((sketch["state"].as_str(), sketch["origin"].as_str(), sketch["originLabel"].as_str()), (Some("ready"), Some("sketch"), Some("Esboço geométrico · sem IA")));
    let p = &sketch["provenance"];
    assert_eq!((p["ai"].as_bool(), p["origin"].as_str(), p["provider"].as_str(), p["shape"].as_str()), (Some(false), Some("esboço geométrico"), Some("editor local"), Some("y_slingshot")));
    assert_eq!(util::sha256_hex(&sketch_bytes), sketch["digest"].as_str().unwrap());
    // Um arquivo escolhido pela caixa nativa entra pelo mesmo caminho.
    let file = studio.root.join("referência escolhida.png");
    std::fs::write(&file, schematic_png(640, 640, 0.245, 0.755, LEATHER, 52)).unwrap();
    let token = studio.core.register_selection("image", &file).unwrap().token;
    let picked = studio.ok("import_concept", json!({"projectId": project, "assetId": asset, "selectionToken": token, "name": null, "dataBase64": null}));
    assert_eq!((picked["origin"].as_str(), picked["provenance"]["ai"].as_bool(), picked["provenance"]["fileName"].as_str()), (Some("import"), Some(false), Some("referência escolhida.png")));

    let snap = studio.snap(&project);
    assert_eq!(snap["concepts"].as_array().unwrap().len(), 3);
    for c in snap["concepts"].as_array().unwrap() {
        assert_ne!(c["origin"], "comfyui");
        assert!(c["seed"].is_null() && c["batchId"].is_null() && c["jobId"].is_null() && c["promptEffective"] == "");
        assert!(c["originLabel"].as_str().unwrap().ends_with("sem IA"));
    }
    let work = concept_work(&snap, &asset).unwrap();
    assert_eq!(work["state"], "in_review");
    assert!(work["blockReason"].is_null());
    assert_eq!(snap["jobs"], json!([]));

    // O esboço segue até a aprovação do conceito com o serviço ainda desligado.
    let draft = draft_sheet(
        &studio,
        &project,
        &asset,
        sketch["id"].as_str().unwrap(),
        &sheet_payload(&SheetSpec {
            frame: (512, 512),
            points: artkit::kit_points(0.245, 0.755).to_vec(),
            height_mm: Some(160.0),
            materials: [("wood", artkit::WOOD), ("leather", LEATHER), ("metal", artkit::METAL), ("gem", artkit::GEM), ("band", artkit::BAND)].iter().map(|(k, c)| (*k, c.to_string(), "manual", None)).collect(),
            rights: "Esboço geométrico do teste, sem IA.",
            slingshot: true,
        }),
    );
    let approved = approve_sheet(&studio, &project, &asset, &draft);
    assert!(approved["workId"].is_string());
    assert_eq!(concept_work(&studio.snap(&project), &asset).unwrap()["state"], "approved");
    // O aviso `concept_not_ai` da versão construída a partir desta referência é verificado em M01 (tests/create.rs).
    record(
        &studio,
        &project,
        "g04",
        "servico-desligado.json",
        "O conector do ComfyUI aponta para uma porta fechada. Estado final: importação por dados, esboço geométrico e importação por arquivo escolhido entraram identificados como sem IA, e a ficha da referência importada foi aprovada.",
        None,
    );
}

#[test]
fn g01_restart_with_images_in_queue_sends_each_request_once() {
    // O aplicativo fecha com imagens na fila e depois de prontas: cada pedido chega ao servidor uma única vez.
    // (A queda no meio de uma consulta ao histórico não é simulada aqui: pede matar o processo de verdade.)
    let fake = FakeComfy::start(&[CHECKPOINT], &[]);
    let studio = Studio::new();
    connect(&studio, &fake, None);
    let project = studio.project("Reinício com imagens na fila");
    let asset = new_asset(&studio, &project, "Estilingue na fila", "slingshot");
    let made = generate(&studio, &project, &asset, 2, None);
    let concepts = ids(&made["conceptIds"]);
    assert_eq!(fake.posts(), 0);

    let studio = studio.restart();
    let snap = studio.snap(&project);
    assert!(concepts.iter().all(|id| concept(&snap, id)["state"] == "queued"), "as imagens continuam na fila depois de reabrir");
    assert_eq!(fake.posts(), 0, "reabrir não envia nada sozinho");
    assert_eq!(studio.run(), 2);
    assert_eq!((fake.posts(), fake.views()), (2, 2));
    let ready = studio.snap(&project);
    let digests: Vec<String> = concepts.iter().map(|id| concept(&ready, id)["digest"].as_str().expect("imagem pronta").to_string()).collect();

    // Reabrir de novo, com tudo pronto: nada é reenviado nem regenerado.
    let studio = studio.restart();
    assert_eq!(studio.run(), 0);
    let snap = studio.snap(&project);
    for (id, digest) in concepts.iter().zip(&digests) {
        assert_eq!(concept(&snap, id), concept(&ready, id), "o conceito pronto não muda ao reabrir");
        stored_bytes(&studio, &project, digest);
    }
    assert_eq!((fake.posts(), fake.views()), (2, 2));
    assert_eq!(manager_messages(&snap, "status").iter().filter(|t| t.contains("terminou as 2 opções")).count(), 1, "um aviso por lote, também depois de reabrir");
    assert_eq!(fake.foreign(), Vec::<(String, String)>::new());
    record(&studio, &project, "g01", "reinicio-com-imagens-na-fila.json", "O aplicativo é reaberto com duas imagens na fila e de novo depois de prontas.", Some(&fake));
}

#[test]
fn g03_malformed_colour_is_refused_and_the_session_survives() {
    // Regressão: uma cor com caractere fora do ASCII derrubava o comando dentro da transação e deixava
    // o banco inutilizável até reiniciar. Agora é só uma recusa de entrada.
    let studio = Studio::new();
    let project = studio.project("Cor malformada");
    let asset = new_asset(&studio, &project, "Estilingue de cor estranha", "slingshot");
    let image = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 23));
    for bad in ["#aébcd", " #AABBCC ", "#+a+b+c", "#12345", "#GGGGGG", "255EA2#"] {
        let mut payload = kit_sheet(0.245, 0.755, LEATHER);
        payload["materials"]["wood"]["color"] = json!(bad);
        let request = util::new_id();
        let call = json!({"requestId": request, "projectId": project, "assetId": asset, "conceptId": image["id"], "sheetId": null, "expectedRevision": 0, "payload": payload});
        let refused = studio.err("save_markup", call.clone());
        assert_eq!(refused.code, "invalid_input", "cor {bad:?}: {}", refused.message);
        // O mesmo pedido repetido responde de novo, em vez de ficar esperando para sempre.
        assert_eq!(studio.err("save_markup", call).code, "invalid_input");
    }
    let sketch = studio.err(
        "save_sketch",
        json!({
            "projectId": project, "assetId": asset,
            "params": {"shape": "y_slingshot", "widthPct": 51.0, "colors": {"wood": "#aébcd", "leather": LEATHER, "metal": "#B78648", "gem": "#28A47A", "band": "#E3CBAB"}, "note": "cor malformada"},
            "pngBase64": artkit::b64(&schematic_png(512, 512, 0.245, 0.755, LEATHER, 24)),
        }),
    );
    assert_eq!(sketch.code, "invalid_input", "esboço: {}", sketch.message);
    // O banco continua atendendo: leitura, e uma ficha válida logo depois.
    let snap = studio.snap(&project);
    assert_eq!(snap["sheets"], json!([]));
    let draft = draft_sheet(&studio, &project, &asset, image["id"].as_str().unwrap(), &kit_sheet(0.245, 0.755, LEATHER));
    assert_eq!(draft["missing"], json!([]));
    assert_eq!(draft["payload"]["materials"]["wood"]["color"], artkit::WOOD);
}

#[test]
fn g03_infeasible_estimate_is_blocked_at_concept_approval() {
    // Os limites de construção de Atlas barram a aprovação do conceito, com o motivo, antes da passagem.
    let studio = Studio::new();
    let project = studio.project("Estimativa impraticável");
    let asset = new_asset(&studio, &project, "Estilingue pequeno demais", "slingshot");
    let image = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 21));
    // Ficha do kit com 60 mm de altura: o raio estimado da pega (9 mm) passa do que essa altura comporta (6,6 mm).
    let mut payload = kit_sheet(0.245, 0.755, LEATHER);
    payload["heightMm"] = json!(60.0);
    let draft = draft_sheet(&studio, &project, &asset, image["id"].as_str().unwrap(), &payload);
    let missing = draft["missing"].as_array().unwrap();
    assert_eq!(missing.len(), 1, "pendências: {}", draft["missing"]);
    assert_eq!(missing[0]["code"], "inferred_impractical");
    let reason = missing[0]["message"].as_str().unwrap();
    assert!(reason.contains("9,0 mm") && reason.contains("60,0 mm") && reason.contains("entre 1,2 e 6,6 mm"), "motivo: {reason}");
    let refused = studio.err("approve_concept", json!({"projectId": project, "assetId": asset, "sheetId": draft["id"], "expectedRevision": draft["lockVersion"]}));
    assert_eq!(refused.code, "sheet_incomplete");
    assert!(refused.message.contains(reason), "a recusa diz o motivo: {}", refused.message);
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, draft["id"].as_str().unwrap())["state"], "draft");
    assert!(Studio::asset(&snap, &asset)["head"]["activeSheetId"].is_null());
    assert!(snap["works"].as_array().unwrap().iter().all(|w| w["kind"] != "create") && snap["jobs"] == json!([]), "nada foi passado a Atlas");
    assert_eq!(studio.run(), 0);

    record(&studio, &project, "g03", "estimativa-impraticavel.json", &format!("Ficha completa com 60 mm de altura e raio estimado da pega de 9 mm. approve_concept recusou com sheet_incomplete: {}", refused.message), None);

    // Com a estimativa corrigida, a mesma ficha passa. O trabalho é cancelado aqui para o teste não abrir o Blender.
    payload["inferred"]["gripRadiusMm"] = json!(5.0);
    let fixed = studio.ok("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": image["id"], "sheetId": draft["id"], "expectedRevision": draft["lockVersion"], "payload": payload}));
    assert_eq!(fixed["missing"], json!([]));
    let approved = approve_sheet(&studio, &project, &asset, &fixed);
    assert_eq!(approved["sheet"]["state"], "approved");
    studio.ok("cancel_work", json!({"projectId": project, "workId": approved["workId"]}));
    assert_eq!(studio.run(), 0);
}
