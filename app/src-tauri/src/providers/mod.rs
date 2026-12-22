//! Adaptadores de serviços locais. Somente loopback, sem redirects, sem proxy, com timeout e teto de bytes.

pub mod comfy;
pub mod ollama;

use crate::error::{AppError, AppResult};
use std::io::Read;
use std::time::Duration;

pub const COMFY_DEFAULT: &str = "http://127.0.0.1:8188";
pub const OLLAMA_DEFAULT: &str = "http://127.0.0.1:11434";

/// Valida e normaliza um endereço de serviço local. Só aceita `http` em loopback, sem caminho nem credenciais.
pub fn loopback_base(input: &str) -> AppResult<String> {
    let refuse = |why: &str| AppError::new("endpoint_refused", format!("Endereço recusado: {why}.")).with_action("Use um endereço local como http://127.0.0.1:8188.");
    let text = input.trim();
    if text.len() > 200 {
        return Err(refuse("texto longo demais"));
    }
    let url = reqwest::Url::parse(text).map_err(|_| refuse("não é uma URL válida"))?;
    if url.scheme() != "http" {
        return Err(refuse("só http em loopback é aceito"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(refuse("credenciais na URL não são aceitas"));
    }
    if url.query().is_some() || url.fragment().is_some() || !(url.path().is_empty() || url.path() == "/") {
        return Err(refuse("informe só host e porta"));
    }
    let host = match url.host_str() {
        Some("127.0.0.1") | Some("localhost") => "127.0.0.1".to_string(),
        Some("[::1]") | Some("::1") => "[::1]".to_string(),
        _ => return Err(refuse("apenas 127.0.0.1, localhost ou [::1]")),
    };
    let port = url.port().ok_or_else(|| refuse("informe a porta"))?;
    if port == 0 {
        return Err(refuse("porta inválida"));
    }
    Ok(format!("http://{host}:{port}"))
}

pub fn client(timeout: Duration) -> AppResult<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(3))
        .timeout(timeout)
        .user_agent("VultorStudio")
        .build()
        .map_err(|e| AppError::internal("cliente HTTP local", e))
}

/// Lê o corpo com teto rígido. Mais que `max` bytes é erro.
pub fn read_limited(mut response: reqwest::blocking::Response, max: u64) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut limited = (&mut response).take(max + 1);
    limited.read_to_end(&mut out).map_err(|e| e.to_string())?;
    if out.len() as u64 > max {
        return Err("resposta maior que o limite".into());
    }
    Ok(out)
}

/// Codificação de parâmetro de consulta no estilo `application/x-www-form-urlencoded`.
pub fn form_encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => out.push(b as char),
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// Texto curto e seguro vindo de um serviço externo, para mostrar ou registrar.
pub fn sanitize(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control() || *c == ' ').take(max).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_http_is_accepted_s01() {
        assert_eq!(loopback_base("http://127.0.0.1:8188").unwrap(), "http://127.0.0.1:8188");
        assert_eq!(loopback_base(" http://localhost:11434/ ").unwrap(), "http://127.0.0.1:11434");
        assert_eq!(loopback_base("http://[::1]:8188").unwrap(), "http://[::1]:8188");
        for bad in [
            "https://127.0.0.1:8188",
            "http://192.168.0.10:8188",
            "http://exemplo.com:8188",
            "http://127.0.0.1",
            "http://127.0.0.1:8188/api",
            "http://127.0.0.1:8188?x=1",
            "http://user:pw@127.0.0.1:8188",
            "http://127.0.0.1.exemplo.com:8188",
            "http://0.0.0.0:8188",
            "file:///C:/x",
            "javascript:alert(1)",
            "",
        ] {
            assert_eq!(loopback_base(bad).unwrap_err().code, "endpoint_refused", "{bad}");
        }
    }

    #[test]
    fn form_encoding_matches_python_urlencode() {
        assert_eq!(form_encode("image A.png"), "image+A.png");
        assert_eq!(form_encode("a&b=c/ç"), "a%26b%3Dc%2F%C3%A7");
        assert_eq!(form_encode(""), "");
    }
}
