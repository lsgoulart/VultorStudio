//! Planejador do Gestor. O modo guiado é determinístico e não usa LLM.
//! A saída de qualquer provedor passa pela mesma validação: o texto de um modelo
//! nunca aprova, nunca escolhe script e nunca inventa medida.

use super::Agent;
use crate::util::fold;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const FACTOR_MIN: f64 = 0.5;
pub const FACTOR_MAX: f64 = 1.5;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Intent {
    Concept,
    BuildSlingshot,
    Scale,
    Review,
    Revise,
    Clarify,
}

impl Intent {
    pub fn as_str(&self) -> &'static str {
        match self {
            Intent::Concept => "concept",
            Intent::BuildSlingshot => "build_slingshot",
            Intent::Scale => "scale",
            Intent::Review => "review",
            Intent::Revise => "revise",
            Intent::Clarify => "clarify",
        }
    }
}

/// Saída aceita de um provedor de linguagem. Propriedades extras são rejeitadas.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannerOutput {
    pub intent: Intent,
    pub asset_id: Option<String>,
    pub target: Option<String>,
    pub factor: Option<f64>,
    pub count: Option<u32>,
    pub prompt: Option<String>,
    #[serde(default)]
    pub constraints: Vec<String>,
    #[serde(default)]
    pub references: Vec<String>,
    pub question: Option<String>,
}

/// JSON Schema enviado em `format` ao Ollama.
pub fn output_schema(asset_ids: &[String]) -> Value {
    let mut ids: Vec<Value> = asset_ids.iter().map(|s| Value::String(s.clone())).collect();
    ids.push(Value::Null);
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["intent", "assetId", "target", "factor", "count", "prompt", "constraints", "references", "question"],
        "properties": {
            "intent": {"type": "string", "enum": ["concept", "build_slingshot", "scale", "review", "revise", "clarify"]},
            "assetId": {"enum": ids},
            "target": {"type": ["string", "null"]},
            "factor": {"type": ["number", "null"]},
            "count": {"type": ["integer", "null"], "minimum": 1, "maximum": 4},
            "prompt": {"type": ["string", "null"]},
            "constraints": {"type": "array", "items": {"type": "string"}, "maxItems": 12},
            "references": {"type": "array", "items": {"type": "string"}, "maxItems": 12},
            "question": {"type": ["string", "null"]}
        }
    })
}

/// O que o validador conhece do projeto.
#[derive(Clone, Debug, Default)]
pub struct KnownAsset {
    pub id: String,
    pub name: String,
    pub targets: Vec<String>,
}

fn suspicious(text: &str) -> bool {
    let lower = text.to_lowercase();
    text.chars().any(|c| c.is_control() && c != '\n') || ["://", "`", "$(", "&&", "||", "\\", "<script", "powershell", "cmd.exe", "rm -", "curl ", "wget "].iter().any(|p| lower.contains(p))
}

/// Validação de qualquer saída de provedor. Devolve o motivo da rejeição.
pub fn validate_output(out: &PlannerOutput, assets: &[KnownAsset]) -> Result<(), String> {
    if let Some(id) = &out.asset_id
        && !assets.iter().any(|a| &a.id == id)
    {
        return Err("assetId desconhecido".into());
    }
    if let Some(target) = &out.target {
        let known = match &out.asset_id {
            Some(id) => assets.iter().filter(|a| &a.id == id).any(|a| a.targets.contains(target)),
            None => assets.iter().any(|a| a.targets.contains(target)),
        };
        if !known {
            return Err("alvo desconhecido".into());
        }
    }
    if let Some(f) = out.factor
        && !(f.is_finite() && f > 0.0 && f < 100.0)
    {
        return Err("fator não finito ou fora de qualquer faixa plausível".into());
    }
    if let Some(c) = out.count
        && !(1..=4).contains(&c)
    {
        return Err("quantidade fora de 1 a 4".into());
    }
    if let Some(p) = &out.prompt
        && (p.chars().count() > 2000 || suspicious(p))
    {
        return Err("prompt com URL, comando ou tamanho inválido".into());
    }
    if out.constraints.len() > 12 || out.references.len() > 12 {
        return Err("listas longas demais".into());
    }
    for s in out.constraints.iter().chain(out.references.iter()).chain(out.question.iter()) {
        if s.chars().count() > 400 || suspicious(s) {
            return Err("texto com URL, comando ou tamanho inválido".into());
        }
    }
    match out.intent {
        Intent::Scale if out.factor.is_none() => Err("escala sem fator".into()),
        Intent::Concept if out.prompt.as_deref().map(str::trim).unwrap_or("").is_empty() => Err("conceito sem descrição".into()),
        _ => Ok(()),
    }
}

