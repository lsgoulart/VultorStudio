//! Critérios de QA. O Rust define regras e limites, sela a entrada do verificador
//! e recalcula cada veredito a partir dos números do laudo. Texto de worker nunca aprova.

use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Comparator {
    AbsDiffLe,
    Le,
    Ge,
    Zero,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Pass,
    Fail,
    Inconclusive,
}

impl Verdict {
    pub fn as_str(&self) -> &'static str {
        match self {
            Verdict::Pass => "pass",
            Verdict::Fail => "fail",
            Verdict::Inconclusive => "inconclusive",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub label: String,
    pub unit: String,
    pub comparator: Comparator,
    pub expected: f64,
    pub limit: f64,
    pub mandatory: bool,
    pub action: String,
}

fn rule(id: &str, label: &str, unit: &str, comparator: Comparator, expected: f64, limit: f64, action: &str) -> Rule {
    Rule { id: id.to_string(), label: label.to_string(), unit: unit.to_string(), comparator, expected, limit, mandatory: true, action: action.to_string() }
}

pub const RATIO_TOL: f64 = 0.01;
pub const ANCHOR_MM: f64 = 2.0;
pub const VERTEX_MM: f64 = 2.0;
pub const GLB_MM: f64 = 0.1;
pub const HEIGHT_MM: f64 = 1.0;
pub const SPAN_MM: f64 = 2.0;
pub const COLOR_CHANNEL: f64 = 2.0;
pub const MIN_DEPTH_MM: f64 = 5.0;

const FIX_FROM_BASE: &str = "Corrigir e revalidar a partir da base intacta.";
const NEW_ATTEMPT: &str = "Gerar nova tentativa. A base não foi alterada.";
const BACK_TO_ART: &str = "Rever marcações ou cores na ficha de Arte e aprovar nova revisão.";

/// Regras do ajuste de escala em torno do apoio.
pub fn scale_rules(factor: f64) -> Vec<Rule> {
    use Comparator::*;
    vec![
        rule("scale.ratio", "Escala alvo", "razão", AbsDiffLe, factor, RATIO_TOL, FIX_FROM_BASE),
        rule("anchor.displacement", "Deslocamento do apoio", "mm", Le, 0.0, ANCHOR_MM, FIX_FROM_BASE),
        rule("geometry.vertex_error", "Erro máximo por vértice", "mm", Le, 0.0, VERTEX_MM, FIX_FROM_BASE),
        rule("topology.preserved", "Topologia preservada", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("uv.preserved", "UV preservada", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("materials.preserved", "Materiais preservados", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("protected.objects", "Demais objetos intactos", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("camera.preserved", "Câmera preservada", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("lights.preserved", "Luzes preservadas", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("pose.frame", "Pose, frame e unidades", "diferenças", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("mesh.integrity", "Integridade da malha", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("glb.roundtrip", "GLB reimportado", "mm", Le, 0.0, GLB_MM, NEW_ATTEMPT),
    ]
}

/// Regras da criação da família estilingue a partir da ficha aprovada.
pub fn create_rules(height_mm: f64, span_mm: f64, budget_triangles: f64) -> Vec<Rule> {
    use Comparator::*;
    vec![
        rule("create.height", "Altura avaliada", "mm", AbsDiffLe, height_mm, HEIGHT_MM, BACK_TO_ART),
        rule("create.span", "Vão entre as pontas", "mm", AbsDiffLe, span_mm, SPAN_MM, BACK_TO_ART),
        rule("create.colors", "Cores dos materiais", "/255", Le, 0.0, COLOR_CHANNEL, BACK_TO_ART),
        rule("create.budget", "Orçamento de triângulos", "triângulos", Le, budget_triangles, budget_triangles, NEW_ATTEMPT),
        rule("create.volume", "Volume real, não plano", "mm", Ge, MIN_DEPTH_MM, MIN_DEPTH_MM, NEW_ATTEMPT),
        rule("create.parts", "Partes editáveis no fonte", "partes", Ge, 1.0, 1.0, NEW_ATTEMPT),
        rule("mesh.finite", "Coordenadas finitas", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("mesh.faces", "Faces válidas", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("mesh.duplicates", "Sem faces duplicadas", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("mesh.open_edges", "Sem bordas abertas", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("uv.valid", "UV válida", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
        rule("glb.roundtrip", "GLB reimportado", "mm", Le, 0.0, GLB_MM, NEW_ATTEMPT),
        rule("glb.axes", "Eixos do GLB", "defeitos", Zero, 0.0, 0.0, NEW_ATTEMPT),
    ]
}

pub fn rules_hash(rules: &[Rule]) -> String {
    util::hash_json(&serde_json::to_value(rules).unwrap_or(Value::Null))
}

const EPS: f64 = 1e-9;

/// Veredito numérico. Limites inclusivos: 2,00 passa e 2,01 reprova.
pub fn judge(rule: &Rule, measured: f64) -> Verdict {
    if !measured.is_finite() {
        return Verdict::Inconclusive;
    }
    let ok = match rule.comparator {
        Comparator::AbsDiffLe => (measured - rule.expected).abs() <= rule.limit + EPS,
        Comparator::Le => measured <= rule.limit + EPS,
        Comparator::Ge => measured >= rule.limit - EPS,
        Comparator::Zero => measured == 0.0,
    };
    if ok { Verdict::Pass } else { Verdict::Fail }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub rule_id: String,
    pub label: String,
    pub expected: f64,
    pub measured: f64,
    pub unit: String,
    pub limit: f64,
    pub mandatory: bool,
    pub verdict: Verdict,
    pub evidence: String,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ReportError {
    /// O laudo não é o esperado: regra ausente, duplicada, desconhecida, número inválido
    /// ou veredito do worker mais brando que o número. Sempre falha técnica.
    Invalid(String),
}

impl std::fmt::Display for ReportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ReportError::Invalid(why) => write!(f, "{why}"),
        }
    }
}

/// Valida `checks` do laudo contra o conjunto de regras selado.
/// Exige cada regra exatamente uma vez. Uma lista vazia jamais é aprovação.
pub fn evaluate(rules: &[Rule], checks: &Value) -> Result<Vec<CheckResult>, ReportError> {
    let list = checks.as_array().ok_or_else(|| ReportError::Invalid("laudo sem lista de verificações".into()))?;
    if rules.is_empty() {
        return Err(ReportError::Invalid("conjunto de regras vazio".into()));
    }
    let mut out = Vec::with_capacity(rules.len());
    for rule in rules {
        let matches: Vec<&Value> = list.iter().filter(|c| c.get("id").and_then(Value::as_str) == Some(rule.id.as_str())).collect();
        if matches.is_empty() {
            return Err(ReportError::Invalid(format!("regra obrigatória ausente: {}", rule.id)));
        }
        if matches.len() > 1 {
            return Err(ReportError::Invalid(format!("regra duplicada: {}", rule.id)));
        }
        let check = matches[0];
        let measured = check.get("measured").and_then(Value::as_f64).filter(|v| v.is_finite()).ok_or_else(|| ReportError::Invalid(format!("medida ausente ou não finita em {}", rule.id)))?;
        let worker = match check.get("verdict").and_then(Value::as_str) {
            Some("pass") => Verdict::Pass,
            Some("fail") => Verdict::Fail,
            Some("inconclusive") => Verdict::Inconclusive,
            _ => return Err(ReportError::Invalid(format!("veredito inválido em {}", rule.id))),
        };
        let numeric = judge(rule, measured);
        let verdict = match (worker, numeric) {
            (Verdict::Inconclusive, _) | (_, Verdict::Inconclusive) => Verdict::Inconclusive,
            (Verdict::Pass, Verdict::Fail) => {
                return Err(ReportError::Invalid(format!("laudo inconsistente em {}: número fora do limite com veredito de aprovação", rule.id)));
            }
            (Verdict::Fail, _) => Verdict::Fail,
            (Verdict::Pass, Verdict::Pass) => Verdict::Pass,
        };
        let evidence: String = check.get("evidence").and_then(Value::as_str).unwrap_or("").chars().take(600).collect();
        out.push(CheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            expected: rule.expected,
            measured,
            unit: rule.unit.clone(),
            limit: rule.limit,
            mandatory: rule.mandatory,
            verdict,
            evidence,
            action: if verdict == Verdict::Pass { String::new() } else { rule.action.clone() },
        });
    }
    for check in list {
        let id = check.get("id").and_then(Value::as_str).unwrap_or("");
        if !rules.iter().any(|r| r.id == id) {
            return Err(ReportError::Invalid(format!("verificação fora do conjunto selado: {id}")));
        }
    }
    Ok(out)
}

/// `pass` só com todas as obrigatórias aprovadas. Inconclusiva obrigatória bloqueia.
pub fn overall(results: &[CheckResult]) -> Verdict {
    if results.is_empty() {
        return Verdict::Inconclusive;
    }
    let mandatory = results.iter().filter(|r| r.mandatory);
    let mut inconclusive = false;
    for r in mandatory {
        match r.verdict {
            Verdict::Fail => return Verdict::Fail,
            Verdict::Inconclusive => inconclusive = true,
            Verdict::Pass => {}
        }
    }
    if inconclusive { Verdict::Inconclusive } else { Verdict::Pass }
}

/// Limites enviados ao verificador de escala (mesma fonte das regras).
pub fn scale_limits() -> Value {
    json!({"ratioTol": RATIO_TOL, "anchorMm": ANCHOR_MM, "vertexMm": VERTEX_MM, "glbMm": GLB_MM})
}

pub fn create_limits() -> Value {
    json!({"heightMm": HEIGHT_MM, "spanMm": SPAN_MM, "colorChannel": COLOR_CHANNEL, "glbMm": GLB_MM})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn passing_checks(rules: &[Rule]) -> Vec<Value> {
        rules
            .iter()
            .map(|r| {
                let measured = match r.comparator {
                    Comparator::AbsDiffLe => r.expected,
                    Comparator::Le => 0.0,
                    Comparator::Ge => r.limit + 1.0,
                    Comparator::Zero => 0.0,
                };
                json!({"id": r.id, "measured": measured, "expected": r.expected, "limit": r.limit, "verdict": "pass", "evidence": "ok"})
            })
            .collect()
    }

    #[test]
    fn anchor_boundary_is_inclusive_b03() {
        let rules = scale_rules(1.10);
        let anchor = rules.iter().find(|r| r.id == "anchor.displacement").unwrap();
        assert_eq!(judge(anchor, 2.00), Verdict::Pass);
        assert_eq!(judge(anchor, 2.01), Verdict::Fail);
        assert_eq!(judge(anchor, 2.0000000001), Verdict::Pass);
        assert_eq!(judge(anchor, f64::NAN), Verdict::Inconclusive);
    }

    #[test]
    fn ratio_accepts_089_to_091_inclusive_b01() {
        let rules = scale_rules(0.90);
        let ratio = &rules[0];
        assert_eq!(judge(ratio, 0.89), Verdict::Pass);
        assert_eq!(judge(ratio, 0.91), Verdict::Pass);
        assert_eq!(judge(ratio, 0.8899), Verdict::Fail);
        assert_eq!(judge(ratio, 0.9101), Verdict::Fail);
    }

    #[test]
    fn full_passing_report_passes() {
        let rules = scale_rules(0.9);
        let checks = Value::Array(passing_checks(&rules));
        let results = evaluate(&rules, &checks).unwrap();
        assert_eq!(results.len(), rules.len());
        assert_eq!(overall(&results), Verdict::Pass);
    }

    #[test]
    fn empty_missing_duplicate_and_unknown_are_invalid_b05() {
        let rules = scale_rules(0.9);
        assert!(evaluate(&rules, &json!([])).is_err());
        assert!(evaluate(&rules, &json!(null)).is_err());
        assert!(evaluate(&[], &json!([])).is_err());
        let mut missing = passing_checks(&rules);
        missing.remove(3);
        assert!(evaluate(&rules, &Value::Array(missing)).unwrap_err().to_string().contains("ausente"));
        let mut dup = passing_checks(&rules);
        dup.push(dup[0].clone());
        assert!(evaluate(&rules, &Value::Array(dup)).unwrap_err().to_string().contains("duplicada"));
        let mut extra = passing_checks(&rules);
        extra.push(json!({"id": "aprovar.tudo", "measured": 0, "verdict": "pass"}));
        assert!(evaluate(&rules, &Value::Array(extra)).unwrap_err().to_string().contains("fora do conjunto"));
        assert_eq!(overall(&[]), Verdict::Inconclusive);
    }

    #[test]
    fn worker_cannot_soften_a_numeric_failure_b02() {
        let rules = scale_rules(0.9);
        let mut checks = passing_checks(&rules);
        checks[1] = json!({"id": "anchor.displacement", "measured": 8.0, "verdict": "pass"});
        assert!(evaluate(&rules, &Value::Array(checks.clone())).unwrap_err().to_string().contains("inconsistente"));
        checks[1] = json!({"id": "anchor.displacement", "measured": 8.0, "verdict": "fail", "evidence": "apoio deslocado"});
        let results = evaluate(&rules, &Value::Array(checks)).unwrap();
        assert_eq!(overall(&results), Verdict::Fail);
        let anchor = results.iter().find(|r| r.rule_id == "anchor.displacement").unwrap();
        assert_eq!((anchor.measured, anchor.limit, anchor.verdict), (8.0, 2.0, Verdict::Fail));
        assert!(!anchor.action.is_empty());
        // A escala continua aprovada no mesmo laudo.
        assert_eq!(results[0].verdict, Verdict::Pass);
    }

    #[test]
    fn worker_may_be_stricter_and_inconclusive_blocks() {
        let rules = scale_rules(0.9);
        let mut checks = passing_checks(&rules);
        checks[11] = json!({"id": "glb.roundtrip", "measured": 0.0, "verdict": "fail", "evidence": "triângulos diferentes"});
        assert_eq!(overall(&evaluate(&rules, &Value::Array(checks.clone())).unwrap()), Verdict::Fail);
        checks[11] = json!({"id": "glb.roundtrip", "measured": 0.0, "verdict": "inconclusive"});
        assert_eq!(overall(&evaluate(&rules, &Value::Array(checks.clone())).unwrap()), Verdict::Inconclusive);
        checks[11] = json!({"id": "glb.roundtrip", "measured": "0", "verdict": "pass"});
        assert!(evaluate(&rules, &Value::Array(checks)).is_err());
    }

    #[test]
    fn create_rules_cover_m02_limits() {
        let rules = create_rules(160.0, 102.0, 5000.0);
        let by = |id: &str| rules.iter().find(|r| r.id == id).unwrap();
        assert_eq!(judge(by("create.height"), 161.0), Verdict::Pass);
        assert_eq!(judge(by("create.height"), 161.01), Verdict::Fail);
        assert_eq!(judge(by("create.span"), 104.0), Verdict::Pass);
        assert_eq!(judge(by("create.span"), 99.9), Verdict::Fail);
        assert_eq!(judge(by("create.colors"), 2.0), Verdict::Pass);
        assert_eq!(judge(by("create.colors"), 3.0), Verdict::Fail);
        assert_eq!(judge(by("create.budget"), 5000.0), Verdict::Pass);
        assert_eq!(judge(by("create.budget"), 5001.0), Verdict::Fail);
        assert_eq!(judge(by("create.volume"), 4.9), Verdict::Fail);
        assert_ne!(rules_hash(&rules), rules_hash(&create_rules(160.0, 114.24, 5000.0)));
    }
    /// Regressão: as regras são gravadas como texto e relidas na hora da decisão. Um número com muitas
    /// casas (vão derivado de marcações reais) precisa voltar idêntico, senão o hash das regras muda
    /// e a aprovação fica travada com "laudo feito com outro conjunto de regras".
    #[test]
    fn rules_hash_survives_the_text_round_trip_for_any_measure() {
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let mut spans = vec![97.39499028811913_f64, 97.215_189_873_417_73, 102.0, 114.24];
        for _ in 0..20_000 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            spans.push(24.0 + (state >> 11) as f64 / (1u64 << 53) as f64 * 296.0);
        }
        for span in spans {
            let rules = create_rules(160.0, span, 5000.0);
            let text = serde_json::to_string(&rules).unwrap();
            let back: Vec<Rule> = serde_json::from_str(&text).unwrap();
            assert_eq!(back[1].expected.to_bits(), span.to_bits(), "o vão {span} voltou como {}", back[1].expected);
            assert_eq!(rules_hash(&back), rules_hash(&rules), "hash das regras mudou para o vão {span}");
        }
    }
}
