//! Fronteira Blender. Processo separado, vetor de argumentos sem shell, worker confiável
//! embarcado, manifesto JSON de entrada e `report.json` de saída. Texto de cena nunca vira comando.

use crate::error::AppError;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub type Cancel = Arc<AtomicBool>;

pub const EXIT_PYTHON_ERROR: i32 = 41;

#[derive(Debug, Clone, PartialEq)]
pub enum WorkerError {
    Missing,
    Spawn(String),
    Timeout(u64),
    Cancelled,
    Exit {
        code: Option<i32>,
        detail: String,
    },
    NoReport,
    BadReport(String),
    /// `ok:false` no laudo: recusa de domínio legível, não falha técnica.
    Refused {
        code: String,
        message: String,
    },
}

impl WorkerError {
    pub fn is_technical(&self) -> bool {
        !matches!(self, WorkerError::Refused { .. } | WorkerError::Cancelled)
    }

    pub fn to_app(&self, what: &str) -> AppError {
        match self {
            WorkerError::Missing => AppError::new("blender_missing", "O Blender não foi encontrado nesta máquina.").with_action("Abra Conectores, escolha o executável do Blender e teste.").retry(),
            WorkerError::Spawn(detail) => {
                let err = AppError::new("blender_spawn", "Não foi possível iniciar o Blender.").with_action("Confira o executável em Conectores e tente de novo.").retry();
                tracing::error!(trace_id = %err.trace_id, what, detail = %detail, "falha ao iniciar o Blender");
                err
            }
            WorkerError::Timeout(secs) => AppError::new("blender_timeout", format!("{what} passou do limite de {secs} s e foi encerrada.")).with_action("Tente de novo. A base não foi alterada.").retry(),
            WorkerError::Cancelled => AppError::new("job_cancelled", format!("{what} foi cancelada.")),
            WorkerError::Exit { code, detail } => {
                let err = AppError::new("blender_failed", format!("{what} falhou dentro do Blender (falha técnica, não é reprovação).")).with_action("Tente de novo. A base não foi alterada.").retry();
                tracing::error!(trace_id = %err.trace_id, what, code = ?code, detail = %detail, "worker Blender terminou com erro");
                err
            }
            WorkerError::NoReport => AppError::new("report_missing", format!("{what} terminou sem laudo. Nada foi promovido.")).with_action("Tente de novo. A base não foi alterada.").retry(),
            WorkerError::BadReport(why) => {
                let err = AppError::new("report_invalid", format!("{what} devolveu um laudo inválido. Nada foi promovido.")).with_action("Tente de novo. A base não foi alterada.").retry();
                tracing::error!(trace_id = %err.trace_id, what, why = %why, "laudo inválido");
                err
            }
            WorkerError::Refused { code, message } => AppError::new(code, message.clone()),
        }
    }
}

/// Executáveis candidatos, em ordem de preferência: configurado, BLENDER_BIN, PATH e instalações usuais.
pub fn candidates(configured: Option<&Path>, env_bin: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if p.is_file() && !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(p) = configured {
        push(p.to_path_buf());
    }
    if let Some(p) = env_bin {
        push(p.to_path_buf());
    }
    let exe = if cfg!(windows) { "blender.exe" } else { "blender" };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            push(dir.join(exe));
        }
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            let base = PathBuf::from(base);
            roots.push(base.join("Blender Foundation"));
            roots.push(base.join("Programs").join("Blender Foundation"));
        }
    }
    let mut found: Vec<PathBuf> = Vec::new();
    for root in roots {
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                let candidate = entry.path().join(exe);
                if candidate.is_file() && !found.contains(&candidate) {
                    found.push(candidate);
                }
            }
        }
    }
    // Versão mais nova primeiro: "Blender 5.2" antes de "Blender 4.5".
    found.sort_by(|a, b| version_key(b).partial_cmp(&version_key(a)).unwrap_or(std::cmp::Ordering::Equal));
    for p in found {
        push(p);
    }
    out
}

fn version_key(path: &Path) -> f64 {
    path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).and_then(|n| n.split_whitespace().last()).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0)
}

