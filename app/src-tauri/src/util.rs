//! Utilidades sem estado: IDs, tempo, hash, JSON canônico, caminhos e CSV.

use crate::error::{AppError, AppResult};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn short_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

/// UTC, RFC 3339 com milissegundos.
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn now_plus_secs(secs: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(secs)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn sha256_file(path: &Path) -> std::io::Result<(String, u64)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

/// Serialização estável: chaves ordenadas, sem espaços. Base de todos os hashes de registro.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (i, key) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key).unwrap_or_default());
                out.push(':');
                write_canonical(&map[*key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&serde_json::to_string(other).unwrap_or_default()),
    }
}

pub fn hash_json(value: &Value) -> String {
    sha256_hex(canonical_json(value).as_bytes())
}

/// Nome de pasta seguro derivado de texto do usuário.
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in text.chars() {
        let mapped = match ch {
            'a'..='z' | '0'..='9' => Some(ch),
            'A'..='Z' => Some(ch.to_ascii_lowercase()),
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'Á' | 'À' | 'Â' | 'Ã' | 'Ä' => Some('a'),
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => Some('e'),
            'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Ì' | 'Î' | 'Ï' => Some('i'),
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' => Some('o'),
            'ú' | 'ù' | 'û' | 'ü' | 'Ú' | 'Ù' | 'Û' | 'Ü' => Some('u'),
            'ç' | 'Ç' => Some('c'),
            _ => None,
        };
        match mapped {
            Some(c) => {
                out.push(c);
                dash = false;
            }
            None => {
                if !dash && !out.is_empty() {
                    out.push('-');
                    dash = true;
                }
            }
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() { "peca".to_string() } else { trimmed }
}

/// Minúsculas sem acentos, para casar menções e comandos.
pub fn fold(text: &str) -> String {
    text.chars()
        .map(|ch| match ch {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'Á' | 'À' | 'Â' | 'Ã' | 'Ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' | 'Í' | 'Ì' | 'Î' | 'Ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' | 'Ú' | 'Ù' | 'Û' | 'Ü' => 'u',
            'ç' | 'Ç' => 'c',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

/// Valida texto livre vindo da UI: tamanho e ausência de caracteres de controle.
pub fn check_text(field: &str, text: &str, max_chars: usize) -> AppResult<()> {
    if text.chars().count() > max_chars {
        return Err(AppError::invalid(format!("{field} excede {max_chars} caracteres.")).with_action("Reduza o texto e envie de novo."));
    }
    if text.chars().any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t') {
        return Err(AppError::invalid(format!("{field} contém caracteres de controle.")));
    }
    Ok(())
}

pub fn check_name(field: &str, text: &str, max_chars: usize) -> AppResult<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid(format!("{field} não pode ficar vazio.")));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::invalid(format!("{field} contém caracteres de controle.")));
    }
    check_text(field, trimmed, max_chars)?;
    Ok(trimmed.to_string())
}

fn is_unc(path: &Path) -> bool {
    let text = path.to_string_lossy();
    if text.starts_with(r"\\?\UNC\") || text.starts_with(r"\\.\") {
        return true;
    }
    if text.starts_with(r"\\?\") {
        return false;
    }
    text.starts_with(r"\\") || text.starts_with("//")
}

/// Recusa UNC, traversal, links simbólicos e junctions em qualquer componente existente.
pub fn check_local_path(path: &Path) -> AppResult<PathBuf> {
    let refuse = |why: &str| AppError::new("path_refused", format!("Caminho recusado: {why}.")).with_action("Escolha um arquivo ou pasta local comum pela caixa de seleção.");
    if is_unc(path) {
        return Err(refuse("caminhos de rede não são aceitos"));
    }
    if !path.is_absolute() {
        return Err(refuse("o caminho precisa ser absoluto"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(refuse("o caminho contém “..”"));
    }
    let text = path.to_string_lossy();
    if text.contains("://") {
        return Err(refuse("URLs não são caminhos"));
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Prefix(_) | Component::RootDir) {
            continue;
        }
        if let Ok(meta) = std::fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return Err(refuse("há link simbólico ou junction no caminho"));
        }
    }
    Ok(path.to_path_buf())
}

/// `child` precisa ficar dentro de `root` depois de normalizar. Usado em toda escrita.
pub fn ensure_inside(root: &Path, child: &Path) -> AppResult<()> {
    let root_c = std::fs::canonicalize(root)?;
    let parent = child.parent().unwrap_or(child);
    let parent_c = std::fs::canonicalize(parent)?;
    if parent_c.starts_with(&root_c) { Ok(()) } else { Err(AppError::new("path_refused", "Destino fora da pasta autorizada.")) }
}

