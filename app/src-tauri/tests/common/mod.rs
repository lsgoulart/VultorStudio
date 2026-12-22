//! Arnês dos testes de integração: núcleo real em pasta temporária, Blender real e servidores HTTP controlados.
//! Nada aqui roda na build de uso.
#![allow(dead_code)]

use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use vultorstudio_lib::blender::{self, RunSpec};
use vultorstudio_lib::commands;
use vultorstudio_lib::core::{Core, Env};
use vultorstudio_lib::error::{AppError, AppResult};
use vultorstudio_lib::events::MemorySink;
use vultorstudio_lib::storage::DataPaths;
use vultorstudio_lib::util;

pub fn resources() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
}

pub fn test_scripts() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("tests").join("blender")
}

const READS: [&str; 8] = ["list_projects", "open_project", "get_snapshot", "save_draft", "get_plan", "list_concepts", "get_report", "probe_connector"];

pub struct Studio {
    pub core: Arc<Core>,
    pub sink: Arc<MemorySink>,
    pub root: PathBuf,
    env: Env,
    tmp: Arc<tempfile::TempDir>,
}

impl Studio {
    pub fn new() -> Studio {
        Self::with_env(|_| {})
    }

    /// Pasta de dados com espaços e acentos, como a de um usuário real.
    pub fn with_env(adjust: impl FnOnce(&mut Env)) -> Studio {
        let tmp = tempfile::Builder::new().prefix("Vultor Studio ação ").tempdir().expect("pasta temporária");
        let root = tmp.path().join("dados do estúdio");
        let mut env = Env::from_process(root.join("exportações"));
        env.checkpoint = None;
        env.comfy_poll_ms = 50;
        env.comfy_timeout_s = 4;
        env.ollama_timeout_s = 4;
        env.inspect_wait_s = 0;
        adjust(&mut env);
        let studio = Self::open(Arc::new(tmp), root, env);
        // Os testes nunca falam com serviços reais desta máquina: os conectores HTTP nascem em portas fechadas.
        // Quem precisa de um serviço aponta para o seu servidor controlado com `configure_connector`.
        for kind in ["comfyui", "ollama"] {
            let config = json!({"baseUrl": format!("http://127.0.0.1:{}", closed_port())}).to_string();
            studio.exec("UPDATE connectors SET config = ?1 WHERE kind = ?2", &[&config, &kind]);
        }
        studio
    }

    fn open(tmp: Arc<tempfile::TempDir>, root: PathBuf, env: Env) -> Studio {
        let sink = Arc::new(MemorySink::default());
        let core = Core::open(DataPaths::new(root.clone(), resources()), env.clone(), sink.clone()).expect("abrir o núcleo");
        Studio { core, sink, root, env, tmp }
    }

    /// Fecha e abre de novo sobre os mesmos dados, como um reinício do aplicativo.
    pub fn restart(self) -> Studio {
        let Studio { core, root, env, tmp, .. } = self;
        core.stop();
        drop(core);
        Self::open(tmp, root, env)
    }

    pub fn cmd(&self, command: &str, mut payload: Value) -> AppResult<Value> {
        if !READS.contains(&command) && payload.get("requestId").is_none() {
            payload["requestId"] = json!(util::new_id());
        }
        // Com `VS_CONTRACT_DIR`, cada troca real fica gravada para a conferência de contrato com os tipos da interface.
        let sample = contract_log().filter(|_| !is_bulky(&payload)).map(|_| payload.clone());
        let result = commands::dispatch(&self.core, command, payload);
        if let Some(payload) = sample {
            record(match &result {
                Ok(value) => json!({"command": command, "payload": payload, "ok": true, "result": value}),
                Err(error) => json!({"command": command, "payload": payload, "ok": false, "error": error}),
            });
        }
        result
    }

    pub fn ok(&self, command: &str, payload: Value) -> Value {
        self.cmd(command, payload).unwrap_or_else(|e| panic!("{command} falhou: {} · {} · {:?}", e.code, e.message, e.action))
    }

