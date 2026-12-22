//! Apoio dos testes de Arte e de Criação: referência desenhada pelo próprio teste e fichas tipadas.
//! Nenhuma imagem daqui é arte gerada. São desenhos esquemáticos, sempre identificados como tal.
#![allow(dead_code)]

use crate::common::Studio;
use base64::Engine;
use serde_json::{Value, json};

pub const WOOD: &str = "#99542D";
pub const LEATHER: &str = "#673721";
pub const LEATHER_BLUE: &str = "#255EA2";
pub const METAL: &str = "#B78648";
pub const GEM: &str = "#28A47A";
pub const BAND: &str = "#E3CBAB";
pub const BACKGROUND: [u8; 3] = [42, 44, 52];

pub fn rgb(hex: &str) -> [u8; 3] {
    let v = u32::from_str_radix(hex.trim_start_matches('#'), 16).expect("cor #RRGGBB");
    [(v >> 16) as u8, (v >> 8) as u8, v as u8]
}

pub fn hex(color: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", color[0], color[1], color[2])
}

pub fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Pontos da ficha sintética do kit (`examples/handoff.json`), normalizados, com a abertura pedida.
pub fn kit_points(left: f64, right: f64) -> [(&'static str, [f64; 2]); 6] {
    [("top", [0.5, 0.1]), ("bottom", [0.5, 0.9]), ("leftTip", [left, 0.15]), ("rightTip", [right, 0.15]), ("fork", [0.5, 0.55]), ("grip", [0.5, 0.7])]
}

fn segment(img: &mut image::RgbImage, a: [f32; 2], b: [f32; 2], half: f32, color: [u8; 3]) {
    let (w, h) = (img.width() as f32, img.height() as f32);
    let (ax, ay, bx, by) = (a[0] * w, a[1] * h, b[0] * w, b[1] * h);
    let x0 = (ax.min(bx) - half).floor().max(0.0) as u32;
    let x1 = (ax.max(bx) + half).ceil().min(w - 1.0) as u32;
    let y0 = (ay.min(by) - half).floor().max(0.0) as u32;
    let y1 = (ay.max(by) + half).ceil().min(h - 1.0) as u32;
    let (dx, dy) = (bx - ax, by - ay);
    let len2 = (dx * dx + dy * dy).max(1e-6);
    for y in y0..=y1 {
        for x in x0..=x1 {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
            let t = (((px - ax) * dx + (py - ay) * dy) / len2).clamp(0.0, 1.0);
            let (qx, qy) = (ax + t * dx - px, ay + t * dy - py);
            if qx * qx + qy * qy <= half * half {
                img.put_pixel(x, y, image::Rgb(color));
            }
        }
    }
}

/// Estilingue em Y esquemático, desenhado pelo teste sobre o quadro normalizado da ficha do kit.
/// `leather` muda a cor da faixa; `mark` grava um carimbo que deixa os bytes distintos por chamada.
pub fn schematic_png(width: u32, height: u32, left: f64, right: f64, leather: &str, mark: u8) -> Vec<u8> {
    let mut img = image::RgbImage::from_pixel(width, height, image::Rgb(BACKGROUND));
    let unit = width.min(height) as f32;
    let (l, r) = (left as f32, right as f32);
    // Elásticos das pontas até a bolsa.
    segment(&mut img, [l, 0.15], [0.5, 0.33], unit * 0.008, rgb(BAND));
    segment(&mut img, [r, 0.15], [0.5, 0.33], unit * 0.008, rgb(BAND));
    segment(&mut img, [0.46, 0.33], [0.54, 0.33], unit * 0.02, rgb(LEATHER));
    // Corpo de madeira: cabo e dois braços.
    segment(&mut img, [0.5, 0.55], [0.5, 0.88], unit * 0.03, rgb(WOOD));
    segment(&mut img, [0.5, 0.55], [l, 0.17], unit * 0.026, rgb(WOOD));
    segment(&mut img, [0.5, 0.55], [r, 0.17], unit * 0.026, rgb(WOOD));
    // Faixa de couro na pega, anéis de metal e pedra na bifurcação.
    segment(&mut img, [0.5, 0.64], [0.5, 0.76], unit * 0.036, rgb(leather));
    segment(&mut img, [0.46, 0.625], [0.54, 0.625], unit * 0.012, rgb(METAL));
    segment(&mut img, [0.46, 0.775], [0.54, 0.775], unit * 0.012, rgb(METAL));
    segment(&mut img, [0.5, 0.55], [0.5, 0.55], unit * 0.022, rgb(GEM));
    for i in 0..8u32 {
        img.put_pixel(2 + i, 2, image::Rgb([mark, mark.wrapping_mul(7), 200]));
    }
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).expect("png do desenho");
    out.into_inner()
}

