//! Arquivos por projeto em `blobs/sha256/<prefixo>/<digest>`.
//! Estagiar, medir tamanho e hash, fechar e mover no mesmo volume antes de registrar no banco.

use super::{DataPaths, Db};
use crate::error::{AppError, AppResult};
use crate::util;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq)]
pub struct BlobRef {
    pub digest: String,
    pub bytes: u64,
}

pub fn valid_digest(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn relative_path(digest: &str) -> String {
    format!("blobs/sha256/{}/{}", &digest[..2], digest)
}

pub fn path_of(paths: &DataPaths, project_id: &str, digest: &str) -> AppResult<PathBuf> {
    if !valid_digest(digest) || uuid::Uuid::parse_str(project_id).is_err() {
        return Err(AppError::invalid("Identificador de arquivo inválido."));
    }
    Ok(paths.project_dir(project_id).join("blobs").join("sha256").join(&digest[..2]).join(digest))
}

fn stage_path(paths: &DataPaths, project_id: &str) -> AppResult<PathBuf> {
    if uuid::Uuid::parse_str(project_id).is_err() {
        return Err(AppError::invalid("Projeto inválido."));
    }
    let dir = paths.staging_dir(project_id);
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(util::new_id()))
}

fn finalize(paths: &DataPaths, db: &Db, project_id: &str, kind: &str, staged: &Path, digest: &str, bytes: u64) -> AppResult<BlobRef> {
    let final_path = path_of(paths, project_id, digest)?;
    if let Some(parent) = final_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // Mesmo conteúdo já presente: confere antes de descartar o estágio.
    if final_path.exists() && util::sha256_file(&final_path)?.0 == digest {
        let _ = std::fs::remove_file(staged);
    } else {
        // Endereço livre, ou ocupado por um arquivo alterado fora do aplicativo. O estágio acabou de ser
        // conferido contra este mesmo hash, então é ele que assume o endereço: gerar de novo o mesmo
        // conteúdo devolve a integridade em vez de falhar para sempre.
        if let Ok(meta) = std::fs::metadata(&final_path) {
            let mut perms = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(&final_path, perms);
        }
        std::fs::rename(staged, &final_path)?;
        if let Ok(meta) = std::fs::metadata(&final_path) {
            let mut perms = meta.permissions();
            perms.set_readonly(true);
            let _ = std::fs::set_permissions(&final_path, perms);
        }
    }
    db.with(|c| {
        c.execute("INSERT OR IGNORE INTO blobs (project_id, digest, bytes, kind, relative_path, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", rusqlite::params![project_id, digest, bytes as i64, kind, relative_path(digest), util::now()])?;
        Ok(())
    })?;
    Ok(BlobRef { digest: digest.to_string(), bytes })
}

pub fn put_bytes(paths: &DataPaths, db: &Db, project_id: &str, kind: &str, data: &[u8]) -> AppResult<BlobRef> {
    let staged = stage_path(paths, project_id)?;
    {
        let mut file = std::fs::File::create(&staged)?;
        file.write_all(data)?;
        file.sync_all()?;
    }
    let (digest, bytes) = util::sha256_file(&staged)?;
    if bytes != data.len() as u64 || digest != util::sha256_hex(data) {
        let _ = std::fs::remove_file(&staged);
        return Err(AppError::new("io_error", "A gravação local não conferiu com o conteúdo recebido.").retry());
    }
    finalize(paths, db, project_id, kind, &staged, &digest, bytes)
}

