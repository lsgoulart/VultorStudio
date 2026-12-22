//! Casca Tauri: expõe os comandos IPC v1, o evento `studio:change`, a caixa nativa de seleção
//! e a pasta de exportação. Nenhuma regra de negócio mora aqui.

use crate::commands::{self, dto::Selection};
use crate::core::{Core, Env};
use crate::error::{AppError, AppResult};
use crate::events::{ChangeEvent, EventSink, GLOBAL_PROJECT};
use crate::storage::DataPaths;
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const LOG_CAP_BYTES: u64 = 5 * 1024 * 1024;

struct AppState {
    core: Arc<Core>,
    /// Mantém a trava de instância única enquanto o app vive.
    _lock: std::fs::File,
}

struct WindowSink(AppHandle);

impl EventSink for WindowSink {
    fn emit(&self, event: &ChangeEvent) {
        let _ = self.0.emit("studio:change", event);
    }
}

/// Diário local com teto de tamanho: ao passar do teto, o arquivo vira `.1` e começa de novo.
struct CappedLog {
    path: PathBuf,
    file: std::fs::File,
    written: u64,
}

impl CappedLog {
    fn open(path: PathBuf) -> std::io::Result<Self> {
        let file = std::fs::OpenOptions::new().create(true).append(true).open(&path)?;
        let written = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self { path, file, written })
    }
}

impl Write for CappedLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.written + buf.len() as u64 > LOG_CAP_BYTES {
            let _ = self.file.flush();
            let mut old = self.path.clone().into_os_string();
            old.push(".1");
            let _ = std::fs::remove_file(&old);
            let _ = std::fs::rename(&self.path, &old);
            self.file = std::fs::OpenOptions::new().create(true).append(true).open(&self.path)?;
            self.written = 0;
        }
        let n = self.file.write(buf)?;
        self.written += n as u64;
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

fn start_log(dir: &Path) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    if let Ok(log) = CappedLog::open(dir.join("vultorstudio.log")) {
        let _ = tracing_subscriber::fmt().with_ansi(false).with_writer(Mutex::new(log)).with_max_level(tracing::Level::INFO).try_init();
    }
}

/// Só uma janela do estúdio por pasta de dados: duas filas sobre o mesmo banco se atropelariam.
fn single_instance(root: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.create(true).truncate(false).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    options.open(root.join("vultorstudio.lock"))
}

fn resources_dir(app: &AppHandle) -> AppResult<PathBuf> {
    let bundled = app.path().resource_dir().map_err(|e| AppError::internal("recursos", e))?.join("resources");
    if bundled.join("blender").is_dir() {
        return Ok(bundled);
    }
    // Só em desenvolvimento: recursos direto da árvore de fontes.
    #[cfg(debug_assertions)]
    {
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        if dev.join("blender").is_dir() {
            return Ok(dev);
        }
    }
    Err(AppError::new("resources_missing", "Os recursos do VultorStudio não foram encontrados na instalação.").with_action("Reinstale o aplicativo."))
}

fn open_core(app: &AppHandle) -> AppResult<AppState> {
    let root = match std::env::var_os("VULTOR_DATA_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => app.path().app_local_data_dir().map_err(|e| AppError::internal("pasta de dados", e))?,
    };
    std::fs::create_dir_all(&root)?;
    let lock = single_instance(&root).map_err(|_| AppError::new("already_running", "O VultorStudio já está aberto com esta pasta de dados.").with_action("Use a janela que já está aberta."))?;
    let paths = DataPaths::new(root, resources_dir(app)?);
    start_log(&paths.logs_dir());
    let exports = app.path().document_dir().map(|d| d.join("VultorStudio").join("Exportações")).unwrap_or_else(|_| paths.root.join("exportacoes"));
    let core = Core::open(paths, Env::from_process(exports), Arc::new(WindowSink(app.clone())))?;
    core.spawn_worker();
    detect_connectors(core.clone());
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "VultorStudio iniciado");
    Ok(AppState { core, _lock: lock })
}