    pub fn err(&self, command: &str, payload: Value) -> AppError {
        match self.cmd(command, payload) {
            Ok(value) => panic!("{command} deveria falhar, devolveu {value}"),
            Err(e) => e,
        }
    }

    /// Roda a fila até esvaziar, na thread do teste.
    pub fn run(&self) -> usize {
        let done = self.core.run_until_idle();
        if contract_log().is_some()
            && let Ok(events) = self.sink.events.lock()
        {
            for event in events.iter().rev().take(12) {
                record(json!({"event": event}));
            }
        }
        done
    }

    pub fn snap(&self, project: &str) -> Value {
        self.ok("get_snapshot", json!({"projectId": project}))
    }

    pub fn project(&self, name: &str) -> String {
        self.ok("create_project", json!({"name": name, "example": false}))["id"].as_str().unwrap().to_string()
    }

    /// Projeto de exemplo já inspecionado e com a base renderizada. Devolve projeto e peça.
    pub fn example(&self, name: &str) -> (String, String) {
        let project = self.ok("create_project", json!({"name": name, "example": true}))["id"].as_str().unwrap().to_string();
        self.run();
        let snap = self.snap(&project);
        let asset = snap["assets"][0]["id"].as_str().expect("peça de exemplo").to_string();
        assert_eq!(snap["assets"][0]["inspectionState"], "ready", "inspeção do exemplo: {}", snap["jobs"]);
        (project, asset)
    }

    /// Importa um .blend por seleção nativa simulada e espera inspeção e render da base.
    pub fn import(&self, project: &str, blend: &Path, name: &str) -> String {
        let selection = self.core.register_selection("blend", blend).expect("seleção");
        let out = self.ok("import_asset", json!({"projectId": project, "selectionToken": selection.token, "name": name, "originNote": "Cena de teste gerada pelo próprio projeto"}));
        self.run();
        out["assetId"].as_str().unwrap().to_string()
    }

    pub fn say(&self, project: &str, text: &str, asset: Option<&str>) -> Value {
        self.ok("submit_message", json!({"projectId": project, "text": text, "attachmentIds": [], "assetId": asset}))
    }

    pub fn asset<'a>(snap: &'a Value, id: &str) -> &'a Value {
        snap["assets"].as_array().unwrap().iter().find(|a| a["id"] == id).expect("peça no snapshot")
    }

    pub fn revision<'a>(snap: &'a Value, id: &str) -> &'a Value {
        snap["revisions"].as_array().unwrap().iter().find(|r| r["id"] == id).expect("versão no snapshot")
    }

    pub fn work<'a>(snap: &'a Value, id: &str) -> &'a Value {
        snap["works"].as_array().unwrap().iter().find(|w| w["id"] == id).expect("trabalho no snapshot")
    }

    /// Última versão (maior número) de uma peça.
    pub fn latest_revision(snap: &Value, asset: &str) -> Value {
        snap["revisions"].as_array().unwrap().iter().filter(|r| r["assetId"] == asset).max_by_key(|r| r["version"].as_i64().unwrap_or(0)).cloned().expect("versão da peça")
    }

    pub fn last_message(snap: &Value) -> Value {
        snap["thread"]["messages"].as_array().unwrap().last().cloned().unwrap_or(Value::Null)
    }

    pub fn message<'a>(snap: &'a Value, id: &str) -> &'a Value {
        snap["thread"]["messages"].as_array().unwrap().iter().find(|m| m["id"] == id).expect("mensagem no snapshot")
    }

    pub fn blob_path(&self, project: &str, digest: &str) -> PathBuf {
        vultorstudio_lib::storage::blobs::path_of(&self.core.paths, project, digest).expect("caminho do blob")
    }

    pub fn query<T: rusqlite::types::FromSql>(&self, sql: &str, args: &[&dyn rusqlite::ToSql]) -> T {
        self.core.db.with(|c| Ok(c.query_row(sql, args, |r| r.get(0))?)).expect("consulta")
    }

    pub fn exec(&self, sql: &str, args: &[&dyn rusqlite::ToSql]) -> usize {
        self.core.db.with(|c| Ok(c.execute(sql, args)?)).expect("comando SQL de teste")
    }

    /// Guarda uma cópia de evidência quando `VS_EVIDENCE_DIR` está definido.
    pub fn evidence(&self, project: &str, test: &str, name: &str, digest: &str) {
        let Some(dir) = std::env::var_os("VS_EVIDENCE_DIR") else { return };
        let dir = PathBuf::from(dir).join(test);
        if std::fs::create_dir_all(&dir).is_ok() {
            let _ = std::fs::copy(self.blob_path(project, digest), dir.join(name));
            if let Ok(meta) = std::fs::metadata(dir.join(name)) {
                let mut perms = meta.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                let _ = std::fs::set_permissions(dir.join(name), perms);
            }
        }
    }

    pub fn evidence_json(test: &str, name: &str, value: &Value) {
        let Some(dir) = std::env::var_os("VS_EVIDENCE_DIR") else { return };
        let dir = PathBuf::from(dir).join(test);
        if std::fs::create_dir_all(&dir).is_ok() {
            let _ = std::fs::write(dir.join(name), serde_json::to_string_pretty(value).unwrap_or_default());
        }
    }
}