pub struct RunSpec<'a> {
    pub exe: &'a Path,
    pub script: &'a Path,
    pub manifest: &'a Value,
    pub out_dir: &'a Path,
    pub timeout: Duration,
    pub threads: u32,
    pub cancel: Option<&'a Cancel>,
    /// Chamado cerca de uma vez por segundo enquanto o processo roda (heartbeat do lease).
    pub tick: Option<&'a dyn Fn()>,
    /// Chamado depois que o processo termina com código zero e antes de ler o laudo.
    /// Só os estímulos de teste usam; a build de uso passa `None`.
    pub after_exit: Option<&'a dyn Fn(&Path)>,
}

fn tail(path: &Path, max: usize) -> String {
    match std::fs::read(path) {
        Ok(bytes) => {
            let start = bytes.len().saturating_sub(max);
            String::from_utf8_lossy(&bytes[start..]).to_string()
        }
        Err(_) => String::new(),
    }
}

#[cfg(windows)]
fn guard_process(child: &std::process::Child) -> Option<win32job::Job> {
    use std::os::windows::io::AsRawHandle;
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&info).ok()?;
    job.assign_process(child.as_raw_handle() as isize).ok()?;
    Some(job)
}

/// Roda um worker e devolve o laudo validado na forma comum.
/// O processo fica num Job Object próprio: se o app cair, o Blender iniciado por ele morre junto.
pub fn run_worker(spec: &RunSpec<'_>) -> Result<Value, WorkerError> {
    if !spec.exe.is_file() {
        return Err(WorkerError::Missing);
    }
    if !spec.script.is_file() {
        return Err(WorkerError::Spawn(format!("worker ausente: {}", spec.script.display())));
    }
    std::fs::create_dir_all(spec.out_dir).map_err(|e| WorkerError::Spawn(e.to_string()))?;
    let report_path = spec.out_dir.join("report.json");
    let _ = std::fs::remove_file(&report_path);
    let _ = std::fs::remove_file(spec.out_dir.join("report.json.tmp"));
    let manifest_path = spec.out_dir.join("manifest.json");
    let manifest_text = serde_json::to_vec_pretty(spec.manifest).map_err(|e| WorkerError::Spawn(e.to_string()))?;
    std::fs::write(&manifest_path, manifest_text).map_err(|e| WorkerError::Spawn(e.to_string()))?;
    let stdout = std::fs::File::create(spec.out_dir.join("stdout.log")).map_err(|e| WorkerError::Spawn(e.to_string()))?;
    let stderr = std::fs::File::create(spec.out_dir.join("stderr.log")).map_err(|e| WorkerError::Spawn(e.to_string()))?;

    let mut command = Command::new(spec.exe);
    command
        .arg("--background")
        .arg("--factory-startup")
        .arg("--disable-autoexec")
        .arg("--threads")
        .arg(spec.threads.max(1).to_string())
        .arg("--python-exit-code")
        .arg(EXIT_PYTHON_ERROR.to_string())
        .arg("--python")
        .arg(spec.script)
        .arg("--")
        .arg(&manifest_path)
        .current_dir(spec.out_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr))
        .env("PYTHONDONTWRITEBYTECODE", "1");
    for var in ["PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "PYTHONINSPECT", "BLENDER_USER_SCRIPTS", "BLENDER_SYSTEM_SCRIPTS", "BLENDER_USER_EXTENSIONS"] {
        command.env_remove(var);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| WorkerError::Spawn(e.to_string()))?;
    #[cfg(windows)]
    let _job = guard_process(&child);

    let started = Instant::now();
    let mut last_tick = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(WorkerError::Spawn(e.to_string()));
            }
        }
        if spec.cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(WorkerError::Cancelled);
        }
        if started.elapsed() > spec.timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(WorkerError::Timeout(spec.timeout.as_secs()));
        }
        if last_tick.elapsed() >= Duration::from_secs(1) {
            if let Some(tick) = spec.tick {
                tick();
            }
            last_tick = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(40));
    };

    if !status.success() {
        return Err(WorkerError::Exit { code: status.code(), detail: tail(&spec.out_dir.join("stderr.log"), 2000) });
    }
    if let Some(hook) = spec.after_exit {
        hook(spec.out_dir);
    }
    let bytes = std::fs::read(&report_path).map_err(|_| WorkerError::NoReport)?;
    let report: Value = serde_json::from_slice(&bytes).map_err(|e| WorkerError::BadReport(format!("JSON inválido: {e}")))?;
    if report.get("schemaVersion").and_then(Value::as_i64) != Some(1) {
        return Err(WorkerError::BadReport("schemaVersion diferente de 1".into()));
    }
    let expected_op = spec.manifest.get("op").and_then(Value::as_str).unwrap_or("");
    if report.get("op").and_then(Value::as_str) != Some(expected_op) {
        return Err(WorkerError::BadReport("op do laudo não corresponde ao manifesto".into()));
    }
    match report.get("ok").and_then(Value::as_bool) {
        Some(true) => Ok(report),
        Some(false) => {
            let code = report.pointer("/error/code").and_then(Value::as_str).unwrap_or("worker_refused");
            let message = report.pointer("/error/message").and_then(Value::as_str).unwrap_or("O Blender recusou a operação.");
            let code: String = code.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
            Err(WorkerError::Refused { code, message: message.chars().take(400).collect() })
        }
        None => Err(WorkerError::BadReport("campo ok ausente".into())),
    }
}

