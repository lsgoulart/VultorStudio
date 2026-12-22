//! Ficha de conceito: marcações sobre a imagem intrínseca, medidas derivadas e hash do pacote aprovado.

use super::CodeMessage;
use crate::error::{AppError, AppResult};
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub const POINT_KEYS: [&str; 6] = ["top", "bottom", "leftTip", "rightTip", "fork", "grip"];
pub const MATERIAL_KEYS: [&str; 5] = ["wood", "leather", "metal", "gem", "band"];
pub const RECIPE_SLINGSHOT: &str = "slingshot.v1";
pub const MIN_HEIGHT_MM: f64 = 40.0;
pub const MAX_HEIGHT_MM: f64 = 400.0;
/// Vão mínimo praticável entre as pontas, em relação à altura.
pub const MIN_SPAN_RATIO: f64 = 0.15;
pub const MAX_SPAN_RATIO: f64 = 2.0;
// Limites de construção da receita `slingshot.v1`. Precisam acompanhar `read_brief` em `build_slingshot.py`.
/// Raio da pega praticável, em relação à altura.
pub const GRIP_MIN_RATIO: f64 = 0.02;
pub const GRIP_MAX_RATIO: f64 = 0.11;
/// Raio do braço em relação ao raio da pega.
pub const ARM_RADIUS_RATIO: f64 = 0.92;
/// Profundidade máxima da bolsa, em raios da pega.
pub const POUCH_MAX_RATIO: f64 = 4.0;
/// Folga do topo acima das pontas, em raios do braço.
pub const TOP_CLEARANCE_RATIO: f64 = 0.5;
/// Vão mínimo entre as pontas, em raios do braço.
pub const SPAN_MIN_ARMS: f64 = 4.2;
/// Altura mínima das pontas acima da bifurcação, em raios do braço.
pub const RISE_MIN_ARMS: f64 = 3.0;
/// Comprimento mínimo do cabo, em raios da pega.
pub const HANDLE_MIN_RADII: f64 = 4.5;
/// Materiais que a receita usa.
pub const RECIPE_SLOTS: u32 = 5;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaterialEntry {
    pub color: String,
    pub source: String,
    pub at: Option<[f64; 2]>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inferred {
    pub grip_radius_mm: f64,
    pub pouch_depth_mm: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Note {
    pub at: Option<[f64; 2]>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Budget {
    pub triangles: u32,
    pub slots: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetPayload {
    pub recipe: Option<String>,
    pub view: String,
    pub annotation_frame: Frame,
    pub points: BTreeMap<String, [f64; 2]>,
    pub height_mm: Option<f64>,
    pub materials: BTreeMap<String, MaterialEntry>,
    pub inferred: Inferred,
    pub preserve: Vec<String>,
    pub notes: Vec<Note>,
    pub rights: String,
    pub budget: Budget,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetDerived {
    pub mm_per_px: f64,
    pub span_mm: f64,
    pub points_mm: BTreeMap<String, [f64; 2]>,
}

impl SheetPayload {
    /// Ficha vazia para uma imagem recém-escolhida.
    pub fn blank(width: u32, height: u32, slingshot: bool) -> Self {
        Self {
            recipe: slingshot.then(|| RECIPE_SLINGSHOT.to_string()),
            view: "front".into(),
            annotation_frame: Frame { width, height },
            points: BTreeMap::new(),
            height_mm: None,
            materials: BTreeMap::new(),
            inferred: Inferred { grip_radius_mm: 9.0, pouch_depth_mm: 7.0 },
            preserve: Vec::new(),
            notes: Vec::new(),
            rights: String::new(),
            budget: Budget { triangles: 5000, slots: 5 },
        }
    }

    /// Validação estrutural, feita a cada gravação. Não exige ficha completa.
    pub fn validate_shape(&self, image_width: u32, image_height: u32, slingshot: bool) -> AppResult<()> {
        let bad = |why: &str| Err(AppError::invalid(format!("Ficha inválida: {why}.")));
        match (&self.recipe, slingshot) {
            (Some(r), true) if r == RECIPE_SLINGSHOT => {}
            (None, false) => {}
            _ => return bad("receita incompatível com a família da peça"),
        }
        if self.view != "front" {
            return bad("vista não suportada");
        }
        if self.annotation_frame.width != image_width || self.annotation_frame.height != image_height {
            return bad("o quadro de anotação não corresponde às dimensões reais da imagem");
        }
        for (key, p) in &self.points {
            if !POINT_KEYS.contains(&key.as_str()) {
                return bad("marco desconhecido");
            }
            if !p.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)) {
                return bad("marco fora da imagem");
            }
        }
        if let Some(h) = self.height_mm
            && !(h.is_finite() && h > 0.0 && h <= 100_000.0)
        {
            return bad("altura não é um número positivo");
        }
        for (key, m) in &self.materials {
            if !MATERIAL_KEYS.contains(&key.as_str()) {
                return bad("material desconhecido");
            }
            if util::parse_hex_color(&m.color).is_none() {
                return bad("cor fora do formato #RRGGBB");
            }
            if m.source != "amostra" && m.source != "manual" {
                return bad("origem de cor desconhecida");
            }
            if let Some(at) = m.at
                && !at.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v))
            {
                return bad("amostra fora da imagem");
            }
        }
        let inf = &self.inferred;
        if !(inf.grip_radius_mm.is_finite() && (2.0..=40.0).contains(&inf.grip_radius_mm)) {
            return bad("raio da pega fora de 2–40 mm");
        }
        if !(inf.pouch_depth_mm.is_finite() && (1.0..=40.0).contains(&inf.pouch_depth_mm)) {
            return bad("profundidade da bolsa fora de 1–40 mm");
        }
        if self.preserve.len() > 20 || self.notes.len() > 50 {
            return bad("anotações demais");
        }
        for text in self.preserve.iter().chain(self.notes.iter().map(|n| &n.text)) {
            util::check_text("Anotação", text, 400)?;
        }
        for note in &self.notes {
            if let Some(at) = note.at
                && !at.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v))
            {
                return bad("nota fora da imagem");
            }
        }
        util::check_text("Direitos e origem", &self.rights, 600)?;
        if !(100..=5000).contains(&self.budget.triangles) || !(1..=5).contains(&self.budget.slots) {
            return bad("orçamento fora de 100–5.000 triângulos e 1–5 materiais");
        }
        Ok(())
    }

    /// Medidas derivadas das marcações. `None` enquanto faltar marco ou altura.
    pub fn derive(&self) -> Option<SheetDerived> {
        let h = self.height_mm?;
        let pts: Vec<[f64; 2]> = POINT_KEYS.iter().map(|k| self.points.get(*k).copied()).collect::<Option<_>>()?;
        let (w_px, h_px) = (self.annotation_frame.width as f64, self.annotation_frame.height as f64);
        let px = |p: [f64; 2]| [p[0] * w_px, p[1] * h_px];
        let (top, bottom, left, right, grip) = (px(pts[0]), px(pts[1]), px(pts[2]), px(pts[3]), px(pts[5]));
        let rise = bottom[1] - top[1];
        if rise <= 0.0 {
            return None;
        }
        let mm_per_px = h / rise;
        let mut points_mm = BTreeMap::new();
        for (key, p) in POINT_KEYS.iter().zip(pts.iter()) {
            let q = px(*p);
            points_mm.insert(key.to_string(), [(q[0] - grip[0]) * mm_per_px, (grip[1] - q[1]) * mm_per_px]);
        }
        Some(SheetDerived { mm_per_px, span_mm: (right[0] - left[0]) * mm_per_px, points_mm })
    }

    /// O que falta para aprovar. Vazio libera a passagem para a Modelagem.
    pub fn missing(&self) -> Vec<CodeMessage> {
        let mut out = Vec::new();
        if self.rights.trim().is_empty() {
            out.push(CodeMessage::new("rights_missing", "Declare origem e direitos de uso da imagem."));
        }
        if self.recipe.as_deref() != Some(RECIPE_SLINGSHOT) {
            // Famílias sem receita: a Arte aceita, a Modelagem informa o limite.
            return out;
        }
        let labels = [("top", "topo"), ("bottom", "base"), ("leftTip", "ponta esquerda"), ("rightTip", "ponta direita"), ("fork", "bifurcação"), ("grip", "empunhadura")];
        for (key, label) in labels {
            if !self.points.contains_key(key) {
                out.push(CodeMessage::new("point_missing", format!("Marque o ponto “{label}” na imagem.")));
            }
        }
        match self.height_mm {
            None => out.push(CodeMessage::new("height_missing", "Informe a altura da peça em mm.")),
            Some(h) if !(MIN_HEIGHT_MM..=MAX_HEIGHT_MM).contains(&h) => {
                out.push(CodeMessage::new("height_out_of_range", "A altura precisa ficar entre 40 e 400 mm."));
            }
            _ => {}
        }
        let material_labels = [("wood", "madeira"), ("leather", "couro"), ("metal", "metal"), ("gem", "gema"), ("band", "elástico")];
        for (key, label) in material_labels {
            if !self.materials.contains_key(key) {
                out.push(CodeMessage::new("material_missing", format!("Escolha a cor de “{label}” com o conta-gotas ou pelo valor.")));
            }
        }
        if out.iter().any(|m| m.code == "point_missing") {
            return out;
        }
        let p = |k: &str| self.points[k];
        if !(p("top")[1] < p("fork")[1] && p("fork")[1] < p("grip")[1] && p("grip")[1] < p("bottom")[1]) {
            out.push(CodeMessage::new("order_invalid", "A ordem vertical precisa ser topo, bifurcação, empunhadura e base."));
        }
        if p("leftTip")[0] >= p("rightTip")[0] {
            out.push(CodeMessage::new("order_invalid", "A ponta esquerda precisa ficar à esquerda da ponta direita."));
        }
        if p("leftTip")[1] >= p("fork")[1] || p("rightTip")[1] >= p("fork")[1] {
            out.push(CodeMessage::new("order_invalid", "As pontas precisam ficar acima da bifurcação."));
        }
        if p("leftTip")[1] < p("top")[1] || p("rightTip")[1] < p("top")[1] {
            out.push(CodeMessage::new("order_invalid", "As pontas precisam ficar abaixo do topo."));
        }
        if !(p("leftTip")[0] < p("fork")[0] && p("fork")[0] < p("rightTip")[0]) {
            out.push(CodeMessage::new("order_invalid", "A bifurcação precisa ficar entre as duas pontas."));
        }
        if let (Some(d), Some(h)) = (self.derive(), self.height_mm)
            && (d.span_mm < h * MIN_SPAN_RATIO || d.span_mm > h * MAX_SPAN_RATIO)
        {
            out.push(CodeMessage::new("span_impractical", "O vão entre as pontas não é praticável para esta altura."));
        }
        if out.is_empty() {
            self.buildable(&mut out);
        }
        out
    }

    /// Limites de construção da receita, os mesmos que Atlas confere em `build_slingshot.py`.
    /// Ficam aqui para a recusa aparecer antes da aprovação, e não depois dela.
    fn buildable(&self, out: &mut Vec<CodeMessage>) {
        let (Some(d), Some(h)) = (self.derive(), self.height_mm) else { return };
        let mm = |v: f64| format!("{v:.1}").replace('.', ",");
        let r = self.inferred.grip_radius_mm;
        let arm = ARM_RADIUS_RATIO * r;
        let (x, z) = (|k: &str| d.points_mm[k][0], |k: &str| d.points_mm[k][1]);
        if r < GRIP_MIN_RATIO * h || r > GRIP_MAX_RATIO * h {
            out.push(CodeMessage::new("inferred_impractical", format!("O raio estimado da pega ({} mm) não serve para {} mm de altura. Use um valor entre {} e {} mm.", mm(r), mm(h), mm(GRIP_MIN_RATIO * h), mm(GRIP_MAX_RATIO * h))));
            return;
        }
        if self.inferred.pouch_depth_mm > POUCH_MAX_RATIO * r {
            out.push(CodeMessage::new("inferred_impractical", format!("A profundidade estimada da bolsa ({} mm) passa de quatro vezes o raio da pega. Use até {} mm.", mm(self.inferred.pouch_depth_mm), mm(POUCH_MAX_RATIO * r))));
        }
        if z("top") - z("leftTip").max(z("rightTip")) < TOP_CLEARANCE_RATIO * arm {
            out.push(CodeMessage::new("order_invalid", format!("O topo precisa ficar pelo menos {} mm acima das pontas, que é meia espessura do braço estimado.", mm(TOP_CLEARANCE_RATIO * arm))));
        }
        if d.span_mm < SPAN_MIN_ARMS * arm {
            out.push(CodeMessage::new(
                "span_impractical",
                format!("O vão de {} mm é estreito demais para dois braços com o raio estimado da pega. Abra as pontas para pelo menos {} mm ou reduza o raio.", mm(d.span_mm), mm(SPAN_MIN_ARMS * arm)),
            ));
        }
        if z("leftTip").min(z("rightTip")) - z("fork") < RISE_MIN_ARMS * arm {
            out.push(CodeMessage::new("span_impractical", format!("As pontas precisam ficar pelo menos {} mm acima da bifurcação para os braços abrirem.", mm(RISE_MIN_ARMS * arm))));
        }
        let handle = (x("fork") - x("grip")).hypot(z("fork") - z("grip")) + (x("grip") - x("bottom")).hypot(z("grip") - z("bottom"));
        if handle < HANDLE_MIN_RADII * r {
            out.push(CodeMessage::new("inferred_impractical", format!("O cabo de {} mm é curto demais para o raio estimado da pega. Ele precisa de pelo menos {} mm, ou de um raio menor.", mm(handle), mm(HANDLE_MIN_RADII * r))));
        }
        if self.budget.slots < RECIPE_SLOTS {
            out.push(CodeMessage::new("budget_unreachable", "A receita do estilingue usa 5 materiais. Deixe o orçamento de materiais em 5."));
        }
    }

    /// Ficha no formato dos workers (`build_slingshot.py`, `qa_create.py`).
    pub fn to_brief(&self) -> Value {
        let materials: BTreeMap<&String, &String> = self.materials.iter().map(|(k, v)| (k, &v.color)).collect();
        json!({
            "recipe": self.recipe,
            "annotationFrame": {"width": self.annotation_frame.width, "height": self.annotation_frame.height},
            "points": self.points,
            "heightMm": self.height_mm,
            "materials": materials,
            "inferred": {"gripRadiusMm": self.inferred.grip_radius_mm, "pouchDepthMm": self.inferred.pouch_depth_mm},
            "budget": {"triangles": self.budget.triangles, "slots": self.budget.slots},
        })
    }
}