/// Célula CSV com neutralização de fórmulas (docs/PILOT.md).
pub fn csv_cell(value: &str) -> String {
    let mut text = value.replace(['\r', '\n'], " ");
    if text.starts_with(['=', '+', '-', '@', '\t']) {
        text.insert(0, '\'');
    }
    if text.contains([',', '"', ';']) || text.starts_with(' ') || text.ends_with(' ') { format!("\"{}\"", text.replace('"', "\"\"")) } else { text }
}

pub fn csv_row(cells: &[String]) -> String {
    cells.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(",")
}

pub fn srgb_to_linear(c: f64) -> f64 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

/// `#RRGGBB` validado: exatamente `#` e seis dígitos hexadecimais ASCII, sem espaço nem sinal.
/// É a mesma forma que os workers do Blender exigem.
pub fn parse_hex_color(text: &str) -> Option<[u8; 3]> {
    let bytes = text.as_bytes();
    if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    let mut out = [0u8; 3];
    for (i, slot) in out.iter_mut().enumerate() {
        // Só ASCII daqui em diante: fatiar por byte não corta nenhum caractere.
        *slot = u8::from_str_radix(&text[1 + i * 2..3 + i * 2], 16).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hex_colour_is_strict_and_never_panics() {
        assert_eq!(parse_hex_color("#255EA2"), Some([0x25, 0x5E, 0xA2]));
        assert_eq!(parse_hex_color("#abcdef"), Some([0xAB, 0xCD, 0xEF]));
        // Regressão: 7 bytes com um caractere de 2 bytes derrubava o fatiamento.
        for bad in ["#aébcd", "#ééé", " #AABBCC", "#AABBCC ", "#+a+b+c", "#-1-1-1", "#12345", "#1234567", "AABBCC#", "#GGGGGG", "", "#"] {
            assert_eq!(parse_hex_color(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn canonical_json_sorts_keys_recursively() {
        let a = json!({"b": 1, "a": {"z": [1, {"y": 2, "x": 3}], "c": null}});
        assert_eq!(canonical_json(&a), r#"{"a":{"c":null,"z":[1,{"x":3,"y":2}]},"b":1}"#);
        let b: Value = serde_json::from_str(r#"{"a":{"z":[1,{"x":3,"y":2}],"c":null},"b":1}"#).unwrap();
        assert_eq!(hash_json(&a), hash_json(&b));
    }

    #[test]
    fn csv_neutralizes_formulas() {
        assert_eq!(csv_cell("=SOMA(A1)"), "'=SOMA(A1)");
        assert_eq!(csv_cell("+1"), "'+1");
        assert_eq!(csv_cell("-2"), "'-2");
        assert_eq!(csv_cell("@x"), "'@x");
        assert_eq!(csv_cell("a,b"), "\"a,b\"");
        assert_eq!(csv_cell("diz \"oi\""), "diz \"oi\"".replace('"', "\"\"").replace("diz", "\"diz") + "\"");
        assert_eq!(csv_cell("normal"), "normal");
    }

    #[test]
    fn local_path_rules() {
        assert!(check_local_path(Path::new(r"\\servidor\pasta\a.blend")).is_err());
        assert!(check_local_path(Path::new(r"\\?\UNC\servidor\pasta\a.blend")).is_err());
        assert!(check_local_path(Path::new(r"C:\a\..\b.blend")).is_err());
        assert!(check_local_path(Path::new(r"relativo\a.blend")).is_err());
        assert!(check_local_path(Path::new("https://exemplo.com/a.blend")).is_err());
        assert!(check_local_path(Path::new(r"C:\Users\Léo d'Água\peça.blend")).is_ok());
    }

    #[test]
    fn slug_and_fold() {
        assert_eq!(slug("Estilingue de Bram ✨ nº 2"), "estilingue-de-bram-n-2");
        assert_eq!(slug("///"), "peca");
        assert_eq!(fold("Direção de ARTE"), "direcao de arte");
    }

    #[test]
    fn hex_colors() {
        assert_eq!(parse_hex_color("#255EA2"), Some([0x25, 0x5E, 0xA2]));
        assert_eq!(parse_hex_color("255EA2"), None);
        assert_eq!(parse_hex_color("#GGGGGG"), None);
    }
}