// ───────────────────────── Amostras de contrato ─────────────────────────

fn contract_log() -> Option<&'static Mutex<std::fs::File>> {
    static LOG: OnceLock<Option<Mutex<std::fs::File>>> = OnceLock::new();
    LOG.get_or_init(|| {
        let dir = PathBuf::from(std::env::var_os("VS_CONTRACT_DIR").filter(|v| !v.is_empty())?);
        std::fs::create_dir_all(&dir).ok()?;
        let exe = std::env::current_exe().ok()?;
        let stem = exe.file_stem()?.to_string_lossy().to_string();
        let name = stem.split('-').next().unwrap_or("teste").to_string();
        let file = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("{name}-{}.jsonl", std::process::id()))).ok()?;
        Some(Mutex::new(file))
    })
    .as_ref()
}

fn record(line: Value) {
    if let Some(log) = contract_log()
        && let Ok(mut file) = log.lock()
    {
        let _ = writeln!(file, "{line}");
    }
}

/// Pedidos com arquivos embutidos não viram amostra.
fn is_bulky(value: &Value) -> bool {
    match value {
        Value::String(text) => text.len() > 32 * 1024,
        Value::Array(items) => items.iter().any(is_bulky),
        Value::Object(map) => map.values().any(is_bulky),
        _ => false,
    }
}

/// Porta de loopback sem ninguém ouvindo.
pub fn closed_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("porta livre");
    listener.local_addr().expect("endereço").port()
}

// ───────────────────────── Cenas de teste ─────────────────────────

fn fixture_cache() -> &'static Mutex<HashMap<String, PathBuf>> {
    static CACHE: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fixture_root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| tempfile::Builder::new().prefix("vultor-cenas-").tempdir().expect("pasta de cenas")).path()
}

pub fn blender_exe() -> PathBuf {
    let env_bin = std::env::var_os("BLENDER_BIN").filter(|v| !v.is_empty()).map(PathBuf::from);
    blender::candidates(None, env_bin.as_deref()).into_iter().next().expect("Blender não encontrado: defina BLENDER_BIN para rodar os testes de integração")
}

/// Roda um script de teste confiável do projeto com manifesto tipado.
pub fn run_test_script(script: &str, op: &str, mut manifest: Value, out_dir: &Path) -> Value {
    std::fs::create_dir_all(out_dir).expect("pasta de saída");
    manifest["schemaVersion"] = json!(1);
    manifest["op"] = json!(op);
    manifest["outDir"] = json!(out_dir.to_string_lossy());
    let exe = blender_exe();
    let script = test_scripts().join(script);
    let spec = RunSpec { exe: &exe, script: &script, manifest: &manifest, out_dir, timeout: Duration::from_secs(300), threads: 4, cancel: None, tick: None, after_exit: None };
    blender::run_worker(&spec).unwrap_or_else(|e| panic!("script de teste {op} falhou: {e:?}"))
}