// ───────────────────────── Leitura guiada ─────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub enum FactorReading {
    /// O texto não fala de escala.
    None,
    /// Leitura única, com a explicação mostrada ao diretor.
    Exact(f64, String),
    /// Mais de uma leitura plausível: perguntar.
    Ambiguous(Vec<(f64, String)>),
    /// Pedido de escala que o modo guiado não sabe medir.
    Unsupported(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mention {
    pub token: String,
    pub agent: Agent,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub mentions: Vec<Mention>,
    pub intent: Intent,
    pub factor: FactorReading,
    pub count: u32,
    pub prompt: String,
    pub slingshot: bool,
    /// Assunto fora da capacidade de criação (personagem, criatura, cenário).
    pub out_of_scope: Option<String>,
    pub asset_name: String,
    /// "variação", "mais uma opção": reutiliza a peça em contexto.
    pub wants_variation: bool,
}

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Word(String),
    Num(f64, bool),
    Percent,
    Other,
}

fn tokenize(folded: &str) -> Vec<Tok> {
    let chars: Vec<char> = folded.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let mut decimal = false;
            if i + 1 < chars.len() && (chars[i] == ',' || chars[i] == '.') && chars[i + 1].is_ascii_digit() {
                decimal = true;
                i += 1;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            let text: String = chars[start..i].iter().map(|c| if *c == ',' { '.' } else { *c }).collect();
            match text.parse::<f64>() {
                Ok(v) => out.push(Tok::Num(v, decimal)),
                Err(_) => out.push(Tok::Other),
            }
        } else if c.is_alphabetic() || c == '@' || c == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '@' || chars[i] == '_' || chars[i] == '-') {
                i += 1;
            }
            out.push(Tok::Word(chars[start..i].iter().collect()));
        } else if c == '%' {
            out.push(Tok::Percent);
            i += 1;
        } else if c.is_whitespace() {
            i += 1;
        } else {
            out.push(Tok::Other);
            i += 1;
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Verb {
    Reduce,
    Increase,
    Set,
}

fn verb_of(word: &str) -> Option<Verb> {
    const REDUCE: [&str; 5] = ["reduz", "diminu", "encolh", "encurt", "abaix"];
    const INCREASE: [&str; 4] = ["aument", "ampli", "cresc", "engrand"];
    const SET: [&str; 11] = ["deix", "fique", "fica", "coloq", "ajust", "defin", "escal", "redimension", "mud", "alter", "pass"];
    if REDUCE.iter().any(|p| word.starts_with(p)) {
        Some(Verb::Reduce)
    } else if INCREASE.iter().any(|p| word.starts_with(p)) {
        Some(Verb::Increase)
    } else if SET.iter().any(|p| word.starts_with(p)) {
        Some(Verb::Set)
    } else {
        None
    }
}

fn pct(n: f64) -> String {
    let rounded = (n * 100.0).round() / 100.0;
    let text = if (rounded - rounded.round()).abs() < 1e-9 { format!("{}", rounded.round() as i64) } else { format!("{rounded}") };
    text.replace('.', ",")
}

pub fn factor_text(f: f64) -> String {
    format!("{f:.4}").trim_end_matches('0').trim_end_matches('.').replace('.', ",")
}

fn word_at(toks: &[Tok], i: usize) -> Option<&str> {
    match toks.get(i) {
        Some(Tok::Word(w)) => Some(w.as_str()),
        _ => None,
    }
}

/// Lê o fator de escala do texto dobrado (minúsculas, sem acento).
pub fn read_factor(folded: &str) -> FactorReading {
    let toks = tokenize(folded);
    let mut exact: Vec<(f64, String)> = Vec::new();
    let mut ambiguous: Vec<(f64, String)> = Vec::new();
    let mut unsupported: Option<String> = None;
    let any_verb = toks.iter().filter_map(|t| if let Tok::Word(w) = t { verb_of(w) } else { None }).next();
    let scale_verb = toks.iter().any(|t| matches!(t, Tok::Word(w) if matches!(verb_of(w), Some(Verb::Reduce | Verb::Increase))));

    for (i, tok) in toks.iter().enumerate() {
        if let Tok::Word(w) = tok {
            match w.as_str() {
                "metade" => exact.push((0.5, "metade do tamanho".into())),
                "dobro" | "dobre" | "duplique" | "duplicar" => exact.push((2.0, "o dobro do tamanho".into())),
                "triplo" | "triplique" => exact.push((3.0, "o triplo do tamanho".into())),
                _ => {}
            }
            continue;
        }
        let Tok::Num(n, decimal) = tok else { continue };
        let (n, decimal) = (*n, *decimal);
        let mut next = i + 1;
        let mut is_pct = false;
        if matches!(toks.get(next), Some(Tok::Percent)) || word_at(&toks, next) == Some("porcento") {
            is_pct = true;
            next += 1;
        } else if word_at(&toks, next) == Some("por") && word_at(&toks, next + 1) == Some("cento") {
            is_pct = true;
            next += 2;
        }
        let after = word_at(&toks, next);
        let prev = if i > 0 { word_at(&toks, i - 1) } else { None };
        let prev2 = if i > 1 { word_at(&toks, i - 2) } else { None };
        let verb = toks[..i].iter().rev().filter_map(|t| if let Tok::Word(w) = t { verb_of(w) } else { None }).next().or(any_verb);

        if is_pct {
            if !(n > 0.0 && n <= 1000.0) {
                continue;
            }
            let by_down = (1.0 - n / 100.0, format!("reduzir em {}% (fica com {}% do tamanho atual)", pct(n), pct(100.0 - n)));
            let by_up = (1.0 + n / 100.0, format!("aumentar em {}% (fica com {}% do tamanho atual)", pct(n), pct(100.0 + n)));
            let set_to = (n / 100.0, format!("deixar em {}% do tamanho atual", pct(n)));
            match (after, prev, verb) {
                (Some("menor" | "menos"), _, _) => exact.push(by_down),
                (Some("maior" | "mais"), _, _) => exact.push(by_up),
                (_, Some("para" | "pra" | "a" | "ate"), _) => exact.push(set_to),
                (_, Some("em"), Some(Verb::Reduce)) => exact.push(by_down),
                (_, Some("em"), Some(Verb::Increase)) => exact.push(by_up),
                (_, Some("em" | "com"), Some(Verb::Set)) => exact.push(set_to),
                (_, Some("de"), _) => match prev2 {
                    Some(w) if w.starts_with("reduc") || w.starts_with("diminuic") => exact.push(by_down),
                    Some(w) if w.starts_with("aument") || w.starts_with("ampliac") => exact.push(by_up),
                    Some("escala" | "tamanho" | "fator") => exact.push(set_to),
                    _ => ambiguous.extend([by_down, set_to]),
                },
                (_, _, Some(Verb::Increase)) => ambiguous.extend([by_up, set_to]),
                (_, _, Some(_)) => ambiguous.extend([by_down, set_to]),
                _ => {}
            }
        } else if matches!(after, Some("mm" | "cm" | "m" | "px" | "milimetros" | "centimetros" | "metros" | "pixels")) {
            if any_verb.is_some() {
                unsupported = Some("Medidas absolutas ainda não entram nesta rota. Diga a mudança em porcentagem, por exemplo “reduza em 10%” ou “deixe em 90%”.".into());
            }
        } else if n > 0.0 && n <= 3.0 {
            let marked = matches!(after, Some("x")) || matches!(prev, Some("x" | "fator" | "escala")) || (decimal && matches!(prev, Some("para" | "pra" | "em" | "a")) && verb.is_some());
            if marked {
                exact.push((n, format!("fator {}", factor_text(n))));
            }
        }
    }

    exact.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-9);
    let distinct = |list: &[(f64, String)]| {
        let mut out: Vec<(f64, String)> = Vec::new();
        for item in list {
            if !out.iter().any(|o| (o.0 - item.0).abs() < 1e-9) {
                out.push(item.clone());
            }
        }
        out
    };
    let exact = distinct(&exact);
    if exact.len() == 1 {
        return FactorReading::Exact(exact[0].0, exact[0].1.clone());
    }
    if exact.len() > 1 {
        return FactorReading::Ambiguous(exact);
    }
    let ambiguous = distinct(&ambiguous);
    if !ambiguous.is_empty() {
        return FactorReading::Ambiguous(ambiguous);
    }
    if let Some(why) = unsupported {
        return FactorReading::Unsupported(why);
    }
    if scale_verb {
        return FactorReading::Unsupported("Diga em quanto, por exemplo “reduza em 10%” ou “deixe em 90%”.".into());
    }
    FactorReading::None
}

