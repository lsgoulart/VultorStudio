//! VultorStudio. O núcleo (domínio, banco, fila, adaptadores) não depende do Tauri;
//! `shell` é a casca fina que expõe os comandos IPC v1 à janela.

pub mod blender;
pub mod commands;
pub mod core;
pub mod domain;
pub mod error;
pub mod events;
pub mod export;
pub mod jobs;
pub mod providers;
pub mod storage;
pub mod store;
pub mod util;

// Os estímulos de falha só existem para testes. Uma build de uso com eles ligados não compila.
#[cfg(all(feature = "fault-injection", not(debug_assertions)))]
compile_error!("o recurso fault-injection não pode entrar em build de uso");

mod shell;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    shell::run()
}