/// Caminho de um arquivo declarado em `files` do laudo, sempre dentro de `out_dir`.
pub fn report_file(report: &Value, out_dir: &Path, key: &str) -> Result<PathBuf, WorkerError> {
    let name = report.pointer(&format!("/files/{}", key.replace('~', "~0").replace('/', "~1"))).and_then(Value::as_str).ok_or_else(|| WorkerError::BadReport(format!("arquivo “{key}” ausente no laudo")))?;
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.contains("..") {
        return Err(WorkerError::BadReport(format!("nome de arquivo inválido em “{key}”")));
    }
    let path = out_dir.join(name);
    if !path.is_file() {
        return Err(WorkerError::BadReport(format!("arquivo “{key}” não foi gravado")));
    }
    Ok(path)
}

pub fn new_cancel() -> Cancel {
    Arc::new(AtomicBool::new(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn report_file_rejects_paths_outside_out_dir() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.png"), b"x").unwrap();
        let report = json!({"files": {"view:front": "a.png", "evil": "../a.png", "abs": "C:\\a.png", "gone": "b.png"}});
        assert!(report_file(&report, dir.path(), "view:front").is_ok());
        assert!(matches!(report_file(&report, dir.path(), "evil"), Err(WorkerError::BadReport(_))));
        assert!(matches!(report_file(&report, dir.path(), "abs"), Err(WorkerError::BadReport(_))));
        assert!(matches!(report_file(&report, dir.path(), "gone"), Err(WorkerError::BadReport(_))));
        assert!(matches!(report_file(&report, dir.path(), "nada"), Err(WorkerError::BadReport(_))));
    }

    #[test]
    fn missing_executable_is_reported_as_missing() {
        let dir = tempfile::tempdir().unwrap();
        let spec = RunSpec {
            exe: &dir.path().join("nao-existe.exe"),
            script: &dir.path().join("w.py"),
            manifest: &json!({"op": "probe"}),
            out_dir: &dir.path().join("out"),
            timeout: Duration::from_secs(1),
            threads: 1,
            cancel: None,
            tick: None,
            after_exit: None,
        };
        assert_eq!(run_worker(&spec), Err(WorkerError::Missing));
        assert_eq!(WorkerError::Missing.to_app("Inspeção").code, "blender_missing");
        assert!(!WorkerError::Refused { code: "x".into(), message: "y".into() }.is_technical());
        assert!(WorkerError::NoReport.is_technical());
    }

    #[test]
    fn version_sorting_prefers_newer_install() {
        assert!(version_key(Path::new(r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe")) > version_key(Path::new(r"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe")));
    }
}