/// Copia um arquivo externo para o projeto, sem alterar a origem. `max_bytes` é teto rígido.
pub fn put_file(paths: &DataPaths, db: &Db, project_id: &str, kind: &str, source: &Path, max_bytes: u64) -> AppResult<BlobRef> {
    let staged = stage_path(paths, project_id)?;
    let mut input = std::fs::File::open(source)?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    {
        let mut output = std::fs::File::create(&staged)?;
        let mut buf = vec![0u8; 1 << 16];
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > max_bytes {
                drop(output);
                let _ = std::fs::remove_file(&staged);
                return Err(AppError::new("file_too_large", "O arquivo excede o limite aceito.").with_action("Use um arquivo menor."));
            }
            hasher.update(&buf[..n]);
            output.write_all(&buf[..n])?;
        }
        output.sync_all()?;
    }
    let digest = hex::encode(hasher.finalize());
    let (check, bytes) = util::sha256_file(&staged)?;
    if check != digest || bytes != total {
        let _ = std::fs::remove_file(&staged);
        return Err(AppError::new("io_error", "A cópia local não conferiu com a origem.").retry());
    }
    finalize(paths, db, project_id, kind, &staged, &digest, bytes)
}

/// O blob precisa estar registrado **neste** projeto.
pub fn require(db: &Db, project_id: &str, digest: &str) -> AppResult<u64> {
    if !valid_digest(digest) {
        return Err(AppError::invalid("Identificador de arquivo inválido."));
    }
    db.with(|c| {
        let found: Option<i64> = rusqlite::OptionalExtension::optional(c.query_row("SELECT bytes FROM blobs WHERE project_id = ?1 AND digest = ?2", [project_id, digest], |r| r.get(0)))?;
        found.map(|b| b as u64).ok_or_else(|| AppError::not_found("Arquivo"))
    })
}

pub fn read(paths: &DataPaths, db: &Db, project_id: &str, digest: &str) -> AppResult<Vec<u8>> {
    require(db, project_id, digest)?;
    let path = path_of(paths, project_id, digest)?;
    let data = std::fs::read(&path).map_err(|_| missing())?;
    if util::sha256_hex(&data) != digest {
        return Err(mismatch());
    }
    Ok(data)
}

fn missing() -> AppError {
    AppError::new("file_missing", "Um arquivo do projeto não está mais no disco.").with_action("Restaure a pasta do projeto ou gere a versão de novo.")
}

fn mismatch() -> AppError {
    AppError::new("integrity_mismatch", "Um arquivo do projeto foi alterado fora do aplicativo.").with_action("Gere uma nova tentativa a partir da base íntegra.")
}

/// Reconfere o arquivo físico contra o digest registrado.
pub fn verify(paths: &DataPaths, db: &Db, project_id: &str, digest: &str) -> AppResult<()> {
    require(db, project_id, digest)?;
    let path = path_of(paths, project_id, digest)?;
    if !path.is_file() {
        return Err(missing());
    }
    let (actual, _) = util::sha256_file(&path)?;
    if actual != digest { Err(mismatch()) } else { Ok(()) }
}

/// Copia para uma pasta privada de trabalho e confere o hash da cópia.
pub fn copy_out(paths: &DataPaths, db: &Db, project_id: &str, digest: &str, dest: &Path) -> AppResult<()> {
    verify(paths, db, project_id, digest)?;
    let source = path_of(paths, project_id, digest)?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(&source, dest)?;
    // A cópia de trabalho precisa ser gravável; o original segue somente leitura.
    if let Ok(meta) = std::fs::metadata(dest) {
        let mut perms = meta.permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        let _ = std::fs::set_permissions(dest, perms);
    }
    let (actual, _) = util::sha256_file(dest)?;
    if actual != digest {
        return Err(AppError::new("io_error", "A cópia de trabalho não conferiu com o original.").retry());
    }
    Ok(())
}