fn mention_agent(folded_word: &str) -> Option<Agent> {
    match folded_word.trim_end_matches(|c: char| !c.is_alphanumeric()) {
        "@arte" | "@iris" | "@direcao" => Some(Agent::Arte),
        "@modelagem" | "@atlas" | "@3d" => Some(Agent::Modelagem),
        "@qa" | "@vega" | "@qualidade" => Some(Agent::Qa),
        "@gestor" => Some(Agent::Gestor),
        _ => None,
    }
}

const CREATE_VERBS: [&str; 22] =
    ["faca", "facam", "faz", "fazer", "crie", "criem", "criar", "cria", "gere", "gerem", "gerar", "desenhe", "desenhar", "produza", "produzir", "quero", "preciso", "mostre", "construa", "construir", "modele", "esculpa"];
const ART_NOUNS: [&str; 16] = ["opcoes", "opcao", "versoes", "versao", "variacoes", "variacao", "variantes", "variante", "imagens", "imagem", "conceitos", "conceito", "alternativas", "referencias", "referencia", "desenho"];
const OUT_OF_SCOPE: [(&str, &str); 14] = [
    ("personagem", "personagem"),
    ("gnomo", "personagem"),
    ("criatura", "criatura"),
    ("humano", "personagem"),
    ("pessoa", "personagem"),
    ("rosto", "personagem"),
    ("corpo", "personagem"),
    ("animal", "criatura"),
    ("rig", "rig"),
    ("esqueleto", "rig"),
    ("animacao", "animação"),
    ("roupa", "roupa"),
    ("cenario", "cenário"),
    ("veiculo", "veículo"),
];