/// Registro estável que o hash do pacote cobre. Inclui a imagem pelo digest dos bytes.
#[allow(clippy::too_many_arguments)]
pub fn package_record(project_id: &str, asset_id: &str, sheet_id: &str, revision: i64, concept_id: &str, image_digest: &str, payload: &Value, author: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "projectId": project_id,
        "assetId": asset_id,
        "sheetId": sheet_id,
        "revision": revision,
        "conceptId": concept_id,
        "imageSha256": image_digest,
        "payload": payload,
        "author": author,
    })
}

pub fn package_hash(record: &Value) -> String {
    util::hash_json(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn synthetic(left: f64, right: f64, leather: &str) -> SheetPayload {
        let mut s = SheetPayload::blank(1000, 1000, true);
        for (k, p) in [("top", [0.5, 0.1]), ("bottom", [0.5, 0.9]), ("leftTip", [left, 0.15]), ("rightTip", [right, 0.15]), ("fork", [0.5, 0.55]), ("grip", [0.5, 0.7])] {
            s.points.insert(k.into(), p);
        }
        s.height_mm = Some(160.0);
        for (k, c) in [("wood", "#99542D"), ("leather", leather), ("metal", "#B78648"), ("gem", "#28A47A"), ("band", "#E3CBAB")] {
            s.materials.insert(k.into(), MaterialEntry { color: c.into(), source: "manual".into(), at: None });
        }
        s.rights = "Ficha sintética de teste".into();
        s
    }

    #[test]
    fn kit_example_gives_02_mm_per_px_and_102_mm_span() {
        let d = synthetic(0.245, 0.755, "#673721").derive().unwrap();
        assert!((d.mm_per_px - 0.2).abs() < 1e-12);
        assert!((d.span_mm - 102.0).abs() < 1e-9);
        assert_eq!(d.points_mm["grip"], [0.0, 0.0]);
        assert!((d.points_mm["top"][1] - 120.0).abs() < 1e-9);
        assert!((d.points_mm["bottom"][1] + 40.0).abs() < 1e-9);
    }

    #[test]
    fn second_sheet_gives_114_24_mm_span() {
        let d = synthetic(0.2144, 0.7856, "#255EA2").derive().unwrap();
        assert!((d.span_mm - 114.24).abs() < 1e-9);
    }

    #[test]
    fn non_square_image_uses_intrinsic_pixels() {
        let mut s = synthetic(0.25, 0.75, "#673721");
        s.annotation_frame = Frame { width: 800, height: 1200 };
        let d = s.derive().unwrap();
        // 0,8 × 1200 = 960 px de altura; 160 / 960 mm por px; vão 0,5 × 800 = 400 px.
        assert!((d.mm_per_px - 160.0 / 960.0).abs() < 1e-12);
        assert!((d.span_mm - 400.0 * 160.0 / 960.0).abs() < 1e-9);
    }

    #[test]
    fn missing_lists_every_gap_and_blocks_approval() {
        let blank = SheetPayload::blank(512, 512, true);
        let missing = blank.missing();
        assert_eq!(missing.iter().filter(|m| m.code == "point_missing").count(), 6);
        assert_eq!(missing.iter().filter(|m| m.code == "material_missing").count(), 5);
        assert!(missing.iter().any(|m| m.code == "height_missing"));
        assert!(missing.iter().any(|m| m.code == "rights_missing"));
        assert!(synthetic(0.245, 0.755, "#673721").missing().is_empty());
    }

    #[test]
    fn order_span_and_height_are_checked() {
        let mut s = synthetic(0.245, 0.755, "#673721");
        s.points.insert("fork".into(), [0.5, 0.8]);
        assert!(s.missing().iter().any(|m| m.code == "order_invalid"));
        let mut s = synthetic(0.755, 0.245, "#673721");
        assert!(s.missing().iter().any(|m| m.code == "order_invalid"));
        s = synthetic(0.49, 0.51, "#673721");
        assert!(s.missing().iter().any(|m| m.code == "span_impractical"));
        s = synthetic(0.245, 0.755, "#673721");
        s.height_mm = Some(12.0);
        assert!(s.missing().iter().any(|m| m.code == "height_out_of_range"));
    }

    /// Cada limite de `read_brief` em `build_slingshot.py` precisa barrar a aprovação aqui, com o motivo.
    #[test]
    fn builder_limits_block_approval_before_the_handoff() {
        let base = || synthetic(0.245, 0.755, "#673721");
        let has = |s: &SheetPayload, code: &str, text: &str| s.missing().iter().any(|m| m.code == code && m.message.contains(text));

        let mut s = base();
        s.height_mm = Some(60.0);
        assert!(has(&s, "inferred_impractical", "entre 1,2 e 6,6 mm"), "{:?}", s.missing());

        // 32 mm de vão passa da regra geral (24 mm) e fica abaixo do que dois braços pedem (34,8 mm).
        let mut s = base();
        s.points.insert("leftTip".into(), [0.42, 0.15]);
        s.points.insert("rightTip".into(), [0.58, 0.15]);
        assert!(has(&s, "span_impractical", "34,8 mm"), "{:?}", s.missing());

        let mut s = base();
        s.budget.slots = 4;
        assert!(has(&s, "budget_unreachable", "5 materiais"));

        let mut s = base();
        s.points.insert("leftTip".into(), [0.245, 0.11]);
        assert!(has(&s, "order_invalid", "acima das pontas"), "{:?}", s.missing());

        let mut s = base();
        s.points.insert("rightTip".into(), [0.755, 0.05]);
        assert!(has(&s, "order_invalid", "abaixo do topo"));

        let mut s = base();
        s.points.insert("fork".into(), [0.8, 0.55]);
        assert!(has(&s, "order_invalid", "entre as duas pontas"));

        let mut s = base();
        s.points.insert("leftTip".into(), [0.245, 0.5]);
        assert!(has(&s, "span_impractical", "acima da bifurcação"), "{:?}", s.missing());

        let mut s = base();
        s.inferred.pouch_depth_mm = 40.0;
        assert!(has(&s, "inferred_impractical", "bolsa"));

        let mut s = base();
        s.points.insert("fork".into(), [0.5, 0.8]);
        s.points.insert("grip".into(), [0.5, 0.85]);
        assert!(has(&s, "inferred_impractical", "cabo de 20,0 mm"), "{:?}", s.missing());

        // Nos limites exatos a ficha continua liberada.
        let mut s = base();
        s.inferred.grip_radius_mm = 0.11 * 160.0;
        s.points.insert("leftTip".into(), [0.1, 0.15]);
        s.points.insert("rightTip".into(), [0.9, 0.15]);
        s.points.insert("top".into(), [0.5, 0.1]);
        assert!(s.missing().iter().all(|m| !m.message.contains("raio estimado da pega (")), "{:?}", s.missing());
    }

    #[test]
    fn shape_validation_rejects_foreign_frame_and_bad_values() {
        let s = synthetic(0.245, 0.755, "#673721");
        assert!(s.validate_shape(1000, 1000, true).is_ok());
        assert!(s.validate_shape(512, 512, true).is_err());
        assert!(s.validate_shape(1000, 1000, false).is_err());
        let mut bad = s.clone();
        bad.points.insert("grip".into(), [1.2, 0.5]);
        assert!(bad.validate_shape(1000, 1000, true).is_err());
        let mut bad = s.clone();
        bad.points.insert("handle".into(), [0.2, 0.5]);
        assert!(bad.validate_shape(1000, 1000, true).is_err());
        let mut bad = s.clone();
        bad.materials.get_mut("wood").unwrap().color = "red".into();
        assert!(bad.validate_shape(1000, 1000, true).is_err());
        let mut bad = s;
        bad.height_mm = Some(f64::NAN);
        assert!(bad.validate_shape(1000, 1000, true).is_err());
    }

    #[test]
    fn package_hash_changes_with_any_field() {
        let s = synthetic(0.245, 0.755, "#673721");
        let payload = serde_json::to_value(&s).unwrap();
        let a = package_hash(&package_record("p", "a", "s", 1, "c", &"0".repeat(64), &payload, "diretor"));
        let b = package_hash(&package_record("p", "a", "s", 1, "c", &"1".repeat(64), &payload, "diretor"));
        let other = serde_json::to_value(synthetic(0.2144, 0.7856, "#255EA2")).unwrap();
        let c = package_hash(&package_record("p", "a", "s", 1, "c", &"0".repeat(64), &other, "diretor"));
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_eq!(a, package_hash(&package_record("p", "a", "s", 1, "c", &"0".repeat(64), &payload, "diretor")));
    }

    #[test]
    fn brief_flattens_materials_for_workers() {
        let brief = synthetic(0.245, 0.755, "#673721").to_brief();
        assert_eq!(brief["materials"]["leather"], "#673721");
        assert_eq!(brief["heightMm"], 160.0);
        assert_eq!(brief["recipe"], "slingshot.v1");
        assert_eq!(brief["points"]["leftTip"][0], 0.245);
    }
}
