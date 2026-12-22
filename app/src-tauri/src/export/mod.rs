//! Exportação de uma versão aprovada para uma pasta nova, com manifesto de hashes.
//! Copia para `<pasta>.parcial`, confere cada arquivo e só então renomeia. Nunca sobrescreve.
//! Se a cópia falhar, a versão continua aprovada na biblioteca e só a cópia é repetida.

use crate::commands::check_id;
use crate::commands::dto::ExportView;
use crate::commands::snapshot;
use crate::core::Core;
use crate::error::{AppError, AppResult};
use crate::storage::{append_event, blobs};
use crate::{store, util};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;

struct Source {
    asset_name: String,
    family: String,
    revision: store::RevisionRow,
    qa: Option<(String, String, String, Option<String>)>,
    sheet: Option<store::SheetRow>,
}

fn load_source(core: &Core, project_id: &str, revision_id: &str) -> AppResult<Source> {
    core.db.with(|c| {
        let revision = store::revision(c, project_id, revision_id)?;
        if revision.state != "approved" || revision.blend_digest.is_none() {
            return Err(AppError::new("export_unavailable", "Só uma versão aprovada pode ser exportada.").with_action("Aprove a versão no comparador."));
        }
        let asset = store::asset(c, project_id, &revision.asset_id)?;
        let qa = c
            .query_row("SELECT id, verdict, rules_hash, report_digest FROM qa_runs WHERE project_id = ?1 AND revision_id = ?2 AND verdict = 'pass' ORDER BY created_at DESC, rowid DESC LIMIT 1", [project_id, revision_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        let sheet = match &revision.sheet_id {
            Some(id) => Some(store::sheet(c, project_id, id)?),
            None => None,
        };
        Ok(Source { asset_name: asset.name, family: asset.family, revision, qa, sheet })
    })
}

fn failed(code: &str, message: &str) -> AppError {
    AppError::new(code, message).with_action("Use “Repetir cópia”. A versão aprovada continua na biblioteca.").retry()
}

/// Copia um arquivo guardado e confere o hash da cópia.
fn copy_checked(core: &Core, project_id: &str, digest: &str, dest: &Path, files: &mut Vec<Value>) -> AppResult<()> {
    blobs::verify(&core.paths, &core.db, project_id, digest)?;
    std::fs::copy(blobs::path_of(&core.paths, project_id, digest)?, dest)?;
    if let Ok(meta) = std::fs::metadata(dest) {
        let mut perms = meta.permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        let _ = std::fs::set_permissions(dest, perms);
    }
    let (actual, bytes) = util::sha256_file(dest)?;
    if actual != digest {
        return Err(failed("export_mismatch", "Um arquivo copiado não conferiu com o original."));
    }
    files.push(json!({"name": relative_name(dest), "bytes": bytes, "sha256": digest}));
    Ok(())
}

/// Nome relativo à pasta da exportação, com barra normal.
fn relative_name(path: &Path) -> String {
    let file = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    match path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()) {
        Some("vistas") => format!("vistas/{file}"),
        _ => file.to_string(),
    }
}

fn write_checked(dest: &Path, data: &[u8], files: &mut Vec<Value>) -> AppResult<()> {
    std::fs::write(dest, data)?;
    let (actual, bytes) = util::sha256_file(dest)?;
    if actual != util::sha256_hex(data) {
        return Err(failed("export_mismatch", "Um arquivo gravado não conferiu com o conteúdo de origem."));
    }
    files.push(json!({"name": relative_name(dest), "bytes": bytes, "sha256": actual}));
    Ok(())
}

/// Faz a cópia. `user_root` indica pasta escolhida pelo diretor: ela precisa existir, o app não a recria.
fn copy_release(core: &Core, project_id: &str, source: &Source, dest: &Path, user_root: bool) -> AppResult<String> {
    let root = dest.parent().ok_or_else(|| failed("export_unavailable", "Pasta de destino inválida."))?;
    if user_root {
        if !root.is_dir() {
            return Err(failed("export_unavailable", "A pasta de exportação escolhida não está disponível."));
        }
    } else {
        std::fs::create_dir_all(root)?;
    }
    if dest.exists() {
        return Err(AppError::new("export_exists", "Já existe uma pasta com este nome no destino. Nada foi sobrescrito.").with_action("Exporte de novo: o estúdio cria outra pasta."));
    }
    let mut partial = dest.as_os_str().to_owned();
    partial.push(".parcial");
    let partial = PathBuf::from(partial);
    util::ensure_inside(root, &partial)?;
    if partial.exists() {
        // Resto de uma cópia interrompida desta mesma exportação.
        std::fs::remove_dir_all(&partial)?;
    }
    std::fs::create_dir(&partial)?;
    let rev = &source.revision;
    let stem = format!("{}-v{:02}", util::slug(&source.asset_name), rev.version);
    let mut files = Vec::new();
    let result = (|| -> AppResult<String> {
        if let Some(digest) = &rev.blend_digest {
            copy_checked(core, project_id, digest, &partial.join(format!("{stem}.blend")), &mut files)?;
        }
        if let Some(digest) = &rev.glb_digest {
            copy_checked(core, project_id, digest, &partial.join(format!("{stem}.glb")), &mut files)?;
        }
        if !rev.views.is_empty() {
            std::fs::create_dir(partial.join("vistas"))?;
            for (name, digest) in &rev.views {
                let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect();
                copy_checked(core, project_id, digest, &partial.join("vistas").join(format!("{safe}.png")), &mut files)?;
            }
        }
        if let Some(sheet) = &source.sheet {
            // A extensão vem do conteúdo decodificado, nunca de um nome guardado.
            let image = blobs::read(&core.paths, &core.db, project_id, &sheet.image_digest)?;
            let ext = match crate::providers::comfy::validate_image(&image).map(|i| i.mime) {
                Ok("image/jpeg") => "jpg",
                Ok("image/webp") => "webp",
                _ => "png",
            };
            copy_checked(core, project_id, &sheet.image_digest, &partial.join(format!("referencia-do-conceito.{ext}")), &mut files)?;
            write_checked(&partial.join("ficha.json"), serde_json::to_string_pretty(&sheet.payload_json)?.as_bytes(), &mut files)?;
        }
        if let Some((_, _, _, Some(report))) = &source.qa {
            copy_checked(core, project_id, report, &partial.join("laudo-qa.json"), &mut files)?;
        }
        let manifest = json!({
            "schemaVersion": 1,
            "app": {"name": "VultorStudio", "version": env!("CARGO_PKG_VERSION")},
            "asset": {"name": source.asset_name, "family": source.family},
            "version": {"number": rev.version, "kind": rev.kind, "attempt": rev.attempt, "approvedAt": rev.approved_at, "approvalManifestSha256": rev.manifest_hash},
            "qa": source.qa.as_ref().map(|(id, verdict, rules_hash, _)| json!({"runId": id, "verdict": verdict, "rulesSha256": rules_hash})),
            "sheet": source.sheet.as_ref().map(|s| json!({"revision": s.revision, "packageSha256": s.package_hash, "imageSha256": s.image_digest})),
            "measurements": rev.measurements,
            "warnings": rev.warnings,
            "files": files,
            "exportedAt": util::now(),
        });
        let text = serde_json::to_string_pretty(&manifest)?;
        std::fs::write(partial.join("manifesto.json"), text.as_bytes())?;
        let (hash, _) = util::sha256_file(&partial.join("manifesto.json"))?;
        if hash != util::sha256_hex(text.as_bytes()) {
            return Err(failed("export_mismatch", "O manifesto gravado não conferiu."));
        }
        if dest.exists() {
            return Err(AppError::new("export_exists", "Já existe uma pasta com este nome no destino. Nada foi sobrescrito."));
        }
        std::fs::rename(&partial, dest)?;
        Ok(hash)
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&partial);
    }
    result
}

/// Executa a cópia de uma exportação já registrada e grava o desfecho. Falha de cópia não é erro do comando.
fn run_export(core: &Arc<Core>, project_id: &str, export_id: &str, source: &Source, dest: &Path, user_root: bool) -> AppResult<ExportView> {
    let outcome = copy_release(core, project_id, source, dest, user_root);
    let events = core.db.tx(|tx| {
        let now = util::now();
        let state = match &outcome {
            Ok(hash) => {
                tx.execute("UPDATE exports SET state = 'done', manifest_hash = ?1, error = NULL, finished_at = ?2 WHERE project_id = ?3 AND id = ?4", params![hash, now, project_id, export_id])?;
                Core::journal(tx, project_id, source.revision.work_id.as_deref(), None, "exportação", 1, "cópia concluída", None, "", &format!("manifesto sha256 {hash}"))?;
                "done"
            }
            Err(error) => {
                let error = if error.code == "io_error" { failed("export_failed", "Não foi possível gravar na pasta de destino.") } else { error.clone() };
                tx.execute("UPDATE exports SET state = 'failed', error = ?1, finished_at = ?2 WHERE project_id = ?3 AND id = ?4", params![serde_json::to_string(&error)?, now, project_id, export_id])?;
                Core::journal(tx, project_id, source.revision.work_id.as_deref(), None, "exportação", 1, "cópia não concluída", None, &error.code, &error.message)?;
                "failed"
            }
        };
        Ok(vec![append_event(tx, project_id, "export", export_id, 0, state, "")?])
    })?;
    core.emit(events);
    core.db.with(|c| snapshot::export_view(c, project_id, export_id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    revision_id: String,
    selection_token: Option<String>,
}

pub fn export_release(core: &Arc<Core>, input: ExportIn) -> AppResult<ExportView> {
    check_id("Versão", &input.revision_id)?;
    let source = load_source(core, &input.project_id, &input.revision_id)?;
    let (root, user_root) = match &input.selection_token {
        Some(token) => {
            let dir = core.take_selection(token, "export_dir")?;
            if !dir.is_dir() {
                return Err(AppError::new("path_refused", "A pasta escolhida não existe mais.").with_action("Escolha outra pasta."));
            }
            (dir, true)
        }
        None => {
            let chosen: Option<String> = core.db.with(|c| Ok(c.query_row("SELECT export_dir FROM projects WHERE id = ?1", [&input.project_id], |r| r.get::<_, Option<String>>(0)).optional()?.flatten()))?;
            match chosen {
                Some(dir) => (util::check_local_path(Path::new(&dir))?, true),
                None => (core.env.export_root.clone(), false),
            }
        }
    };
    // Sempre uma subpasta nova: nome da peça, versão e horário local.
    let base = format!("{}-v{:02}-{}", util::slug(&source.asset_name), source.revision.version, chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let mut dest = root.join(&base);
    let mut index = 2;
    while dest.exists() && index < 100 {
        dest = root.join(format!("{base}-{index}"));
        index += 1;
    }
    let export_id = util::new_id();
    let events = core.db.tx(|tx| {
        tx.execute("INSERT INTO exports (project_id, id, revision_id, dest_dir, state, created_at) VALUES (?1, ?2, ?3, ?4, 'pending', ?5)", params![input.project_id, export_id, input.revision_id, dest.to_string_lossy(), util::now()])?;
        Ok(vec![append_event(tx, &input.project_id, "export", &export_id, 0, "pending", "")?])
    })?;
    core.emit(events);
    run_export(core, &input.project_id, &export_id, &source, &dest, user_root)
}

/// Destino guardado de uma exportação. A raiz padrão do app pode ser recriada; a escolhida pelo diretor, não.
fn stored_dest(core: &Core, project_id: &str, export_id: &str) -> AppResult<(String, String, PathBuf, bool)> {
    let row: Option<(String, String, String)> =
        core.db.with(|c| Ok(c.query_row("SELECT revision_id, state, dest_dir FROM exports WHERE project_id = ?1 AND id = ?2", [project_id, export_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?))?;
    let (revision_id, state, dest) = row.ok_or_else(|| AppError::not_found("Exportação"))?;
    let dest = util::check_local_path(Path::new(&dest))?;
    let user_root = dest.parent() != Some(core.env.export_root.as_path());
    Ok((revision_id, state, dest, user_root))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetryIn {
    #[serde(rename = "requestId")]
    _request_id: String,
    project_id: String,
    export_id: String,
}

pub fn retry_export(core: &Arc<Core>, input: RetryIn) -> AppResult<ExportView> {
    check_id("Exportação", &input.export_id)?;
    let (revision_id, state, dest, user_root) = stored_dest(core, &input.project_id, &input.export_id)?;
    if state != "failed" {
        return Err(AppError::new("export_not_retryable", "Só uma exportação pendente pode ser repetida."));
    }
    let source = load_source(core, &input.project_id, &revision_id)?;
    let events = core.db.tx(|tx| {
        let changed = tx.execute("UPDATE exports SET state = 'pending', error = NULL, finished_at = NULL WHERE project_id = ?1 AND id = ?2 AND state = 'failed'", params![input.project_id, input.export_id])?;
        if changed == 0 {
            return Err(AppError::conflict("Esta exportação já está sendo repetida."));
        }
        Ok(vec![append_event(tx, &input.project_id, "export", &input.export_id, 0, "pending", "")?])
    })?;
    core.emit(events);
    run_export(core, &input.project_id, &input.export_id, &source, &dest, user_root)
}

/// Pasta de uma exportação concluída, para abrir no Explorador.
pub fn finished_dir(core: &Core, project_id: &str, export_id: &str) -> AppResult<PathBuf> {
    check_id("Exportação", export_id)?;
    let (_, state, dest, _) = stored_dest(core, project_id, export_id)?;
    if state != "done" || !dest.is_dir() {
        return Err(AppError::new("export_unavailable", "A pasta desta exportação não está disponível.").with_action("Repita a exportação."));
    }
    Ok(dest)
}