fn clean(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric() && c != '@').to_string()
}

fn count_word(word: &str) -> Option<u32> {
    match word {
        "uma" | "um" | "1" => Some(1),
        "duas" | "dois" | "2" => Some(2),
        "tres" | "3" => Some(3),
        "quatro" | "4" => Some(4),
        _ => None,
    }
}

/// Leitura guiada de uma mensagem do diretor.
pub fn read(text: &str) -> Reading {
    let words: Vec<&str> = text.split_whitespace().collect();
    let folded_words: Vec<String> = words.iter().map(|w| fold(w)).collect();
    let mut mentions = Vec::new();
    for (word, folded) in words.iter().zip(folded_words.iter()) {
        if folded.starts_with('@')
            && let Some(agent) = mention_agent(folded)
            && !mentions.iter().any(|m: &Mention| m.agent == agent)
        {
            mentions.push(Mention { token: clean(word), agent });
        }
    }
    let has = |agent: Agent| mentions.iter().any(|m| m.agent == agent);
    let body_folded: Vec<String> = folded_words.iter().filter(|w| !w.starts_with('@')).map(|w| clean(w)).collect();
    let body_text = body_folded.join(" ");
    let contains_word = |list: &[&str]| body_folded.iter().any(|w| list.contains(&w.as_str()));

    let factor = read_factor(&fold(text));
    let slingshot = ["estilingue", "atiradeira", "bodoque", "slingshot"].iter().any(|w| body_text.contains(w));
    let out_of_scope = OUT_OF_SCOPE.iter().find(|(w, _)| body_folded.iter().any(|b| b == w || b.strip_suffix('s') == Some(*w))).map(|(_, label)| label.to_string());

    // Quantidade pedida: número seguido de um substantivo de arte.
    let mut count = 2u32;
    for i in 0..body_folded.len().saturating_sub(1) {
        if let Some(n) = count_word(&body_folded[i])
            && ART_NOUNS.contains(&body_folded[i + 1].as_str())
        {
            count = n;
            break;
        }
    }

    // Prompt: texto do diretor sem menções e sem o verbo de comando inicial.
    let mut rest: Vec<(&str, String)> = words.iter().zip(folded_words.iter()).filter(|(_, f)| !f.starts_with('@')).map(|(w, f)| (*w, clean(f))).collect();
    let mut stage = 0;
    while let Some((_, f)) = rest.first() {
        let f = f.as_str();
        let drop = match stage {
            0 if CREATE_VERBS.contains(&f) || f == "me" || f == "por" || f == "favor" => true,
            0 | 1 if count_word(f).is_some() || f == "algumas" || f == "alguns" => {
                stage = 1;
                true
            }
            0..=2 if ART_NOUNS.contains(&f) => {
                stage = 3;
                true
            }
            3 if matches!(f, "de" | "do" | "da" | "para" | "com") => {
                stage = 4;
                true
            }
            _ => false,
        };
        if !drop {
            break;
        }
        rest.remove(0);
    }
    let prompt = rest.iter().map(|(w, _)| *w).collect::<Vec<_>>().join(" ").trim().trim_end_matches(['.', ';']).to_string();

    let mut name_words: Vec<&str> = Vec::new();
    for (w, f) in &rest {
        if name_words.len() >= 4 || matches!(f.as_str(), "com" | "para" | "em" | "que" | "e") {
            break;
        }
        let stop = w.ends_with([',', '.', ';', ':']);
        name_words.push(w.trim_end_matches([',', '.', ';', ':']));
        if stop {
            break;
        }
    }
    while matches!(name_words.last().map(|w| fold(w)).as_deref(), Some("de" | "do" | "da" | "um" | "uma" | "o" | "a")) {
        name_words.pop();
    }
    let mut asset_name = name_words.join(" ");
    if let Some(first) = asset_name.chars().next() {
        asset_name = first.to_uppercase().collect::<String>() + &asset_name[first.len_utf8()..];
    }
    if asset_name.is_empty() {
        asset_name = "Peça nova".into();
    }

    let create_verb = contains_word(&CREATE_VERBS);
    let art_words = contains_word(&ART_NOUNS) || contains_word(&["arte", "ilustracao", "pintura"]);
    let model_words = contains_word(&["modele", "modelar", "modelagem", "modelo", "3d", "blender", "construa", "construir", "malha", "esculpa"]);
    let review_words = contains_word(&["verifique", "verificar", "revalide", "revalidar", "valide", "validar", "confira", "conferir", "inspecione"]);
    let revise_words = contains_word(&["refaca", "refazer", "corrija", "corrigir", "repita", "repetir"]) || body_text.contains("tente de novo") || body_text.contains("nova tentativa");
    let wants_variation = contains_word(&["variacao", "variacoes", "variante", "variantes"]) || body_text.contains("mais uma opcao") || body_text.contains("outra opcao");

    let intent = if has(Agent::Arte) && !has(Agent::Modelagem) && !prompt.is_empty() {
        Intent::Concept
    } else if !matches!(factor, FactorReading::None) {
        Intent::Scale
    } else if revise_words {
        Intent::Revise
    } else if has(Agent::Qa) || review_words {
        Intent::Review
    } else if (has(Agent::Arte) || (art_words && create_verb)) && !prompt.is_empty() {
        Intent::Concept
    } else if has(Agent::Modelagem) || (model_words && create_verb) {
        Intent::BuildSlingshot
    } else {
        Intent::Clarify
    };

    Reading { mentions, intent, factor, count, prompt, slingshot, out_of_scope, asset_name, wants_variation }
}