/// Onde o conta-gotas pega cada material no desenho esquemático (normalizado).
pub fn sample_spots(left: f64) -> [(&'static str, [f64; 2]); 5] {
    [("wood", [0.5, 0.84]), ("leather", [0.5, 0.70]), ("metal", [0.5, 0.625]), ("gem", [0.5, 0.55]), ("band", [(left + 0.5) / 2.0, 0.24])]
}

pub struct SheetSpec<'a> {
    pub frame: (u32, u32),
    pub points: Vec<(&'a str, [f64; 2])>,
    pub height_mm: Option<f64>,
    /// material, cor, origem (`amostra` ou `manual`), posição da amostra.
    pub materials: Vec<(&'a str, String, &'a str, Option<[f64; 2]>)>,
    pub rights: &'a str,
    pub slingshot: bool,
}

/// Ficha no formato do contrato (`SheetPayload`, camelCase, sem campos extras).
pub fn sheet_payload(spec: &SheetSpec<'_>) -> Value {
    let mut points = serde_json::Map::new();
    for (key, p) in &spec.points {
        points.insert(key.to_string(), json!(p));
    }
    let mut materials = serde_json::Map::new();
    for (key, color, source, at) in &spec.materials {
        materials.insert(key.to_string(), json!({"color": color, "source": source, "at": at}));
    }
    json!({
        "recipe": if spec.slingshot { json!("slingshot.v1") } else { Value::Null },
        "view": "front",
        "annotationFrame": {"width": spec.frame.0, "height": spec.frame.1},
        "points": points,
        "heightMm": spec.height_mm,
        "materials": materials,
        "inferred": {"gripRadiusMm": 9.0, "pouchDepthMm": 7.0},
        "preserve": ["Y largo", "faixa de couro", "pedra verde"],
        "notes": [],
        "rights": spec.rights,
        "budget": {"triangles": 5000, "slots": 5},
    })
}

/// Ficha sintética do kit: quadro 1000×1000, altura 160 mm, cores digitadas.
pub fn kit_sheet(left: f64, right: f64, leather: &str) -> Value {
    sheet_payload(&SheetSpec {
        frame: (1000, 1000),
        points: kit_points(left, right).to_vec(),
        height_mm: Some(160.0),
        materials: [("wood", WOOD), ("leather", leather), ("metal", METAL), ("gem", GEM), ("band", BAND)].iter().map(|(k, c)| (*k, c.to_string(), "manual", None)).collect(),
        rights: "Ficha sintética do kit (examples/handoff.json). Referência desenhada pelo próprio teste, sem IA; não é arte de produção.",
        slingshot: true,
    })
}

pub fn new_asset(studio: &Studio, project: &str, name: &str, family: &str) -> String {
    studio.ok("create_asset", json!({"projectId": project, "name": name, "family": family}))["id"].as_str().unwrap().to_string()
}

/// Importa um PNG pelo conteúdo. Devolve a visão do conceito (`origin: import`).
pub fn import_png(studio: &Studio, project: &str, asset: &str, name: &str, png: &[u8]) -> Value {
    studio.ok("import_concept", json!({"projectId": project, "assetId": asset, "selectionToken": null, "name": name, "dataBase64": b64(png)}))
}

/// Grava o esboço geométrico. Devolve a visão do conceito (`origin: sketch`).
pub fn save_sketch(studio: &Studio, project: &str, asset: &str, png: &[u8], leather: &str) -> Value {
    studio.ok(
        "save_sketch",
        json!({
            "projectId": project, "assetId": asset,
            "params": {"shape": "y_slingshot", "widthPct": 51.0, "colors": {"wood": WOOD, "leather": leather, "metal": METAL, "gem": GEM, "band": BAND}, "note": "Esboço esquemático do teste, sem IA"},
            "pngBase64": b64(png),
        }),
    )
}

/// Nova revisão de ficha (rascunho) para o conceito. Devolve a visão da ficha.
pub fn draft_sheet(studio: &Studio, project: &str, asset: &str, concept: &str, payload: &Value) -> Value {
    studio.ok("save_markup", json!({"projectId": project, "assetId": asset, "conceptId": concept, "sheetId": null, "expectedRevision": 0, "payload": payload}))
}

/// Aprova a ficha como o diretor de um projeto descartável. Devolve `{sheet, workId}`.
pub fn approve_sheet(studio: &Studio, project: &str, asset: &str, sheet: &Value) -> Value {
    studio.ok("approve_concept", json!({"projectId": project, "assetId": asset, "sheetId": sheet["id"], "expectedRevision": sheet["lockVersion"]}))
}

pub fn sheet_of<'a>(snap: &'a Value, id: &str) -> &'a Value {
    snap["sheets"].as_array().unwrap().iter().find(|s| s["id"] == id).expect("ficha no snapshot")
}

pub fn jobs_of_work<'a>(snap: &'a Value, work: &str) -> Vec<&'a Value> {
    snap["jobs"].as_array().unwrap().iter().filter(|j| j["workId"] == work).collect()
}

pub fn revision_of_work(snap: &Value, work: &str) -> Value {
    snap["revisions"].as_array().unwrap().iter().filter(|r| r["workId"] == work).max_by_key(|r| r["version"].as_i64().unwrap_or(0)).cloned().expect("versão do trabalho")
}

pub fn head_lock(snap: &Value, asset: &str) -> i64 {
    Studio::asset(snap, asset)["head"]["lockVersion"].as_i64().unwrap()
}

/// Troca os bytes de um arquivo guardado, como alguém faria por fora do aplicativo.
pub fn overwrite_blob(studio: &Studio, project: &str, digest: &str, bytes: &[u8]) {
    let path = studio.blob_path(project, digest);
    let mut perms = std::fs::metadata(&path).expect("blob no disco").permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    std::fs::set_permissions(&path, perms).expect("liberar gravação no arquivo de teste");
    std::fs::write(&path, bytes).expect("substituir o arquivo de teste");
}