/// Remove sobras de estágio de uma execução interrompida. Nunca toca em blobs registrados.
pub fn clear_staging(paths: &DataPaths, project_id: &str) -> usize {
    let dir = paths.staging_dir(project_id);
    let mut removed = 0;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.path().is_file() && std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, DataPaths, Db, String) {
        let dir = tempfile::tempdir().unwrap();
        let paths = DataPaths::new(dir.path().join("dados"), dir.path().join("res"));
        let db = Db::open(&paths.db_file()).unwrap();
        let pid = util::new_id();
        db.with(|c| {
            c.execute("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?1,'P','t','t')", [&pid])?;
            Ok(())
        })
        .unwrap();
        (dir, paths, db, pid)
    }

    #[test]
    fn put_read_and_dedupe() {
        let (_d, paths, db, pid) = setup();
        let a = put_bytes(&paths, &db, &pid, "teste", b"conteudo").unwrap();
        let b = put_bytes(&paths, &db, &pid, "teste", b"conteudo").unwrap();
        assert_eq!(a, b);
        assert_eq!(read(&paths, &db, &pid, &a.digest).unwrap(), b"conteudo");
        assert_eq!(clear_staging(&paths, &pid), 0);
    }

    #[test]
    fn blob_is_scoped_to_its_project() {
        let (_d, paths, db, pid) = setup();
        let other = util::new_id();
        db.with(|c| {
            c.execute("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?1,'P','t','t')", [&other])?;
            Ok(())
        })
        .unwrap();
        let a = put_bytes(&paths, &db, &pid, "teste", b"segredo").unwrap();
        assert_eq!(read(&paths, &db, &other, &a.digest).unwrap_err().code, "not_found");
    }

    #[test]
    fn tampered_blob_is_detected() {
        let (_d, paths, db, pid) = setup();
        let a = put_bytes(&paths, &db, &pid, "teste", b"original").unwrap();
        let path = path_of(&paths, &pid, &a.digest).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
        std::fs::write(&path, b"trocado!").unwrap();
        assert_eq!(verify(&paths, &db, &pid, &a.digest).unwrap_err().code, "integrity_mismatch");
        assert_eq!(read(&paths, &db, &pid, &a.digest).unwrap_err().code, "integrity_mismatch");
        std::fs::remove_file(&path).unwrap();
        assert_eq!(verify(&paths, &db, &pid, &a.digest).unwrap_err().code, "file_missing");
    }

    #[test]
    fn same_content_stored_again_repairs_a_tampered_blob() {
        let (_d, paths, db, pid) = setup();
        let a = put_bytes(&paths, &db, &pid, "teste", b"original").unwrap();
        let path = path_of(&paths, &pid, &a.digest).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms.clone()).unwrap();
        std::fs::write(&path, b"trocado!").unwrap();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).unwrap();
        // Outro conteúdo vai para outro endereço e não conserta o adulterado.
        let other = put_bytes(&paths, &db, &pid, "teste", b"diferente").unwrap();
        assert_ne!(other.digest, a.digest);
        assert_eq!(verify(&paths, &db, &pid, &a.digest).unwrap_err().code, "integrity_mismatch");
        // O mesmo conteúdo, gravado de novo, volta a ocupar o próprio endereço.
        assert_eq!(put_bytes(&paths, &db, &pid, "teste", b"original").unwrap(), a);
        assert_eq!(read(&paths, &db, &pid, &a.digest).unwrap(), b"original");
        assert!(std::fs::metadata(&path).unwrap().permissions().readonly());
        assert_eq!(clear_staging(&paths, &pid), 0);
    }

    #[test]
    fn rejects_invalid_digest_and_oversize() {
        let (dir, paths, db, pid) = setup();
        assert!(path_of(&paths, &pid, "../../x").is_err());
        assert!(path_of(&paths, "..", &"a".repeat(64)).is_err());
        let big = dir.path().join("grande.bin");
        std::fs::write(&big, vec![0u8; 2048]).unwrap();
        assert_eq!(put_file(&paths, &db, &pid, "t", &big, 1024).unwrap_err().code, "file_too_large");
        assert_eq!(clear_staging(&paths, &pid), 0);
        assert!(put_file(&paths, &db, &pid, "t", &big, 4096).is_ok());
    }
}