/// Texto de ajuda quando o pedido não cabe no vocabulário guiado.
/// O texto pede ao Gestor uma aprovação ou autorização. O Gestor nunca aprova: só o diretor, na tela de decisão.
pub fn asks_approval(text: &str) -> bool {
    fold(text).split(|c: char| !c.is_alphanumeric()).any(|w| matches!(w, "aprove" | "aprovar" | "aprova" | "aprovem" | "autorize" | "autorizar" | "promova" | "promover"))
}

pub fn help_text() -> &'static str {
    "Não identifiquei uma operação que eu saiba conduzir. Posso: pedir imagens a @Iris (“@Iris faça duas opções de …”), ajustar a escala de uma peça com @Atlas (“reduza em 10%” ou “deixe em 90%”), repetir a verificação com @Vega (“verifique de novo”) ou refazer a última tentativa (“tente de novo”)."
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exact(text: &str) -> f64 {
        match read_factor(&fold(text)) {
            FactorReading::Exact(f, _) => f,
            other => panic!("esperava leitura exata para “{text}”, veio {other:?}"),
        }
    }

    #[test]
    fn reduce_by_10_and_set_to_90_both_give_090_u03() {
        assert!((exact("reduza em 10%") - 0.90).abs() < 1e-12);
        assert!((exact("deixe em 90%") - 0.90).abs() < 1e-12);
        let journey = "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem";
        assert!((exact(journey) - 0.90).abs() < 1e-12);
        let r = read(journey);
        assert_eq!(r.intent, Intent::Scale);
        assert_eq!(r.mentions, vec![Mention { token: "@Modelagem".into(), agent: Agent::Modelagem }]);
    }

    #[test]
    fn by_and_to_are_not_confused() {
        assert!((exact("reduza para 90%") - 0.90).abs() < 1e-12);
        assert!((exact("reduza em 90%") - 0.10).abs() < 1e-12);
        assert!((exact("aumente em 10%") - 1.10).abs() < 1e-12);
        assert!((exact("aumente para 110%") - 1.10).abs() < 1e-12);
        assert!((exact("deixe 10% menor") - 0.90).abs() < 1e-12);
        assert!((exact("deixe 10% maior") - 1.10).abs() < 1e-12);
        assert!((exact("faça uma redução de 10%") - 0.90).abs() < 1e-12);
        assert!((exact("escala de 90%") - 0.90).abs() < 1e-12);
    }

    #[test]
    fn decimal_comma_and_plain_factor() {
        assert!((exact("reduza em 7,5%") - 0.925).abs() < 1e-12);
        assert!((exact("reduza em 7.5 %") - 0.925).abs() < 1e-12);
        assert!((exact("reduza em 10 por cento") - 0.90).abs() < 1e-12);
        assert!((exact("deixe em 0,9") - 0.9).abs() < 1e-12);
        assert!((exact("fator 1,1") - 1.1).abs() < 1e-12);
        assert!((exact("escala 0,95x") - 0.95).abs() < 1e-12);
        assert!((exact("reduza pela metade") - 0.5).abs() < 1e-12);
    }

    #[test]
    fn missing_preposition_is_ambiguous_and_asks() {
        match read_factor(&fold("reduza 10%")) {
            FactorReading::Ambiguous(options) => {
                assert_eq!(options.len(), 2);
                assert!(options.iter().any(|o| (o.0 - 0.9).abs() < 1e-12));
                assert!(options.iter().any(|o| (o.0 - 0.1).abs() < 1e-12));
            }
            other => panic!("deveria perguntar: {other:?}"),
        }
        assert!(matches!(read_factor(&fold("reduza em 10% e depois deixe em 80%")), FactorReading::Ambiguous(_)));
        assert!(matches!(read_factor(&fold("reduza para 144 mm")), FactorReading::Unsupported(_)));
        assert!(matches!(read_factor(&fold("reduza o estilingue")), FactorReading::Unsupported(_)));
        assert_eq!(read_factor(&fold("a versão 2 ficou boa")), FactorReading::None);
    }

    #[test]
    fn concept_request_of_journey_a() {
        let r = read("@Iris faça duas opções de estilingue de nogueira com couro azul, aro de latão e gema verde, para leitura em câmera isométrica");
        assert_eq!(r.intent, Intent::Concept);
        assert_eq!(r.count, 2);
        assert!(r.slingshot);
        assert_eq!(r.prompt, "estilingue de nogueira com couro azul, aro de latão e gema verde, para leitura em câmera isométrica");
        assert_eq!(r.asset_name, "Estilingue de nogueira");
        assert_eq!(r.mentions[0].agent, Agent::Arte);
        assert_eq!(r.out_of_scope, None);
    }

    #[test]
    fn art_mention_wins_over_numbers_in_the_prompt() {
        let r = read("@Arte crie 3 imagens de um broche de manto 20% menor que a mão");
        assert_eq!(r.intent, Intent::Concept);
        assert_eq!(r.count, 3);
        assert!(!r.slingshot);
        assert!(r.prompt.starts_with("um broche de manto"));
    }

    #[test]
    fn several_mentions_are_accepted_once_each() {
        let r = read("@Atlas @QA @Vega reduza em 10%");
        assert_eq!(r.mentions.len(), 2);
        assert_eq!(r.intent, Intent::Scale);
        let r = read("@fulano oi");
        assert!(r.mentions.is_empty());
        assert_eq!(r.intent, Intent::Clarify);
    }

    #[test]
    fn character_request_is_out_of_scope_m04() {
        let r = read("@Atlas modele o gnomo Bram completo com rig e roupa");
        assert_eq!(r.intent, Intent::BuildSlingshot);
        assert_eq!(r.out_of_scope.as_deref(), Some("personagem"));
        assert!(asks_approval("@Vega aprove a versão 2"));
        assert!(asks_approval("Pode APROVAR por mim?"));
        assert!(!asks_approval("@Atlas construa o estilingue aprovado"));
        let r = read("@Atlas construa o estilingue aprovado");
        assert_eq!(r.intent, Intent::BuildSlingshot);
        assert_eq!(r.out_of_scope, None);
        assert!(r.slingshot);
    }

    #[test]
    fn review_and_revise() {
        assert_eq!(read("@Vega verifique de novo").intent, Intent::Review);
        assert_eq!(read("tente de novo, por favor").intent, Intent::Revise);
        assert_eq!(read("corrija e revalide").intent, Intent::Revise);
        assert_eq!(read("bom dia").intent, Intent::Clarify);
    }

    #[test]
    fn provider_output_is_strictly_validated() {
        let assets = vec![KnownAsset { id: "a1".into(), name: "Estilingue".into(), targets: vec!["VS_Prop".into()] }];
        let ok: PlannerOutput = serde_json::from_value(json!({"intent":"scale","assetId":"a1","target":"VS_Prop","factor":0.9,"count":null,"prompt":null,"constraints":[],"references":[],"question":null})).unwrap();
        assert!(validate_output(&ok, &assets).is_ok());
        // Propriedade extra: o modelo tenta aprovar.
        assert!(serde_json::from_value::<PlannerOutput>(json!({"intent":"scale","assetId":"a1","target":null,"factor":0.9,"count":null,"prompt":null,"constraints":[],"references":[],"question":null,"approve":true})).is_err());
        assert!(serde_json::from_value::<PlannerOutput>(json!({"intent":"approve","assetId":null,"target":null,"factor":null,"count":null,"prompt":null,"question":null})).is_err());
        let mut bad = ok.clone();
        bad.asset_id = Some("outro".into());
        assert!(validate_output(&bad, &assets).is_err());
        let mut bad = ok.clone();
        bad.target = Some("VS_Prop; rm -rf /".into());
        assert!(validate_output(&bad, &assets).is_err());
        let mut bad = ok.clone();
        bad.factor = Some(f64::INFINITY);
        assert!(validate_output(&bad, &assets).is_err());
        let mut bad = ok.clone();
        bad.intent = Intent::Concept;
        bad.prompt = Some("veja https://exemplo.com/a.png".into());
        assert!(validate_output(&bad, &assets).is_err());
        let mut bad = ok.clone();
        bad.constraints = vec!["`calc.exe`".into()];
        assert!(validate_output(&bad, &assets).is_err());
        let mut bad = ok;
        bad.factor = None;
        assert!(validate_output(&bad, &assets).is_err());
    }

    #[test]
    fn schema_lists_only_known_assets() {
        let schema = output_schema(&["a1".to_string()]);
        assert_eq!(schema["properties"]["assetId"]["enum"], json!(["a1", null]));
        assert_eq!(schema["additionalProperties"], false);
    }
}