/// R11: testa os três conectores uma vez ao abrir, fora da thread da janela. O resultado fica gravado
/// no próprio conector, e a tela deixa de mostrar um teste de outro dia como se fosse o estado de agora.
/// Os serviços HTTP locais respondem ou recusam em milissegundos; o Blender vem por último.
fn detect_connectors(core: Arc<Core>) {
    std::thread::spawn(move || {
        for kind in ["comfyui", "ollama", "blender"] {
            if let Err(error) = commands::dispatch(&core, "probe_connector", serde_json::json!({ "kind": kind })) {
                tracing::warn!(kind, code = %error.code, "detecção inicial do conector não concluiu");
            }
        }
        // Conectores valem para todos os projetos: o aviso vai sem projeto e sem sequência, e a tela
        // que já estiver aberta relê o estado. Sem isto ela ficaria em "Não testado" até outro evento.
        core.emit(vec![ChangeEvent { project_id: GLOBAL_PROJECT.into(), seq: 0, entity: "connector".into(), id: "*".into(), revision: 0, state: "detected".into(), progress: None, trace_id: String::new() }]);
    });
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| AppError::internal("comando", e))?
}

/// Todos os comandos do contrato. Roda fora da thread da janela.
#[tauri::command]
async fn studio(state: State<'_, AppState>, command: String, payload: Value) -> AppResult<Value> {
    let core = state.core.clone();
    blocking(move || commands::dispatch(&core, &command, payload)).await
}

/// Bytes de uma imagem do projeto, para `Blob` na tela.
#[tauri::command]
async fn studio_blob(state: State<'_, AppState>, project_id: String, digest: String, max_side: Option<u32>) -> AppResult<tauri::ipc::Response> {
    let core = state.core.clone();
    let bytes = blocking(move || commands::media::image_bytes(&core, &project_id, &digest, max_side.unwrap_or(0))).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Caixa nativa de seleção. A tela recebe um token opaco de uso único, nunca um caminho para montar.
#[tauri::command]
async fn studio_pick(app: AppHandle, state: State<'_, AppState>, purpose: String) -> AppResult<Option<Selection>> {
    let core = state.core.clone();
    blocking(move || {
        let dialog = app.dialog().file();
        let dialog = match app.get_webview_window("main") {
            Some(window) => dialog.set_parent(&window),
            None => dialog,
        };
        let picked = match purpose.as_str() {
            "blend" => dialog.set_title("Escolher cena do Blender").add_filter("Cena do Blender", &["blend"]).blocking_pick_file(),
            "image" => dialog.set_title("Escolher imagem de referência").add_filter("Imagem", &["png", "jpg", "jpeg", "webp"]).blocking_pick_file(),
            "blender_exe" => dialog.set_title("Escolher o executável do Blender").add_filter("Blender", &["exe"]).blocking_pick_file(),
            "export_dir" => dialog.set_title("Escolher pasta de exportação").blocking_pick_folder(),
            "csv_dir" => dialog.set_title("Escolher pasta para o CSV").blocking_pick_folder(),
            _ => return Err(AppError::invalid("Tipo de seleção desconhecido.")),
        };
        let Some(picked) = picked else { return Ok(None) };
        let path = picked.into_path().map_err(|_| AppError::new("path_refused", "O local escolhido não é uma pasta ou arquivo local."))?;
        core.register_selection(&purpose, &path).map(Some)
    })
    .await
}

/// Abre no Explorador a pasta de uma exportação concluída deste projeto.
#[tauri::command]
async fn studio_reveal(state: State<'_, AppState>, project_id: String, export_id: String) -> AppResult<()> {
    let core = state.core.clone();
    blocking(move || {
        commands::check_project(&project_id)?;
        let dir = crate::export::finished_dir(&core, &project_id, &export_id)?;
        let explorer = std::env::var_os("SystemRoot").map(|root| PathBuf::from(root).join("explorer.exe")).filter(|p| p.is_file()).ok_or_else(|| AppError::new("reveal_unavailable", "Não foi possível abrir o Explorador de Arquivos."))?;
        // Programa fixo e um único argumento: nenhum shell interpreta o caminho.
        std::process::Command::new(explorer).arg(&dir).spawn().map_err(|e| AppError::internal("abrir pasta", e))?;
        Ok(())
    })
    .await
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            match open_core(app.handle()) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(error) => {
                    // Sem núcleo não há o que mostrar: avisa em português e encerra.
                    let text = format!("{} {}", error.message, error.action.unwrap_or_default());
                    app.dialog().message(text.trim()).title("VultorStudio").kind(MessageDialogKind::Error).blocking_show();
                    std::process::exit(1);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![studio, studio_blob, studio_pick, studio_reveal])
        .build(tauri::generate_context!())
        .expect("falha ao iniciar o VultorStudio")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event
                && let Some(state) = app.try_state::<AppState>()
            {
                state.core.stop();
            }
        });
}