/// Cena de teste gerada uma vez por execução. Cada chamador recebe o mesmo arquivo, só para leitura.
pub fn fixture(variant: &str) -> PathBuf {
    let mut cache = fixture_cache().lock().unwrap_or_else(|p| p.into_inner());
    if let Some(path) = cache.get(variant) {
        return path.clone();
    }
    let dir = fixture_root().join(variant);
    let file = format!("{variant}.blend");
    run_test_script("make_fixture.py", "make_fixture", json!({"variant": variant, "fileName": file}), &dir);
    let path = dir.join(&file);
    assert!(path.is_file(), "cena de teste {variant} não foi gravada");
    cache.insert(variant.to_string(), path.clone());
    path
}

// ───────────────────────── Servidor HTTP controlado ─────────────────────────

pub struct Request {
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
}

pub struct Reply {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
    /// Fecha a conexão sem responder, depois de ler o pedido.
    pub drop: bool,
}

impl Reply {
    pub fn json(status: u16, value: Value) -> Reply {
        Reply { status, content_type: "application/json", body: value.to_string().into_bytes(), drop: false }
    }
    pub fn bytes(content_type: &'static str, body: Vec<u8>) -> Reply {
        Reply { status: 200, content_type, body, drop: false }
    }
    pub fn dropped() -> Reply {
        Reply { status: 0, content_type: "", body: Vec::new(), drop: true }
    }
}

/// Servidor HTTP/1.1 mínimo em loopback, com roteamento por função. Só para testes.
pub struct Server {
    pub base: String,
    stop: Arc<AtomicBool>,
    port: u16,
}

impl Server {
    pub fn start(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").expect("porta de teste");
        let port = listener.local_addr().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let handler = Arc::new(handler);
        let flag = stop.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if flag.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let handler = handler.clone();
                std::thread::spawn(move || serve(stream, handler.as_ref()));
            }
        });
        Server { base: format!("http://127.0.0.1:{port}"), stop, port }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn serve(mut stream: TcpStream, handler: &(dyn Fn(&Request) -> Reply + Send + Sync)) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let header_end = loop {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
        }
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if buffer.len() > 1 << 20 {
            return;
        }
    };
    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.lines();
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let method = first.next().unwrap_or("").to_string();
    let path = first.next().unwrap_or("").to_string();
    let length = lines.filter_map(|l| l.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.trim().parse::<usize>().ok()).unwrap_or(0);
    let mut body = buffer[header_end..].to_vec();
    while body.len() < length {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
        }
    }
    let reply = handler(&Request { method, path, body });
    if reply.drop {
        return;
    }
    let reason = if reply.status == 200 { "OK" } else { "ERR" };
    let head = format!("HTTP/1.1 {} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", reply.status, reply.content_type, reply.body.len());
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&reply.body);
    let _ = stream.flush();
}

/// PNG RGB de teste, com conteúdo que depende da semente. Não é arte: só bytes decodificáveis para o contrato.
pub fn test_png(width: u32, height: u32, seed: u64) -> Vec<u8> {
    let mut img = image::RgbImage::new(width, height);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let v = (x as u64 * 7 + y as u64 * 13 + seed * 31) % 255;
        *pixel = image::Rgb([v as u8, ((v * 3) % 255) as u8, ((seed * 17 + x as u64) % 255) as u8]);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).expect("png de teste");
    out.into_inner()
}

/// Caminho da URL sem a query.
pub fn route(path: &str) -> &str {
    path.split('?').next().unwrap_or(path)
}

pub fn query_param(path: &str, key: &str) -> Option<String> {
    let query = path.split_once('?')?.1;
    query.split('&').filter_map(|kv| kv.split_once('=')).find(|(k, _)| *k == key).map(|(_, v)| v.replace('+', " "))
}
