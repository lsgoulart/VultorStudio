//! Criação da base 3D (M01–M04) pela camada real de comandos, com SQLite real e Blender 5.2.1 real.
//!
//! As referências usadas aqui são desenhos esquemáticos feitos pelo próprio teste. Entram no aplicativo
//! como importação ou esboço geométrico e ficam identificadas como “sem IA”. Nenhuma delas é arte gerada:
//! a parte “imagem aprovada em G02” de M01 depende de um ComfyUI real, que esta máquina não tem, e fica
//! BLOQUEADA. O que se prova aqui é a mecânica completa a partir de uma referência aprovada.

mod artkit;
mod common;

use artkit::{LEATHER, LEATHER_BLUE, approve_sheet, draft_sheet, head_lock, import_png, jobs_of_work, kit_sheet, new_asset, revision_of_work, schematic_png, sheet_of};
use common::Studio;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use vultorstudio_lib::blender::{self, RunSpec};
use vultorstudio_lib::domain::rules::{self, Rule, Verdict};
use vultorstudio_lib::jobs::Fault;
use vultorstudio_lib::util;

const VIEWS: [&str; 9] = ["front", "side", "three_quarter", "clay_front", "clay_side", "clay_three_quarter", "flat_front", "silhouette", "game_iso"];
const RULES: [&str; 13] = ["create.height", "create.span", "create.colors", "create.budget", "create.volume", "create.parts", "mesh.finite", "mesh.faces", "mesh.duplicates", "mesh.open_edges", "uv.valid", "glb.roundtrip", "glb.axes"];
const ROOT: &str = "VS_Sling_Root";
const DELIVERY: &str = "VS_Sling_LOD0";
const SLOTS: [&str; 5] = ["wood", "leather", "metal", "gem", "band"];
/// Fundo claro da vista de silhueta.
const LIGHT: [u8; 3] = [0xE6, 0xE7, 0xEC];
/// Lado maior das vistas frontais (padrão do projeto) e o quadro da ficha do kit: 200 mm em 640 px.
const FRONT_PX: u32 = 640;
const MM_PER_PX: f64 = 200.0 / 640.0;
const NOTICE: &str = "Referência desenhada pelo próprio teste (esquema em Y) e identificada no aplicativo como sem IA. Não é arte gerada e não conta para G02.";

// ───────────────────────── Apoio ─────────────────────────

/// Uma tentativa entregue a Atlas: peça, ficha aprovada, trabalho e versão em construção.
struct Attempt {
    asset: String,
    sheet: Value,
    work: String,
    revision: String,
}

/// Grava e aprova a ficha do kit sobre o conceito, como o diretor de um projeto descartável.
fn approve_kit_sheet(studio: &Studio, project: &str, asset: &str, concept: &Value, left: f64, right: f64, leather: &str) -> Attempt {
    let draft = draft_sheet(studio, project, asset, concept["id"].as_str().unwrap(), &kit_sheet(left, right, leather));
    let approved = approve_sheet(studio, project, asset, &draft);
    let work = approved["workId"].as_str().expect("trabalho de criação").to_string();
    let revision = revision_of_work(&studio.snap(project), &work)["id"].as_str().unwrap().to_string();
    Attempt { asset: asset.to_string(), sheet: approved["sheet"].clone(), work, revision }
}

/// Peça nova com um desenho importado (sem IA) e a ficha sintética do kit aprovada.
fn imported_attempt(studio: &Studio, project: &str, name: &str, mark: u8) -> Attempt {
    let asset = new_asset(studio, project, name, "slingshot");
    let concept = import_png(studio, project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, mark));
    assert_eq!(concept["originLabel"], "Importada · sem IA");
    approve_kit_sheet(studio, project, &asset, &concept, 0.245, 0.755, LEATHER)
}

/// Roda construção, vistas e verificação. Devolve a versão como aparece no snapshot.
fn produce(studio: &Studio, project: &str, attempt: &Attempt) -> Value {
    let ran = studio.run();
    let snap = studio.snap(project);
    let jobs: Vec<String> = jobs_of_work(&snap, &attempt.work).iter().map(|j| format!("{} {} {}", j["kind"], j["status"], j["error"])).collect();
    assert_eq!(ran, 3, "construção, vistas e verificação: {jobs:?}");
    Studio::revision(&snap, &attempt.revision).clone()
}

fn report(studio: &Studio, project: &str, revision: &Value) -> Value {
    studio.ok("get_report", json!({"projectId": project, "qaRunId": revision["latestQaRunId"]}))
}

fn check<'a>(qa: &'a Value, rule: &str) -> &'a Value {
    qa["checks"].as_array().unwrap().iter().find(|c| c["ruleId"] == rule).unwrap_or_else(|| panic!("regra {rule} ausente no laudo"))
}

fn measured(qa: &Value, rule: &str) -> f64 {
    check(qa, rule)["measured"].as_f64().unwrap_or_else(|| panic!("regra {rule} sem medida"))
}

fn not_passing(qa: &Value) -> Vec<String> {
    qa["checks"].as_array().unwrap().iter().filter(|c| c["verdict"] != "pass").map(|c| format!("{} = {} ({})", c["ruleId"], c["measured"], c["evidence"])).collect()
}

/// Construção completa que chega à revisão do diretor. Devolve a versão e o laudo guardado.
fn reviewed(studio: &Studio, project: &str, attempt: &Attempt) -> (Value, Value) {
    let revision = produce(studio, project, attempt);
    let qa = report(studio, project, &revision);
    assert_eq!(revision["state"], "in_review", "reprovadas: {:?} · erro: {}", not_passing(&qa), qa["error"]);
    assert_eq!((qa["verdict"].as_str(), qa["mode"].as_str()), (Some("pass"), Some("create")));
    (revision, qa)
}

fn stored(studio: &Studio, project: &str, digest: &str) -> Vec<u8> {
    let bytes = std::fs::read(studio.blob_path(project, digest)).expect("arquivo guardado");
    assert_eq!(util::sha256_hex(&bytes), digest, "arquivo guardado íntegro");
    bytes
}

fn view(studio: &Studio, project: &str, revision: &Value, name: &str) -> image::RgbImage {
    let digest = revision["views"][name].as_str().unwrap_or_else(|| panic!("vista {name} ausente: {}", revision["views"]));
    let bytes = stored(studio, project, digest);
    assert_eq!(image::guess_format(&bytes).ok(), Some(image::ImageFormat::Png), "vista {name} em PNG");
    image::load_from_memory(&bytes).unwrap_or_else(|e| panic!("vista {name} não decodifica: {e}")).to_rgb8()
}

fn close(a: [u8; 3], b: [u8; 3], tolerance: u8) -> bool {
    (0..3).all(|i| a[i].abs_diff(b[i]) <= tolerance)
}

fn count_color(img: &image::RgbImage, color: [u8; 3], tolerance: u8) -> usize {
    img.pixels().filter(|p| close(p.0, color, tolerance)).count()
}

/// Pixels que não são o fundo (o fundo é lido no canto da própria imagem).
fn foreground(img: &image::RgbImage) -> usize {
    let background = img.get_pixel(0, 0).0;
    img.pixels().filter(|p| !close(p.0, background, 12)).count()
}

/// Caixa (esquerda, topo, direita, base), em pixels, do que não é fundo.
fn content_box(img: &image::RgbImage, background: [u8; 3], tolerance: u8) -> (u32, u32, u32, u32) {
    let mut found = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, p) in img.enumerate_pixels() {
        if !close(p.0, background, tolerance) {
            found = (found.0.min(x), found.1.min(y), found.2.max(x), found.3.max(y));
        }
    }
    assert!(found.0 <= found.2, "a vista não mostra nada além do fundo");
    found
}

fn patch_median(img: &image::RgbImage, x: u32, y: u32) -> [u8; 3] {
    let mut channels: [Vec<u8>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    for py in y - 3..=y + 3 {
        for px in x - 3..=x + 3 {
            let p = img.get_pixel(px, py).0;
            for i in 0..3 {
                channels[i].push(p[i]);
            }
        }
    }
    channels.map(|mut values| {
        values.sort_unstable();
        values[values.len() / 2]
    })
}

/// Confere que as nove vistas existem, decodificam e mostram a peça. Devolve o resumo por vista.
fn inspect_views(studio: &Studio, project: &str, revision: &Value) -> Value {
    let names: BTreeSet<&str> = revision["views"].as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(names, VIEWS.iter().copied().collect::<BTreeSet<_>>(), "as nove vistas da criação");
    let mut summary = serde_json::Map::new();
    for name in VIEWS {
        let img = view(studio, project, revision, name);
        let expected = if name == "game_iso" { (256, 256) } else { (FRONT_PX, FRONT_PX) };
        assert_eq!((img.width(), img.height()), expected, "tamanho da vista {name}");
        let shown = foreground(&img);
        let total = (img.width() * img.height()) as usize;
        assert!(shown * 100 >= total && shown * 100 <= total * 60, "vista {name}: {shown} de {total} pixels fora do fundo");
        summary.insert(name.to_string(), json!({"largura": img.width(), "altura": img.height(), "pixelsForaDoFundo": shown, "fundo": artkit::hex(img.get_pixel(0, 0).0), "sha256": revision["views"][name]}));
    }
    Value::Object(summary)
}

fn save_views(studio: &Studio, project: &str, test: &str, prefix: &str, revision: &Value) {
    for name in VIEWS {
        studio.evidence(project, test, &format!("{prefix}{name}.png"), revision["views"][name].as_str().unwrap());
    }
}

/// Briefing selado do trabalho: conteúdo recebido por Atlas, regras de aceite e o hash delas.
fn sealed(studio: &Studio, project: &str, work: &str) -> (Value, Vec<Rule>, String) {
    let column = |name: &str| -> String { studio.query(&format!("SELECT b.{name} FROM briefs b JOIN works w ON w.project_id = b.project_id AND w.brief_id = b.id WHERE w.project_id = ?1 AND w.id = ?2"), &[&project, &work]) };
    (serde_json::from_str(&column("payload")).unwrap(), serde_json::from_str(&column("rules")).unwrap(), column("rules_hash"))
}

fn report_digest(studio: &Studio, project: &str, qa: &Value) -> String {
    studio.query("SELECT report_digest FROM qa_runs WHERE project_id = ?1 AND id = ?2", &[&project, &qa["id"].as_str().unwrap()])
}

/// Copia os arquivos guardados da versão para uma pasta do teste: os originais nunca são tocados.
fn copy_out(studio: &Studio, project: &str, revision: &Value, dir: &Path) -> (PathBuf, PathBuf) {
    std::fs::create_dir_all(dir).unwrap();
    let (blend, glb) = (dir.join("source.blend"), dir.join("prop.glb"));
    std::fs::write(&blend, stored(studio, project, revision["blendDigest"].as_str().unwrap())).unwrap();
    std::fs::write(&glb, stored(studio, project, revision["glbDigest"].as_str().unwrap())).unwrap();
    (blend, glb)
}

/// Roda o QA de criação direto no worker do produto, com o manifesto no formato selado pelo aplicativo,
/// e julga o laudo com as regras do briefing. Devolve o laudo e as regras que não passaram.
fn judge_directly(source: &Path, glb: &Path, brief: &Value, sealed_rules: &[Rule], out_dir: &Path) -> (Value, Vec<String>, Verdict) {
    std::fs::create_dir_all(out_dir).unwrap();
    let manifest = json!({
        "schemaVersion": 1, "op": "qa_create", "outDir": out_dir.to_string_lossy(),
        "source": source.to_string_lossy(), "glb": glb.to_string_lossy(), "brief": brief,
        "deliveryObject": DELIVERY, "limits": rules::create_limits(),
    });
    let exe = common::blender_exe();
    let script = common::resources().join("blender").join("qa_create.py");
    let spec = RunSpec { exe: &exe, script: &script, manifest: &manifest, out_dir, timeout: Duration::from_secs(300), threads: 4, cancel: None, tick: None, after_exit: None };
    let report = blender::run_worker(&spec).unwrap_or_else(|e| panic!("QA direto falhou: {e:?}"));
    let results = rules::evaluate(sealed_rules, &report["checks"]).unwrap_or_else(|e| panic!("laudo direto inválido: {e:?}"));
    let failing = results.iter().filter(|r| r.verdict != Verdict::Pass).map(|r| r.rule_id.clone()).collect();
    (report, failing, rules::overall(&results))
}

/// Aplica um defeito proposital numa cópia (auxiliar de teste `create_mutate.py`) e devolve fonte e GLB a verificar.
fn mutate(source: &Path, glb: &Path, mutation: &str, out_dir: &Path) -> (PathBuf, PathBuf) {
    let made = common::run_test_script("create_mutate.py", "create_mutate", json!({"source": source.to_string_lossy(), "deliveryObject": DELIVERY, "mutation": mutation}), out_dir);
    let mutated = out_dir.join(made["files"]["source"].as_str().expect("fonte com o defeito"));
    let mutated_glb = made["files"]["glb"].as_str().map(|name| out_dir.join(name)).unwrap_or_else(|| glb.to_path_buf());
    (mutated, mutated_glb)
}

fn srgb(linear: f64) -> f64 {
    255.0 * if linear <= 0.0031308 { 12.92 * linear } else { 1.055 * linear.powf(1.0 / 2.4) - 0.055 }
}

/// Leitura do contêiner GLB sem Blender: cabeçalho, bloco JSON e bloco binário.
fn parse_glb(bytes: &[u8]) -> Result<Value, String> {
    let word = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(|| "arquivo cortado".to_string());
    if bytes.get(0..4) != Some(b"glTF".as_slice()) || word(4)? != 2 {
        return Err("cabeçalho GLB inválido".into());
    }
    if word(8)? as usize != bytes.len() {
        return Err(format!("o cabeçalho declara {} bytes e o arquivo tem {}", word(8)?, bytes.len()));
    }
    let json_len = word(12)? as usize;
    if word(16)? != 0x4E4F_534A {
        return Err("o primeiro bloco não é JSON".into());
    }
    let json: Value = serde_json::from_slice(bytes.get(20..20 + json_len).ok_or("bloco JSON cortado")?).map_err(|e| e.to_string())?;
    let bin = 20 + json_len;
    if word(bin + 4)? != 0x004E_4942 || bin + 8 + word(bin)? as usize != bytes.len() {
        return Err("bloco binário inconsistente".into());
    }
    Ok(json)
}

fn uris(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, inner) in map {
                if key == "uri" {
                    out.push(inner.to_string());
                }
                uris(inner, out);
            }
        }
        Value::Array(list) => list.iter().for_each(|inner| uris(inner, out)),
        _ => {}
    }
}

fn create_works(snap: &Value, asset: &str) -> usize {
    snap["works"].as_array().unwrap().iter().filter(|w| w["kind"] == "create" && w["assetId"] == asset).count()
}

// ───────────────────────── M04 · limite de capacidade (sem Blender) ─────────────────────────

#[test]
fn m04_complex_character_request_gets_a_capability_limit_never_a_renamed_slingshot() {
    let studio = Studio::new();
    let project = studio.project("Limite de capacidade");
    // Já existe um estilingue com conceito aprovado: o erro seria reaproveitá-lo com outro nome.
    let sling = imported_attempt(&studio, &project, "Estilingue do Bram", 70);
    let digest = |snap: &Value| {
        json!({
            "assets": snap["assets"].as_array().unwrap().iter().map(|a| json!([a["id"], a["name"], a["family"]])).collect::<Vec<_>>(),
            "works": snap["works"].as_array().unwrap().iter().map(|w| json!([w["id"], w["kind"], w["state"], w["title"]])).collect::<Vec<_>>(),
            "jobs": snap["jobs"].as_array().unwrap().iter().map(|j| json!([j["id"], j["kind"], j["status"]])).collect::<Vec<_>>(),
            "revisions": snap["revisions"].as_array().unwrap().iter().map(|r| json!([r["id"], r["state"], r["version"]])).collect::<Vec<_>>(),
            "concepts": snap["concepts"].as_array().unwrap().len(),
        })
    };
    let before = digest(&studio.snap(&project));
    let mut replies = Vec::new();
    // Com e sem o estilingue selecionado na tela.
    for selected in [None, Some(sling.asset.as_str())] {
        let answer = studio.say(&project, "@Atlas modele um personagem gnomo completo com rig", selected);
        assert_eq!(answer["workIds"], json!([]), "nenhum trabalho criado: {answer}");
        let snap = studio.snap(&project);
        let reply = Studio::message(&snap, answer["replyIds"][0].as_str().expect("resposta do Gestor")).clone();
        assert_eq!((reply["author"].as_str(), reply["kind"].as_str()), (Some("manager"), Some("limit")), "resposta: {reply}");
        let text = reply["text"].as_str().unwrap();
        assert!(text.contains("Fora do escopo desta versão: personagem"), "resposta: {text}");
        assert!(text.contains("Não vou entregar um estilingue com outro nome nem um modelo incompleto"), "resposta: {text}");
        assert!(reply["workId"].is_null());
        assert_eq!(digest(&snap), before, "nenhuma peça, trabalho, job ou versão mudou");
        replies.push(reply);
    }

    // Peça fora da família estilingue: aprovar o conceito guarda a referência e não cria modelo.
    let gnome = new_asset(&studio, &project, "Gnomo jardineiro", "generic");
    let image = import_png(&studio, &project, &gnome, "gnomo-esquema.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 71));
    let mut payload = kit_sheet(0.245, 0.755, LEATHER);
    payload["recipe"] = Value::Null;
    let draft = draft_sheet(&studio, &project, &gnome, image["id"].as_str().unwrap(), &payload);
    let approved = approve_sheet(&studio, &project, &gnome, &draft);
    assert!(approved["workId"].is_null(), "sem trabalho de modelagem: {approved}");
    assert_eq!(approved["sheet"]["state"], "approved");
    let refused = studio.err("start_model", json!({"projectId": project, "assetId": gnome, "sheetId": draft["id"]}));
    assert_eq!(refused.code, "capability_limit");
    assert!(refused.message.contains("só constrói a família estilingue"));
    let snap = studio.snap(&project);
    assert_eq!(create_works(&snap, &gnome), 0);
    assert!(snap["revisions"].as_array().unwrap().iter().all(|r| r["assetId"] != gnome.as_str()));
    assert!(snap["jobs"].as_array().unwrap().iter().all(|j| j["assetId"] != gnome.as_str()));
    let limit = snap["thread"]["messages"].as_array().unwrap().iter().rev().find(|m| m["kind"] == "limit" && m["assetId"] == gnome.as_str()).expect("aviso de limite").clone();
    assert!(limit["text"].as_str().unwrap().contains("nenhum modelo foi criado"), "aviso: {}", limit["text"]);
    Studio::evidence_json(
        "m04",
        "limite-de-capacidade.json",
        &json!({"pedido": "@Atlas modele um personagem gnomo completo com rig", "respostas": replies, "estadoInalterado": before, "pecaGenerica": {"aprovacao": approved, "avisoDoGestor": limit, "start_model": {"code": refused.code, "message": refused.message}}}),
    );
}

// ───────────────────────── M01 · sem aprovação ou sem hash não há criação (sem Blender) ─────────────────────────

#[test]
fn m01_removed_approval_or_hash_blocks_creation() {
    let studio = Studio::new();
    let project = studio.project("Sem aprovação não há criação");
    let start = |asset: &str, sheet: &str| studio.cmd("start_model", json!({"projectId": project, "assetId": asset, "sheetId": sheet}));

    // Ficha completa, ainda não aprovada: a Modelagem não aceita.
    let asset = new_asset(&studio, &project, "Estilingue em rascunho", "slingshot");
    let image = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 80));
    let draft = draft_sheet(&studio, &project, &asset, image["id"].as_str().unwrap(), &kit_sheet(0.245, 0.755, LEATHER));
    assert!(draft["missing"].as_array().unwrap().is_empty() && draft["packageHash"].is_null());
    assert_eq!(start(&asset, draft["id"].as_str().unwrap()).unwrap_err().code, "sheet_not_approved");
    assert_eq!(create_works(&studio.snap(&project), &asset), 0);

    // Aprovação ou hash retirados por fora do aplicativo: iniciar a criação é recusado.
    let removals = [
        ("aprovação retirada da ficha", "UPDATE sheets SET state = 'draft', approved_at = NULL WHERE project_id = ?1 AND asset_id = ?2 AND id = ?3"),
        ("hash do pacote retirado", "UPDATE sheets SET package_hash = NULL WHERE project_id = ?1 AND asset_id = ?2 AND id = ?3"),
        ("conceito aprovado retirado da peça", "UPDATE asset_heads SET active_sheet_id = NULL WHERE project_id = ?1 AND asset_id = ?2 AND active_sheet_id = ?3"),
    ];
    for (index, (what, sql)) in removals.iter().enumerate() {
        let attempt = imported_attempt(&studio, &project, &format!("Estilingue A{index}"), 81 + index as u8);
        let sheet = attempt.sheet["id"].as_str().unwrap();
        // Controle: com a aprovação e o hash no lugar, a mesma chamada funciona depois de cancelar a tentativa aberta.
        assert_eq!(start(&attempt.asset, sheet).unwrap_err().code, "work_exists");
        studio.ok("cancel_work", json!({"projectId": project, "workId": attempt.work}));
        let again = start(&attempt.asset, sheet).unwrap_or_else(|e| panic!("{what}: controle falhou: {} {}", e.code, e.message));
        studio.ok("cancel_work", json!({"projectId": project, "workId": again["workId"]}));
        let before = studio.snap(&project);

        assert_eq!(studio.exec(sql, &[&project, &attempt.asset, &sheet]), 1, "{what}");
        let refused = start(&attempt.asset, sheet).unwrap_err();
        assert_eq!(refused.code, "sheet_not_approved", "{what}: {}", refused.message);
        let after = studio.snap(&project);
        assert_eq!(create_works(&after, &attempt.asset), 2, "{what}: nenhum trabalho novo");
        assert_eq!((after["jobs"].as_array().unwrap().len(), after["revisions"].as_array().unwrap().len()), (before["jobs"].as_array().unwrap().len(), before["revisions"].as_array().unwrap().len()), "{what}");
    }
    assert_eq!(studio.run(), 0, "nada ficou na fila");

    // Com o trabalho já na fila, o job de construção confere de novo antes de abrir o Blender.
    let queued = [
        ("aprovação retirada com o trabalho na fila", removals[0].1, "sheet_not_approved"),
        ("hash retirado com o trabalho na fila", removals[1].1, "integrity_mismatch"),
        ("conceito retirado da peça com o trabalho na fila", removals[2].1, "sheet_not_approved"),
    ];
    let mut evidence = Vec::new();
    for (index, (what, sql, code)) in queued.iter().enumerate() {
        let attempt = imported_attempt(&studio, &project, &format!("Estilingue B{index}"), 90 + index as u8);
        assert_eq!(studio.exec(sql, &[&project, &attempt.asset, &attempt.sheet["id"].as_str().unwrap()]), 1, "{what}");
        assert_eq!(studio.run(), 1, "{what}: só o job de construção roda");
        let snap = studio.snap(&project);
        let jobs = jobs_of_work(&snap, &attempt.work);
        let build = jobs.iter().find(|j| j["kind"] == "build").unwrap();
        assert_eq!((build["status"].as_str(), build["error"]["code"].as_str()), (Some("failed"), Some(*code)), "{what}: {}", build["error"]);
        assert!(jobs.iter().filter(|j| j["kind"] != "build").all(|j| j["status"] == "cancelled" && j["error"]["code"] == "dependency_failed"));
        assert!(!studio.core.paths.job_dir(&project, build["id"].as_str().unwrap(), 1).exists(), "{what}: o Blender não foi iniciado");
        let work = Studio::work(&snap, &attempt.work);
        assert_eq!(work["state"], "blocked", "{what}");
        let revision = Studio::revision(&snap, &attempt.revision);
        assert_eq!(revision["state"], "failed");
        assert!(revision["blendDigest"].is_null() && revision["glbDigest"].is_null());
        assert!(Studio::asset(&snap, &attempt.asset)["head"]["approvedRevisionId"].is_null());
        evidence.push(json!({"cenario": what, "erroDoJobDeConstrucao": build["error"], "trabalho": {"estado": work["state"], "motivo": work["blockReason"]}, "versao": revision["state"]}));
    }
    Studio::evidence_json(
        "m01",
        "sem-aprovacao-ou-hash-bloqueia.json",
        &json!({"aviso": NOTICE, "start_model": removals.iter().map(|(what, _)| json!({"cenario": what, "codigo": "sheet_not_approved"})).collect::<Vec<_>>(), "jobDeConstrucao": evidence}),
    );
}

// ───────────────────────── M01 · da referência aprovada à exportação ─────────────────────────

#[test]
fn m01_approved_reference_reaches_blend_views_qa_review_and_export() {
    let studio = Studio::new();
    let project = studio.project("Criação a partir da referência");
    let asset = new_asset(&studio, &project, "Estilingue do Bram", "slingshot");
    // Referência: esboço geométrico do editor local, identificado como não sendo IA.
    let concept = artkit::save_sketch(&studio, &project, &asset, &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 60), LEATHER);
    assert_eq!((concept["origin"].as_str(), concept["originLabel"].as_str(), concept["provenance"]["ai"].as_bool()), (Some("sketch"), Some("Esboço geométrico · sem IA"), Some(false)));
    let attempt = approve_kit_sheet(&studio, &project, &asset, &concept, 0.245, 0.755, LEATHER);
    let (payload, _, rules_hash) = sealed(&studio, &project, &attempt.work);
    assert_eq!((payload["conceptId"].clone(), payload["imageDigest"].clone(), payload["packageHash"].clone()), (concept["id"].clone(), concept["digest"].clone(), attempt.sheet["packageHash"].clone()));

    let (revision, qa) = reviewed(&studio, &project, &attempt);
    let snap = studio.snap(&project);
    assert_eq!((revision["kind"].as_str(), revision["sheetId"].as_str()), (Some("create"), attempt.sheet["id"].as_str()));
    assert_eq!(Studio::work(&snap, &attempt.work)["state"], "in_review");
    assert!(jobs_of_work(&snap, &attempt.work).iter().all(|j| j["status"] == "succeeded"));

    // Base 3D: fonte .blend e GLB guardados e íntegros.
    let blend = stored(&studio, &project, revision["blendDigest"].as_str().expect("fonte .blend"));
    let glb = stored(&studio, &project, revision["glbDigest"].as_str().expect("GLB"));
    assert!(blend.starts_with(b"BLENDER") || blend.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]), "arquivo do Blender");
    let gltf = parse_glb(&glb).expect("GLB válido");
    assert_eq!(gltf["asset"]["version"], "2.0");

    // As nove vistas.
    let views = inspect_views(&studio, &project, &revision);
    save_views(&studio, &project, "m01", "", &revision);

    // Laudo independente: as 13 regras do briefing, todas aprovadas, sobre estes arquivos.
    let ids: Vec<&str> = qa["checks"].as_array().unwrap().iter().map(|c| c["ruleId"].as_str().unwrap()).collect();
    assert_eq!(ids.iter().copied().collect::<BTreeSet<_>>(), RULES.iter().copied().collect::<BTreeSet<_>>());
    assert_eq!(ids.len(), RULES.len());
    assert!(not_passing(&qa).is_empty(), "reprovadas: {:?}", not_passing(&qa));
    assert_eq!(qa["rulesHash"], rules_hash.as_str());
    assert_eq!(qa["candidateHash"], util::hash_json(&json!({"blend": revision["blendDigest"], "glb": revision["glbDigest"]})).as_str());
    assert!(qa["blender"].as_str().unwrap().starts_with("5.2"), "Blender do laudo: {}", qa["blender"]);

    // Não é uma imagem aplicada a um plano: volume real, ilhas fechadas, nenhuma textura de imagem.
    let m = &qa["measurements"];
    assert_eq!(check(&qa, "create.volume")["verdict"], "pass");
    assert!(measured(&qa, "create.volume") >= 5.0 && m["depthMm"].as_f64().unwrap() >= 5.0, "profundidade: {}", m["depthMm"]);
    assert!(m["components"].as_u64().unwrap() >= 2 && m["volumeMm3"].as_f64().unwrap() > 1000.0, "componentes {} e volume {}", m["components"], m["volumeMm3"]);
    assert!(m["triangles"].as_u64().unwrap() > 100);
    assert_eq!(m["glb"]["images"], 0);
    assert!(gltf.get("images").is_none() && gltf.get("textures").is_none(), "GLB sem imagem nem textura");

    // Avisos: verso estimado e referência que não é IA. Enquanto não forem reconhecidos, nada é aprovado.
    let codes: Vec<&str> = revision["warnings"].as_array().unwrap().iter().map(|w| w["code"].as_str().unwrap()).collect();
    assert_eq!(codes, vec!["back_estimated", "concept_not_ai"]);
    assert_eq!(revision["canApprove"], false);
    assert_eq!(revision["blockers"].as_array().unwrap().iter().filter(|b| b.as_str().unwrap().starts_with("Aviso ainda não reconhecido")).count(), 2, "pendências: {}", revision["blockers"]);
    let lock = head_lock(&snap, &asset);
    assert_eq!(studio.err("approve_revision", json!({"projectId": project, "revisionId": attempt.revision, "expectedRevision": lock})).code, "approval_blocked");
    assert_eq!(studio.err("export_release", json!({"projectId": project, "revisionId": attempt.revision, "selectionToken": null})).code, "export_unavailable");
    for code in &codes {
        studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": attempt.revision, "code": code}));
    }
    let snap = studio.snap(&project);
    let ready = Studio::revision(&snap, &attempt.revision);
    assert_eq!(ready["canApprove"], true, "pendências: {}", ready["blockers"]);
    assert!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"].is_null(), "só o diretor aprova");

    // Aprovação (clique simulado em projeto descartável) e exportação.
    let decided = studio.ok("approve_revision", json!({"projectId": project, "revisionId": attempt.revision, "expectedRevision": head_lock(&snap, &asset)}));
    assert_eq!(decided["head"]["approvedRevisionId"], attempt.revision.as_str());
    let snap = studio.snap(&project);
    let current = Studio::revision(&snap, &attempt.revision).clone();
    assert_eq!((current["state"].as_str(), current["isCurrent"].as_bool()), (Some("approved"), Some(true)));
    assert_eq!(Studio::work(&snap, &attempt.work)["state"], "approved");

    // Regressão: a inspeção da cena aprovada tem de terminar. A cópia de entrega fica numa coleção desligada
    // e derrubava o worker: a peça recém-aprovada ficava com a inspeção em falha e uma etapa falha na fila.
    studio.run();
    let snap = studio.snap(&project);
    let inspected = Studio::asset(&snap, &asset);
    assert_eq!(inspected["inspectionState"], "ready", "inspeção da peça aprovada: {}", snap["jobs"]);
    let unfinished: i64 = studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1 AND status <> 'succeeded'", &[&project]);
    assert_eq!(unfinished, 0, "toda etapa do projeto terminou bem: {}", snap["jobs"]);
    let seen = inspected["inspection"]["objects"].as_array().expect("objetos da cena aprovada");
    let stored_copy = seen.iter().find(|o| o["name"] == DELIVERY).expect("cópia de entrega na inspeção");
    assert_eq!((stored_copy["editable"].as_bool(), stored_copy["reasons"].clone()), (Some(false), json!([{"code": "hidden", "message": "Está oculta ou desligada na cena."}])));
    assert!(stored_copy["thumbDigest"].is_null(), "sem miniatura do que a cena não mostra: {stored_copy}");
    let adjustable = seen.iter().filter(|o| o["editable"] == true).count();
    assert!(adjustable >= 10, "partes ajustáveis na inspeção: {adjustable}");

    let export = studio.ok("export_release", json!({"projectId": project, "revisionId": attempt.revision, "selectionToken": null}));
    assert_eq!(export["state"], "done", "exportação: {export}");
    let dest = PathBuf::from(export["destLabel"].as_str().unwrap());
    assert!(dest.starts_with(studio.root.join("exportações")) && dest.is_dir());
    let manifest_bytes = std::fs::read(dest.join("manifesto.json")).expect("manifesto da exportação");
    assert_eq!(export["manifestHash"], util::sha256_hex(&manifest_bytes).as_str());
    let manifest: Value = serde_json::from_slice(&manifest_bytes).unwrap();
    let mut exported = std::collections::BTreeMap::new();
    for file in manifest["files"].as_array().unwrap() {
        let name = file["name"].as_str().unwrap();
        let bytes = std::fs::read(dest.join(name)).unwrap_or_else(|e| panic!("arquivo exportado {name}: {e}"));
        assert_eq!((util::sha256_hex(&bytes).as_str(), bytes.len() as u64), (file["sha256"].as_str().unwrap(), file["bytes"].as_u64().unwrap()), "arquivo exportado {name}");
        exported.insert(name.to_string(), file["sha256"].as_str().unwrap().to_string());
    }
    let by_ext = |ext: &str| exported.iter().find(|(name, _)| name.ends_with(ext) && !name.contains('/')).map(|(name, hash)| (name.clone(), hash.clone())).unwrap_or_else(|| panic!("exportação sem {ext}: {exported:?}"));
    let (blend_name, blend_hash) = by_ext(".blend");
    let (glb_name, glb_hash) = by_ext(".glb");
    assert_eq!((blend_hash.as_str(), glb_hash.as_str()), (revision["blendDigest"].as_str().unwrap(), revision["glbDigest"].as_str().unwrap()));
    for name in VIEWS {
        assert_eq!(exported.get(&format!("vistas/{name}.png")).map(String::as_str), revision["views"][name].as_str(), "vista exportada {name}");
    }
    // Ficha de exportação: referência, valores, laudo e hashes que ligam tudo ao conceito aprovado.
    assert_eq!(exported.get("referencia-do-conceito.png").map(String::as_str), concept["digest"].as_str());
    let sheet_file: Value = serde_json::from_slice(&std::fs::read(dest.join("ficha.json")).unwrap()).unwrap();
    assert_eq!(sheet_file, attempt.sheet["payload"], "ficha exportada igual à aprovada");
    assert_eq!(exported.get("laudo-qa.json").map(String::as_str), Some(report_digest(&studio, &project, &qa).as_str()));
    assert_eq!(manifest["sheet"], json!({"revision": attempt.sheet["revision"], "packageSha256": attempt.sheet["packageHash"], "imageSha256": concept["digest"]}));
    assert_eq!((manifest["qa"]["verdict"].as_str(), manifest["qa"]["rulesSha256"].as_str(), manifest["qa"]["runId"].as_str()), (Some("pass"), Some(rules_hash.as_str()), qa["id"].as_str()));
    assert_eq!((manifest["asset"]["name"].as_str(), manifest["asset"]["family"].as_str(), manifest["version"]["kind"].as_str()), (Some("Estilingue do Bram"), Some("slingshot"), Some("create")));
    assert_eq!(manifest["version"]["approvalManifestSha256"], current["manifestHash"]);
    assert!(manifest["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "concept_not_ai"), "a exportação registra que a referência não é IA");
    assert_eq!(exported.len(), 2 + VIEWS.len() + 3, "arquivos exportados: {exported:?}");

    // Abrir o .blend exportado, como faria quem recebe a pasta, e identificar as partes editáveis.
    let opened = common::run_test_script("list_parts.py", "list_parts", json!({"blend": dest.join(&blend_name).to_string_lossy(), "glb": dest.join(&glb_name).to_string_lossy()}), &studio.root.join("abrir-o-blend"));
    let objects = opened["blend"]["objects"].as_array().unwrap();
    let object = |name: &str| objects.iter().find(|o| o["name"] == name).unwrap_or_else(|| panic!("objeto {name} ausente no .blend"));
    assert_eq!((object(ROOT)["type"].as_str(), object(ROOT)["parent"].is_null()), (Some("EMPTY"), true));
    let parts: Vec<&Value> = objects.iter().filter(|o| o["parent"] == ROOT).collect();
    let reported = current["parts"].as_array().unwrap();
    assert!(reported.len() >= 10, "partes relatadas: {}", current["parts"]);
    assert_eq!(parts.iter().map(|p| p["name"].as_str().unwrap()).collect::<BTreeSet<_>>(), reported.iter().map(|p| p["name"].as_str().unwrap()).collect::<BTreeSet<_>>(), "as partes do laudo de construção são as do arquivo");
    let (mut low, mut high) = ([f64::MAX; 3], [f64::MIN; 3]);
    for described in reported {
        let part = object(described["name"].as_str().unwrap());
        assert!(matches!(part["type"].as_str(), Some("MESH" | "CURVE")), "parte: {part}");
        assert_eq!((part["hideRender"].as_bool(), part["inViewLayer"].as_bool()), (Some(false), Some(true)), "parte visível e renderizável: {part}");
        assert_eq!(part["materials"], json!([described["material"]]), "material da parte {}", described["name"]);
        assert!(SLOTS.contains(&described["material"].as_str().unwrap()) && matches!(described["kind"].as_str(), Some("rigid" | "flexible")) && !described["editable"].as_str().unwrap().is_empty(), "descrição: {described}");
        assert!(part["triangles"].as_u64().unwrap() >= 12, "parte com volume: {part}");
        for axis in 0..3 {
            low[axis] = low[axis].min(part["bboxMm"]["min"][axis].as_f64().unwrap());
            high[axis] = high[axis].max(part["bboxMm"]["max"][axis].as_f64().unwrap());
        }
    }
    // A madeira continua editável: o esqueleto com Skin e Subdivision ainda está vivo no arquivo.
    let wood = reported.iter().find(|p| p["material"] == "wood").expect("parte de madeira");
    let wood_modifiers: Vec<&str> = object(wood["name"].as_str().unwrap())["modifiers"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(wood_modifiers.contains(&"SKIN") && wood_modifiers.contains(&"SUBSURF"), "modificadores da madeira: {wood_modifiers:?}");
    let live = parts.iter().filter(|p| !p["modifiers"].as_array().unwrap().is_empty() || p["type"] == "CURVE").count();
    assert!(live >= 5, "partes com construção viva: {live}");
    // Volume das partes avaliadas no arquivo e nenhuma imagem em lugar nenhum.
    let size: Vec<f64> = (0..3).map(|axis| high[axis] - low[axis]).collect();
    assert!((size[2] - 160.0).abs() <= 1.0 && size[1] >= 5.0 && size[0] >= 5.0, "caixa das partes no arquivo: {size:?} mm");
    assert_eq!((opened["blend"]["images"].clone(), opened["blend"]["libraries"].clone()), (json!([]), json!(0)), "sem imagem e sem biblioteca externa");
    let materials = opened["blend"]["materials"].as_array().unwrap();
    assert_eq!(materials.iter().map(|m| m["name"].as_str().unwrap()).collect::<BTreeSet<_>>(), SLOTS.iter().copied().collect::<BTreeSet<_>>());
    for material in materials {
        assert_eq!((material["imageNodes"].as_u64(), material["baseColorLinked"].as_bool()), (Some(0), Some(false)), "material sem textura de imagem: {material}");
        let expected = artkit::rgb(attempt.sheet["payload"]["materials"][material["name"].as_str().unwrap()]["color"].as_str().unwrap());
        for channel in 0..3 {
            assert!((material["baseColor"][channel].as_f64().unwrap() - expected[channel] as f64).abs() <= 2.0, "cor do shader de {}: {}", material["name"], material["baseColor"]);
        }
    }
    let delivery = object(DELIVERY);
    assert_eq!((delivery["collections"].clone(), delivery["hideRender"].as_bool()), (json!(["Entrega"]), Some(true)), "cópia de entrega guardada fora do render");
    assert_eq!(delivery["materials"], json!(SLOTS));
    assert_eq!(delivery["triangles"], m["triangles"]);

    studio.evidence(&project, "m01", "source.blend", revision["blendDigest"].as_str().unwrap());
    studio.evidence(&project, "m01", "prop.glb", revision["glbDigest"].as_str().unwrap());
    studio.evidence(&project, "m01", "laudo-qa.json", &report_digest(&studio, &project, &qa));
    Studio::evidence_json("m01", "manifesto-da-exportacao.json", &manifest);
    Studio::evidence_json("m01", "partes-do-blend.json", &opened);
    Studio::evidence_json(
        "m01",
        "resumo.json",
        &json!({
            "aviso": NOTICE,
            "g02": "BLOQUEADO: sem ComfyUI real nesta máquina, a referência é um esboço geométrico rotulado como sem IA.",
            "referencia": {"origem": concept["origin"], "rotulo": concept["originLabel"], "sha256": concept["digest"]},
            "ficha": {"revisao": attempt.sheet["revision"], "pacote": attempt.sheet["packageHash"]},
            "versao": {"numero": current["version"], "estado": current["state"], "blend": revision["blendDigest"], "glb": revision["glbDigest"], "avisosReconhecidos": current["acknowledged"]},
            "vistas": views,
            "partes": reported,
            "caixaDasPartesNoArquivoMm": size,
            "naoEPlano": {"profundidadeMm": m["depthMm"], "ilhasFechadas": m["components"], "volumeMm3": m["volumeMm3"], "triangulos": m["triangles"], "nosDeImagem": 0, "imagensNoBlend": 0, "imagensNoGlb": 0},
            "exportacao": {"pasta": dest.file_name().unwrap().to_string_lossy(), "arquivos": exported, "manifestoSha256": export["manifestHash"]},
        }),
    );
}

/// Regressão: uma ficha marcada com cliques (frações e vão de decimal longo) passava no QA e nunca podia
/// ser aprovada (“O laudo foi feito com outro conjunto de regras.”), porque um número voltava do banco
/// diferente, na última casa, do que tinha sido gravado. As fichas A e B do kit (vãos de 102 e 114,24 mm)
/// nunca tocavam nesse caso.
#[test]
fn m01_marks_with_long_decimals_stay_approvable_before_and_after_reopening() {
    // Cliques em pixels numa imagem de 768 px. Conferido em bancada, com o serde_json sem `float_roundtrip`:
    // o vão (97,47156749629139 mm) e a fração do topo (0,11002604166666667) não voltavam iguais do texto.
    const FRAME: f64 = 768.0;
    const SPAN_MM: f64 = 97.47156749629139;
    let clicks: [(&str, [f64; 2]); 6] = [("top", [384.0, 84.5]), ("bottom", [384.0, 691.2]), ("leftTip", [198.4, 115.0]), ("rightTip", [568.0, 115.0]), ("fork", [384.0, 422.4]), ("grip", [384.0, 568.3])];
    let studio = Studio::new();
    let project = studio.project("Medidas quebradas");
    let asset = new_asset(&studio, &project, "Estilingue de medidas quebradas", "slingshot");
    let concept = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(768, 768, 198.4 / FRAME, 568.0 / FRAME, LEATHER, 67));
    let mut payload = kit_sheet(0.245, 0.755, LEATHER);
    payload["annotationFrame"] = json!({"width": 768, "height": 768});
    payload["points"] = Value::Object(clicks.iter().map(|(key, p)| (key.to_string(), json!([p[0] / FRAME, p[1] / FRAME]))).collect());
    assert_eq!(payload["points"]["top"][1].as_f64().map(f64::to_bits), Some(0.11002604166666667_f64.to_bits()));
    let draft = draft_sheet(&studio, &project, &asset, concept["id"].as_str().unwrap(), &payload);
    assert_eq!(draft["missing"], json!([]));
    let span = draft["derived"]["spanMm"].as_f64().unwrap();
    assert_eq!(span.to_bits(), SPAN_MM.to_bits(), "vão derivado: {span}");
    let approved = approve_sheet(&studio, &project, &asset, &draft);
    let work = approved["workId"].as_str().expect("trabalho de criação").to_string();
    let revision = revision_of_work(&studio.snap(&project), &work)["id"].as_str().unwrap().to_string();
    let attempt = Attempt { asset: asset.clone(), sheet: approved["sheet"].clone(), work, revision };

    // O que foi selado volta do banco igual ao que foi gravado: marcações, medidas e regras.
    let stored_sheet = sheet_of(&studio.snap(&project), attempt.sheet["id"].as_str().unwrap()).clone();
    assert_eq!(stored_sheet["payload"]["points"], payload["points"], "marcações relidas do banco");
    assert_eq!(stored_sheet["derived"]["spanMm"].as_f64().map(f64::to_bits), Some(span.to_bits()));
    let (brief, sealed_rules, sealed_hash) = sealed(&studio, &project, &attempt.work);
    assert_eq!(brief["brief"]["points"], payload["points"], "marcações no briefing de Atlas");
    assert_eq!(brief["spanMm"].as_f64().map(f64::to_bits), Some(span.to_bits()), "vão no briefing de Atlas");
    assert_eq!(rules::rules_hash(&sealed_rules), sealed_hash, "as regras relidas do banco conferem com o hash selado");
    assert_eq!(sealed_hash, rules::rules_hash(&rules::create_rules(160.0, span, 5000.0)));

    let (built, qa) = reviewed(&studio, &project, &attempt);
    assert_eq!(qa["rulesHash"], sealed_hash.as_str());
    assert_eq!(check(&qa, "create.span")["expected"].as_f64().map(f64::to_bits), Some(span.to_bits()));
    let (height_mm, span_mm) = (measured(&qa, "create.height"), measured(&qa, "create.span"));
    assert!((height_mm - 160.0).abs() <= 1.0 && (span_mm - span).abs() <= 2.0, "altura {height_mm} mm e vão {span_mm} mm");
    // Antes de reconhecer os avisos, as únicas pendências são os dois avisos.
    let pending: Vec<&str> = built["blockers"].as_array().unwrap().iter().map(|b| b.as_str().unwrap()).collect();
    assert!(pending.len() == 2 && pending.iter().all(|b| b.starts_with("Aviso ainda não reconhecido")), "pendências: {pending:?}");
    for code in ["back_estimated", "concept_not_ai"] {
        studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": attempt.revision, "code": code}));
    }
    let ready = Studio::revision(&studio.snap(&project), &attempt.revision).clone();
    assert_eq!((ready["state"].as_str(), ready["canApprove"].as_bool(), &ready["blockers"]), (Some("in_review"), Some(true), &json!([])));

    // Reabrir o aplicativo: a mesma versão continua pronta para a decisão, sem pendência.
    let studio = studio.restart();
    assert_eq!(studio.run(), 0);
    let snap = studio.snap(&project);
    let reopened = Studio::revision(&snap, &attempt.revision).clone();
    assert_eq!((reopened["state"].as_str(), reopened["canApprove"].as_bool(), &reopened["blockers"]), (Some("in_review"), Some(true), &json!([])));
    let (_, rules_again, hash_again) = sealed(&studio, &project, &attempt.work);
    assert_eq!((rules::rules_hash(&rules_again), &hash_again), (sealed_hash.clone(), &sealed_hash));
    assert_eq!(report(&studio, &project, &reopened)["rulesHash"], sealed_hash.as_str());

    // Aprovação (clique simulado em projeto descartável); depois de reabrir de novo, continua aprovada.
    let decided = studio.ok("approve_revision", json!({"projectId": project, "revisionId": attempt.revision, "expectedRevision": head_lock(&snap, &asset)}));
    assert_eq!(decided["head"]["approvedRevisionId"], attempt.revision.as_str());
    let studio = studio.restart();
    let snap = studio.snap(&project);
    let current = Studio::revision(&snap, &attempt.revision).clone();
    assert_eq!((current["state"].as_str(), current["isCurrent"].as_bool()), (Some("approved"), Some(true)));
    assert_eq!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"], attempt.revision.as_str());
    assert_eq!(Studio::work(&snap, &attempt.work)["state"], "approved");

    studio.evidence(&project, "m01", "medidas-quebradas-front.png", current["views"]["front"].as_str().unwrap());
    Studio::evidence_json(
        "m01",
        "medidas-quebradas.json",
        &json!({
            "aviso": NOTICE,
            "cliquesEmPixels": clicks.iter().map(|(key, p)| json!({"marco": key, "x": p[0], "y": p[1]})).collect::<Vec<_>>(),
            "quadro": payload["annotationFrame"],
            "marcacoesGravadas": stored_sheet["payload"]["points"],
            "vaoDerivadoMm": span,
            "hashDasRegrasSelado": sealed_hash,
            "hashDasRegrasRelidasDoBanco": rules::rules_hash(&rules_again),
            "hashDasRegrasNoLaudo": qa["rulesHash"],
            "medidoPeloQa": {"alturaMm": height_mm, "vaoMm": span_mm},
            "antesDeReconhecerOsAvisos": pending,
            "depoisDeReconhecer": {"canApprove": ready["canApprove"], "blockers": ready["blockers"]},
            "depoisDeReabrir": {"canApprove": reopened["canApprove"], "blockers": reopened["blockers"]},
            "depoisDeAprovarEReabrir": {"estado": current["state"], "versaoAtual": current["isCurrent"]},
        }),
    );
}

// ───────────────────────── M02 · a ficha manda na geometria, na cor e nos renders ─────────────────────────

/// Medidas tiradas dos próprios renders frontais de uma versão.
struct Rendered {
    silhouette_width_mm: f64,
    silhouette_height_mm: f64,
    grip_median: [u8; 3],
    flat_counts: Value,
}

fn measure_renders(studio: &Studio, project: &str, revision: &Value, payload: &Value) -> (Rendered, image::RgbImage) {
    let flat = view(studio, project, revision, "flat_front");
    let silhouette = view(studio, project, revision, "silhouette");
    let (left, top, right, bottom) = content_box(&silhouette, LIGHT, 40);
    // A vista frontal enquadra o mesmo quadro da imagem do conceito: ponto normalizado × tamanho da vista.
    let grip = &payload["points"]["grip"];
    let median = patch_median(&flat, (grip[0].as_f64().unwrap() * FRONT_PX as f64).round() as u32, (grip[1].as_f64().unwrap() * FRONT_PX as f64).round() as u32);
    let mut counts = serde_json::Map::new();
    for (name, material) in payload["materials"].as_object().unwrap() {
        counts.insert(name.clone(), json!(count_color(&flat, artkit::rgb(material["color"].as_str().unwrap()), 2)));
    }
    (Rendered { silhouette_width_mm: (right - left + 1) as f64 * MM_PER_PX, silhouette_height_mm: (bottom - top + 1) as f64 * MM_PER_PX, grip_median: median, flat_counts: Value::Object(counts) }, flat)
}

#[test]
fn m02_sheet_measures_and_changes_reach_geometry_shader_and_renders() {
    let studio = Studio::new();
    let project = studio.project("Ficha sintética");
    let asset = new_asset(&studio, &project, "Estilingue do Bram", "slingshot");
    let concept = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, 61));

    // Ficha sintética do kit: 160 mm de altura e vão de 102 mm.
    let first = approve_kit_sheet(&studio, &project, &asset, &concept, 0.245, 0.755, LEATHER);
    assert!((first.sheet["derived"]["spanMm"].as_f64().unwrap() - 102.0).abs() < 1e-9 && (first.sheet["derived"]["mmPerPx"].as_f64().unwrap() - 0.2).abs() < 1e-12);
    let (rev_a, qa_a) = reviewed(&studio, &project, &first);
    let (height_a, span_a) = (measured(&qa_a, "create.height"), measured(&qa_a, "create.span"));
    assert!((height_a - 160.0).abs() <= 1.0, "altura medida {height_a} mm");
    assert!((span_a - 102.0).abs() <= 2.0, "vão medido {span_a} mm");
    assert_eq!((check(&qa_a, "create.height")["expected"].as_f64(), check(&qa_a, "create.height")["limit"].as_f64()), (Some(160.0), Some(1.0)));
    assert_eq!((check(&qa_a, "create.span")["expected"].as_f64(), check(&qa_a, "create.span")["limit"].as_f64()), (Some(102.0), Some(2.0)));
    assert!(measured(&qa_a, "create.colors") <= 2.0);
    assert_eq!(qa_a["measurements"]["colors"]["leather"], LEATHER);
    let (render_a, flat_a) = measure_renders(&studio, &project, &rev_a, &first.sheet["payload"]);

    // A primeira versão fica pronta para a decisão do diretor (avisos reconhecidos), mas não é aprovada.
    for code in ["back_estimated", "concept_not_ai"] {
        studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": first.revision, "code": code}));
    }
    assert_eq!(Studio::revision(&studio.snap(&project), &first.revision)["canApprove"], true);

    // Nova revisão da ficha sobre a mesma imagem: abertura maior, couro azul, mesma altura.
    let second = approve_kit_sheet(&studio, &project, &asset, &concept, 0.2144, 0.7856, LEATHER_BLUE);
    assert_eq!((second.sheet["revision"].as_i64(), second.sheet["payload"]["heightMm"].as_f64()), (Some(2), Some(160.0)));
    assert!((second.sheet["derived"]["spanMm"].as_f64().unwrap() - 114.24).abs() < 1e-9);
    assert_ne!(second.sheet["packageHash"], first.sheet["packageHash"]);
    // G04 no caminho completo: a versão já pronta da ficha anterior não pode mais ser promovida.
    let snap = studio.snap(&project);
    assert_eq!(sheet_of(&snap, first.sheet["id"].as_str().unwrap())["state"], "superseded");
    let old = Studio::revision(&snap, &first.revision);
    assert_eq!((old["state"].as_str(), old["canApprove"].as_bool()), (Some("stale"), Some(false)));
    assert!(old["staleReason"].as_str().unwrap().contains("conceito aprovado desta peça mudou"));
    assert_eq!(Studio::work(&snap, &first.work)["state"], "stale");
    assert_eq!(studio.err("approve_revision", json!({"projectId": project, "revisionId": first.revision, "expectedRevision": head_lock(&snap, &asset)})).code, "stale");
    assert!(Studio::asset(&snap, &asset)["head"]["approvedRevisionId"].is_null());

    let (rev_b, qa_b) = reviewed(&studio, &project, &second);
    let (height_b, span_b) = (measured(&qa_b, "create.height"), measured(&qa_b, "create.span"));
    assert!((height_b - 160.0).abs() <= 1.0, "altura medida {height_b} mm");
    assert!((span_b - 114.24).abs() <= 2.0, "vão medido {span_b} mm");
    assert!((check(&qa_b, "create.span")["expected"].as_f64().unwrap() - 114.24).abs() < 1e-9);
    assert!(((span_b - span_a) - 12.24).abs() <= 2.0, "o vão avaliado cresceu {} mm", span_b - span_a);
    // Shader: erro por canal sRGB de no máximo 2/255, com o couro novo.
    assert!(measured(&qa_b, "create.colors") <= 2.0, "erro de cor {}", measured(&qa_b, "create.colors"));
    assert_eq!(qa_b["measurements"]["colors"]["leather"], LEATHER_BLUE);
    for slot in SLOTS {
        assert!(qa_b["measurements"]["colorErrors"][slot].as_f64().unwrap() <= 2.0 && qa_a["measurements"]["colorErrors"][slot].as_f64().unwrap() <= 2.0, "erro de cor de {slot}");
    }
    // Geometria avaliada: mais larga, mesma altura, GLB acompanha.
    let (ma, mb) = (&qa_a["measurements"], &qa_b["measurements"]);
    assert!(mb["widthMm"].as_f64().unwrap() - ma["widthMm"].as_f64().unwrap() > 8.0, "largura avaliada {} → {}", ma["widthMm"], mb["widthMm"]);
    assert!((mb["heightMm"].as_f64().unwrap() - ma["heightMm"].as_f64().unwrap()).abs() <= 1.0);
    assert!((mb["glb"]["widthMm"].as_f64().unwrap() - mb["widthMm"].as_f64().unwrap()).abs() <= 0.1);
    // Só o GLB entra aqui: o sha256 do .blend muda até entre builds da mesma ficha.
    assert_ne!(rev_a["glbDigest"], rev_b["glbDigest"]);

    // Renders correspondentes: as vistas mudam com a ficha.
    inspect_views(&studio, &project, &rev_a);
    inspect_views(&studio, &project, &rev_b);
    // A comparação é nos pixels decodificados: o sha256 do arquivo muda até entre renders iguais, porque o PNG
    // do Blender leva data, tempo de render e caminho nos metadados.
    let mut changed = serde_json::Map::new();
    for name in ["front", "flat_front", "silhouette", "clay_front", "side", "three_quarter", "clay_three_quarter", "game_iso"] {
        let (a, b) = (view(&studio, &project, &rev_a, name), view(&studio, &project, &rev_b, name));
        assert_eq!(a.dimensions(), b.dimensions(), "vista {name}");
        let different = a.pixels().zip(b.pixels()).filter(|(x, y)| !close(x.0, y.0, 8)).count();
        assert!(different >= 100, "a vista {name} mudou com a ficha em só {different} pixels");
        changed.insert(name.to_string(), json!(different));
    }
    let (render_b, flat_b) = measure_renders(&studio, &project, &rev_b, &second.sheet["payload"]);
    // Cores chapadas da ficha aparecem na vista sem luz; o couro de uma ficha não aparece na outra.
    for slot in SLOTS {
        assert!(render_a.flat_counts[slot].as_u64().unwrap() >= 60 && render_b.flat_counts[slot].as_u64().unwrap() >= 60, "cor de {slot} nas vistas: {} e {}", render_a.flat_counts[slot], render_b.flat_counts[slot]);
    }
    assert_eq!((count_color(&flat_a, artkit::rgb(LEATHER_BLUE), 2), count_color(&flat_b, artkit::rgb(LEATHER), 2)), (0, 0), "cada vista só tem o couro da sua ficha");
    assert!(close(render_a.grip_median, artkit::rgb(LEATHER), 2), "pega da ficha A: {:?}", render_a.grip_median);
    assert!(close(render_b.grip_median, artkit::rgb(LEATHER_BLUE), 2), "pega da ficha B: {:?}", render_b.grip_median);
    // Silhueta frontal: mesma altura, largura maior na medida da abertura.
    for rendered in [&render_a, &render_b] {
        assert!((rendered.silhouette_height_mm - 160.0).abs() <= 1.5, "altura na silhueta: {} mm", rendered.silhouette_height_mm);
    }
    let widened = render_b.silhouette_width_mm - render_a.silhouette_width_mm;
    assert!((widened - 12.24).abs() <= 2.0, "a silhueta alargou {widened} mm");

    save_views(&studio, &project, "m02", "ficha-a-", &rev_a);
    save_views(&studio, &project, "m02", "ficha-b-", &rev_b);
    studio.evidence(&project, "m02", "ficha-a-laudo-qa.json", &report_digest(&studio, &project, &qa_a));
    studio.evidence(&project, "m02", "ficha-b-laudo-qa.json", &report_digest(&studio, &project, &qa_b));
    let side = |sheet: &Value, qa: &Value, revision: &Value, rendered: &Rendered| {
        json!({
            "ficha": {"revisao": sheet["revision"], "alturaMm": sheet["payload"]["heightMm"], "vaoMm": sheet["derived"]["spanMm"], "couro": sheet["payload"]["materials"]["leather"]["color"], "pacote": sheet["packageHash"]},
            "medidoPeloQa": {"alturaMm": measured(qa, "create.height"), "vaoMm": measured(qa, "create.span"), "piorErroDeCorPor255": measured(qa, "create.colors"), "cores": qa["measurements"]["colors"], "errosDeCor": qa["measurements"]["colorErrors"], "larguraMm": qa["measurements"]["widthMm"], "profundidadeMm": qa["measurements"]["depthMm"], "triangulos": qa["measurements"]["triangles"]},
            "medidoNosRenders": {"alturaDaSilhuetaMm": rendered.silhouette_height_mm, "larguraDaSilhuetaMm": rendered.silhouette_width_mm, "medianaNaPega": artkit::hex(rendered.grip_median), "pixelsPorCorNaVistaChapada": rendered.flat_counts},
            "versao": {"numero": revision["version"], "estado": revision["state"], "vistas": revision["views"]},
        })
    };
    Studio::evidence_json(
        "m02",
        "medidas.json",
        &json!({
            "aviso": NOTICE,
            "tolerancias": {"alturaMm": 1.0, "vaoMm": 2.0, "corPor255": 2.0},
            "fichaA": side(&first.sheet, &qa_a, &rev_a, &render_a),
            "fichaB": side(&second.sheet, &qa_b, &rev_b, &render_b),
            "diferencas": {"vaoAvaliadoMm": span_b - span_a, "esperadoMm": 12.24, "larguraDaSilhuetaMm": widened, "pixelsAlteradosPorVista": changed},
            "g04": "A versão da ficha A, já pronta para decisão, ficou “stale” quando a ficha B foi aprovada; approve_revision devolveu “stale”.",
        }),
    );
}

// ───────────────────────── M03 · qualidade técnica da cópia de entrega ─────────────────────────

#[test]
fn m03_delivery_copy_passes_every_technical_rule_and_defects_are_caught() {
    let studio = Studio::new();
    let project = studio.project("Qualidade técnica");
    let attempt = imported_attempt(&studio, &project, "Estilingue do Bram", 62);
    let (revision, qa) = reviewed(&studio, &project, &attempt);
    let m = &qa["measurements"];

    // Cada regra presente uma vez e aprovada no laudo guardado.
    for rule in RULES {
        assert_eq!(qa["checks"].as_array().unwrap().iter().filter(|c| c["ruleId"] == rule).count(), 1, "regra {rule}");
        assert_eq!((check(&qa, rule)["verdict"].as_str(), check(&qa, rule)["mandatory"].as_bool()), (Some("pass"), Some(true)), "regra {rule}: {}", check(&qa, rule));
    }
    // No máximo 5.000 triângulos e 5 slots.
    let budget = check(&qa, "create.budget");
    assert!(measured(&qa, "create.budget") <= 5000.0 && budget["limit"].as_f64() == Some(5000.0), "orçamento: {budget}");
    assert_eq!(m["triangles"].as_f64(), budget["measured"].as_f64());
    assert!(m["slots"].as_u64().unwrap() <= 5 && m["slotNames"].as_array().unwrap().len() as u64 == m["slots"].as_u64().unwrap(), "slots: {}", m["slotNames"]);
    assert_eq!(revision["measurements"]["triangles"], m["triangles"], "a versão mostra o que o QA mediu");
    // Coordenadas finitas, faces válidas e não degeneradas, sem duplicação, sem borda aberta, UV não colapsada.
    for rule in ["mesh.finite", "mesh.faces", "mesh.duplicates", "mesh.open_edges", "uv.valid"] {
        assert_eq!((measured(&qa, rule), check(&qa, rule)["limit"].as_f64()), (0.0, Some(0.0)), "regra {rule}: {}", check(&qa, rule));
    }
    assert!(m["uvArea"].as_f64().unwrap() > 0.0 && m["vertices"].as_u64().unwrap() > 0);

    // Junções, densidade e limitações relatadas.
    let notes: Vec<&str> = qa["notes"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    for word in ["Junção:", "Densidade UV", "Limitação:"] {
        assert!(notes.iter().any(|n| n.contains(word)), "nota “{word}” no laudo: {notes:?}");
    }
    let junction = &m["junction"];
    assert_eq!((junction["woodIslands"].as_u64(), junction["openEdges"].as_u64()), (Some(1), Some(0)), "junção: {junction}");
    assert!(junction["triangles"].as_u64().unwrap() > 0 && junction["maxDihedralDeg"].as_f64().unwrap() < 60.0, "junção: {junction}");
    assert!(m["uvDensityPxPerM512"].as_f64().unwrap() > 0.0);
    let limitations: Vec<&str> = revision["limitations"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(limitations.iter().any(|l| l.contains("Verso e profundidade são estimados")) && limitations.len() >= 3, "limitações: {limitations:?}");
    let provenance = revision["provenance"].as_array().unwrap();
    let source_of = |param: &str| provenance.iter().find(|p| p["param"] == param).map(|p| p["source"].as_str().unwrap().to_string());
    assert_eq!((source_of("heightMm").as_deref(), source_of("gripRadiusMm").as_deref(), source_of("armRadiusMm").as_deref()), (Some("ficha"), Some("estimado"), Some("receita")), "proveniência: {}", revision["provenance"]);
    assert!(revision["parts"].as_array().unwrap().len() >= 10);

    // Inspeção em cinza e em material, de frente, de lado e em ¾.
    let views = inspect_views(&studio, &project, &revision);
    for name in ["front", "side", "three_quarter", "clay_front", "clay_side", "clay_three_quarter"] {
        studio.evidence(&project, "m03", &format!("{name}.png"), revision["views"][name].as_str().unwrap());
    }
    // O cinza não leva as cores da ficha; o material leva.
    let (clay, material) = (view(&studio, &project, &revision, "clay_front"), view(&studio, &project, &revision, "front"));
    let saturated = |img: &image::RgbImage| img.pixels().filter(|p| p.0.iter().max().unwrap() - p.0.iter().min().unwrap() > 40).count();
    assert!(saturated(&clay) * 20 < saturated(&material).max(1), "cinza com {} pixels coloridos, material com {}", saturated(&clay), saturated(&material));

    // Defeitos propositais numa cópia, verificados pelo worker de QA do produto e julgados pelas regras seladas.
    // Não há gancho de falha no caminho de criação: o QA roda direto, com o manifesto no formato do aplicativo.
    let (payload, sealed_rules, rules_hash) = sealed(&studio, &project, &attempt.work);
    assert_eq!(rules::rules_hash(&sealed_rules), rules_hash);
    let bench = tempfile::tempdir().unwrap();
    let (source, glb) = copy_out(&studio, &project, &revision, &bench.path().join("original"));
    let (control, control_failing, control_verdict) = judge_directly(&source, &glb, &payload["brief"], &sealed_rules, &bench.path().join("controle"));
    assert_eq!((control_failing.clone(), control_verdict), (Vec::<String>::new(), Verdict::Pass), "controle sem defeito: {control_failing:?}");
    assert_eq!(control["measurements"]["triangles"], m["triangles"], "o QA direto mede os mesmos arquivos");
    let defects = [
        ("open_edge", "mesh.open_edges", "borda aberta não declarada"),
        ("duplicate_face", "mesh.duplicates", "face duplicada coplanar"),
        ("collapse_uv", "uv.valid", "UV colapsada"),
        ("degenerate", "mesh.faces", "face degenerada"),
        ("flat_plane", "create.volume", "plano no lugar da peça"),
        ("non_finite", "mesh.finite", "coordenada não finita"),
    ];
    let mut caught = Vec::new();
    for (mutation, rule, what) in defects {
        let (mutated, mutated_glb) = mutate(&source, &glb, mutation, &bench.path().join(mutation));
        let (_, failing, verdict) = judge_directly(&mutated, &mutated_glb, &payload["brief"], &sealed_rules, &bench.path().join(format!("{mutation}-qa")));
        assert!(failing.iter().any(|id| id == rule), "{what}: {rule} deveria reprovar; reprovadas: {failing:?}");
        assert_eq!(verdict, Verdict::Fail, "{what}");
        caught.push(json!({"defeito": what, "estimulo": mutation, "regraEsperada": rule, "regrasReprovadas": failing}));
    }
    assert_eq!(util::sha256_hex(&std::fs::read(&source).unwrap()), revision["blendDigest"].as_str().unwrap(), "os estímulos não alteraram o fonte");

    studio.evidence(&project, "m03", "laudo-qa.json", &report_digest(&studio, &project, &qa));
    Studio::evidence_json(
        "m03",
        "resumo.json",
        &json!({
            "aviso": NOTICE,
            "regras": qa["checks"].as_array().unwrap().iter().map(|c| json!({"regra": c["ruleId"], "medido": c["measured"], "limite": c["limit"], "unidade": c["unit"], "veredito": c["verdict"], "evidencia": c["evidence"]})).collect::<Vec<_>>(),
            "orcamento": {"triangulos": m["triangles"], "slots": m["slots"], "nomesDosSlots": m["slotNames"]},
            "juncao": junction, "densidadeUvPxPorM512": m["uvDensityPxPerM512"], "percentisDeDensidade": m["uvDensityPercentiles"],
            "notasDoQa": notes, "limitacoesDoConstrutor": limitations, "proveniencia": revision["provenance"], "partes": revision["parts"],
            "vistas": views,
            "defeitosPropositais": {"comoRodou": "create_mutate.py numa cópia + qa_create.py do produto direto, com o manifesto no formato selado; julgado por rules::evaluate com as regras do briefing", "controleSemDefeito": "13 regras aprovadas", "casos": caught},
        }),
    );
}

#[test]
fn m03_triangle_budget_of_the_sheet_is_kept_or_refused_by_atlas() {
    let studio = Studio::new();
    let project = studio.project("Orçamento de triângulos");
    let budgeted = |name: &str, mark: u8, triangles: u64| -> Attempt {
        let asset = new_asset(&studio, &project, name, "slingshot");
        let concept = import_png(&studio, &project, &asset, "referencia-desenhada.png", &schematic_png(1000, 1000, 0.245, 0.755, LEATHER, mark));
        let mut payload = kit_sheet(0.245, 0.755, LEATHER);
        payload["budget"]["triangles"] = json!(triangles);
        let draft = draft_sheet(&studio, &project, &asset, concept["id"].as_str().unwrap(), &payload);
        // O orçamento de triângulos depende da geometria: a ficha é aprovada e quem responde é Atlas.
        assert_eq!(draft["missing"], json!([]), "ficha com orçamento de {triangles} triângulos");
        let approved = approve_sheet(&studio, &project, &asset, &draft);
        let work = approved["workId"].as_str().expect("trabalho de criação").to_string();
        let revision = revision_of_work(&studio.snap(&project), &work)["id"].as_str().unwrap().to_string();
        Attempt { asset, sheet: approved["sheet"].clone(), work, revision }
    };

    // Orçamento menor que o padrão, ainda alcançável: Atlas simplifica o corpo e o QA julga contra o teto da ficha.
    let tight = budgeted("Estilingue de 3.000 triângulos", 65, 3000);
    let (revision, qa) = reviewed(&studio, &project, &tight);
    let budget = check(&qa, "create.budget");
    assert_eq!((budget["limit"].as_f64(), budget["verdict"].as_str()), (Some(3000.0), Some("pass")), "orçamento: {budget}");
    let triangles = measured(&qa, "create.budget");
    assert!(triangles <= 3000.0 && qa["measurements"]["slots"].as_u64().unwrap() <= 5, "{triangles} triângulos");
    assert!(revision["limitations"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().contains("um nível de subdivisão a menos")), "limitações: {}", revision["limitations"]);
    assert!((measured(&qa, "create.height") - 160.0).abs() <= 1.0 && (measured(&qa, "create.span") - 102.0).abs() <= 2.0);

    // Orçamento que a receita não alcança: Atlas recusa com o motivo. Nada é construído nem vai para revisão.
    let impossible = budgeted("Estilingue de 1.200 triângulos", 66, 1200);
    assert_eq!(studio.run(), 1, "só o job de construção roda");
    let snap = studio.snap(&project);
    let jobs = jobs_of_work(&snap, &impossible.work);
    let build = jobs.iter().find(|j| j["kind"] == "build").unwrap();
    assert_eq!((build["status"].as_str(), build["error"]["code"].as_str()), (Some("failed"), Some("brief_budget_unreachable")), "construção: {}", build["error"]);
    let reason = build["error"]["message"].as_str().unwrap();
    assert!(reason.contains("acima do orçamento de 1200"), "motivo: {reason}");
    assert!(jobs.iter().filter(|j| j["kind"] != "build").all(|j| j["status"] == "cancelled" && j["error"]["code"] == "dependency_failed"));
    let work = Studio::work(&snap, &impossible.work);
    assert_eq!((work["state"].as_str(), work["blockReason"].as_str()), (Some("blocked"), Some(reason)));
    let refused = Studio::revision(&snap, &impossible.revision);
    assert_eq!(refused["state"], "failed");
    assert!(refused["blendDigest"].is_null() && refused["glbDigest"].is_null() && refused["views"] == json!({}) && refused["latestQaRunId"].is_null(), "nada foi guardado: {refused}");
    assert_eq!(refused["canApprove"], false);
    assert_eq!(studio.err("approve_revision", json!({"projectId": project, "revisionId": impossible.revision, "expectedRevision": head_lock(&snap, &impossible.asset)})).code, "approval_blocked");
    let limits: Vec<&str> = snap["thread"]["messages"].as_array().unwrap().iter().filter(|x| x["kind"] == "limit" && x["workId"] == impossible.work.as_str()).filter_map(|x| x["text"].as_str()).collect();
    assert_eq!(limits.len(), 1, "um aviso do Gestor: {limits:?}");
    assert!(limits[0].contains(reason));
    Studio::evidence_json(
        "m03",
        "orcamento-de-triangulos.json",
        &json!({
            "aviso": NOTICE,
            "orcamentoDe3000": {"medido": triangles, "regra": budget, "limitacoes": revision["limitations"], "alturaMm": measured(&qa, "create.height"), "vaoMm": measured(&qa, "create.span")},
            "orcamentoDe1200": {"erroDoJobDeConstrucao": build["error"], "trabalho": {"estado": work["state"], "motivo": work["blockReason"], "acoes": work["actions"]}, "versao": refused["state"], "avisoDoGestor": limits[0], "ficha": impossible.sheet["payload"]["budget"]},
        }),
    );

    // O trabalho recusado tem saída pela tela: cancelar. Repetir daria a mesma recusa, por isso não é oferecido.
    let commands: Vec<&str> = work["actions"].as_array().unwrap().iter().filter_map(|a| a["command"].as_str()).collect();
    assert_eq!(commands, vec!["cancel_work"], "ações do trabalho bloqueado: {}", work["actions"]);
    assert_eq!(studio.err("retry_work", json!({"projectId": project, "workId": impossible.work, "reason": ""})).code, "work_not_retryable");
    assert_eq!(studio.ok("cancel_work", json!({"projectId": project, "workId": impossible.work}))["state"], "cancelled");
    let snap = studio.snap(&project);
    assert_eq!(Studio::work(&snap, &impossible.work)["state"], "cancelled");
    assert!(!snap["decisions"].as_array().unwrap().iter().any(|d| d["workId"] == impossible.work.as_str()), "o trabalho cancelado sai das pendências: {}", snap["decisions"]);
}

// ───────────────────────── M04 · GLB isolado e GLB corrompido ─────────────────────────

#[test]
fn m04_glb_reimports_in_isolation_and_a_corrupt_glb_never_reaches_review() {
    let studio = Studio::new();
    let project = studio.project("GLB isolado");
    let attempt = imported_attempt(&studio, &project, "Estilingue do Bram", 63);
    let (revision, qa) = reviewed(&studio, &project, &attempt);
    let m = &qa["measurements"];
    let colors = &attempt.sheet["payload"]["materials"];

    // 1. O QA reimporta o GLB em cena vazia: caixa a no máximo 0,1 mm da cópia avaliada, eixos, componentes e cores.
    let roundtrip = check(&qa, "glb.roundtrip");
    assert_eq!((roundtrip["verdict"].as_str(), roundtrip["limit"].as_f64()), (Some("pass"), Some(0.1)), "{roundtrip}");
    assert!(measured(&qa, "glb.roundtrip") <= 0.1);
    assert_eq!((check(&qa, "glb.axes")["verdict"].as_str(), measured(&qa, "glb.axes")), (Some("pass"), 0.0));
    let g = &m["glb"];
    assert_eq!((g["triangles"].clone(), g["materials"].clone(), g["components"].clone()), (m["triangles"].clone(), m["slots"].clone(), m["componentsWelded"].clone()), "triângulos, materiais e componentes do GLB: {g}");
    assert!(g["bboxErrorMm"].as_f64().unwrap() <= 0.1 && g["worstCornerMm"].as_f64().unwrap() <= 0.1 && g["worstColorChannel"].as_f64().unwrap() <= 2.0, "GLB: {g}");
    assert_eq!((g["externalReferences"].clone(), g["images"].clone()), (json!([]), json!(0)));
    for (axis, key) in ["widthMm", "depthMm", "heightMm"].iter().enumerate() {
        assert!((g[*key].as_f64().unwrap() - m[*key].as_f64().unwrap()).abs() <= 0.1, "dimensão {key} (eixo {axis})");
    }

    // 2. Leitura do arquivo sem Blender: nada fora do próprio GLB, altura em +Y no arquivo, cores da ficha.
    let bytes = stored(&studio, &project, revision["glbDigest"].as_str().unwrap());
    let gltf = parse_glb(&bytes).expect("contêiner GLB válido");
    let mut found = Vec::new();
    uris(&gltf, &mut found);
    assert!(found.is_empty(), "referências externas: {found:?}");
    assert!(gltf.get("images").is_none() && gltf.get("textures").is_none() && gltf["buffers"].as_array().unwrap().len() == 1);
    assert!(gltf["nodes"].as_array().unwrap().iter().all(|n| ["matrix", "rotation", "scale", "translation"].iter().all(|k| n.get(k).is_none())), "nós sem transformação: {}", gltf["nodes"]);
    let (mut low, mut high) = ([f64::MAX; 3], [f64::MIN; 3]);
    for primitive in gltf["meshes"].as_array().unwrap().iter().flat_map(|mesh| mesh["primitives"].as_array().unwrap()) {
        let accessor = &gltf["accessors"][primitive["attributes"]["POSITION"].as_u64().unwrap() as usize];
        for axis in 0..3 {
            low[axis] = low[axis].min(accessor["min"][axis].as_f64().unwrap());
            high[axis] = high[axis].max(accessor["max"][axis].as_f64().unwrap());
        }
    }
    // glTF usa metros e +Y para cima: X largura, Y altura, Z profundidade.
    let file_mm: Vec<f64> = (0..3).map(|axis| (high[axis] - low[axis]) * 1000.0).collect();
    for (axis, key) in ["widthMm", "heightMm", "depthMm"].iter().enumerate() {
        assert!((file_mm[axis] - m[*key].as_f64().unwrap()).abs() <= 0.1, "no arquivo, {key} = {} mm; cópia avaliada {}", file_mm[axis], m[*key]);
    }
    assert!(file_mm[1] > file_mm[0] && file_mm[1] > file_mm[2] && (file_mm[1] - 160.0).abs() <= 1.0, "altura em +Y no arquivo: {file_mm:?}");
    let file_materials = gltf["materials"].as_array().unwrap();
    assert_eq!(file_materials.iter().map(|x| x["name"].as_str().unwrap()).collect::<BTreeSet<_>>(), SLOTS.iter().copied().collect::<BTreeSet<_>>());
    for material in file_materials {
        let expected = artkit::rgb(colors[material["name"].as_str().unwrap()]["color"].as_str().unwrap());
        let factor = &material["pbrMetallicRoughness"]["baseColorFactor"];
        for channel in 0..3 {
            assert!((srgb(factor[channel].as_f64().unwrap()) - expected[channel] as f64).abs() <= 2.0, "cor de {} no arquivo: {factor}", material["name"]);
        }
    }

    // 3. Reimportação isolada com script próprio do teste (sem worker do produto e sem laudo).
    let bench = tempfile::tempdir().unwrap();
    let (source, glb) = copy_out(&studio, &project, &revision, &bench.path().join("original"));
    let opened = common::run_test_script("list_parts.py", "list_parts", json!({"blend": source.to_string_lossy(), "glb": glb.to_string_lossy()}), &bench.path().join("isolado"));
    let isolated = &opened["glb"];
    let delivery = opened["blend"]["objects"].as_array().unwrap().iter().find(|o| o["name"] == DELIVERY).expect("cópia de entrega no .blend");
    let mut worst: f64 = 0.0;
    for bound in ["min", "max"] {
        for axis in 0..3 {
            let reimported = isolated["bboxMm"][bound][axis].as_f64().unwrap();
            worst = worst.max((reimported - delivery["bboxMm"][bound][axis].as_f64().unwrap()).abs()).max((reimported - m["bboxMm"][bound][axis].as_f64().unwrap()).abs());
        }
    }
    assert!(worst <= 0.1, "caixa do GLB reimportado a {worst} mm da cópia avaliada");
    let dims = isolated["dimensionsMm"].as_array().unwrap();
    assert!(dims[2].as_f64().unwrap() > dims[0].as_f64().unwrap() && dims[2].as_f64().unwrap() > dims[1].as_f64().unwrap(), "reimportado com a altura em Z: {dims:?}");
    assert_eq!((isolated["triangles"].clone(), isolated["images"].clone()), (m["triangles"].clone(), json!([])));
    for material in isolated["materials"].as_array().unwrap() {
        let expected = artkit::rgb(colors[material["name"].as_str().unwrap()]["color"].as_str().unwrap());
        assert_eq!(material["imageNodes"], 0);
        for channel in 0..3 {
            assert!((material["baseColor"][channel].as_f64().unwrap() - expected[channel] as f64).abs() <= 2.0, "cor de {} reimportada: {}", material["name"], material["baseColor"]);
        }
    }
    assert_eq!(isolated["materials"].as_array().unwrap().len(), 5);

    // 4. Eixo trocado é pego: GLB exportado com Z para cima reprova no QA do produto.
    let (payload, sealed_rules, _) = sealed(&studio, &project, &attempt.work);
    let (mutated, mutated_glb) = mutate(&source, &glb, "glb_zup", &bench.path().join("glb_zup"));
    let (_, zup_failing, zup_verdict) = judge_directly(&mutated, &mutated_glb, &payload["brief"], &sealed_rules, &bench.path().join("glb_zup-qa"));
    assert!(zup_failing.iter().any(|id| id == "glb.axes") && zup_verdict == Verdict::Fail, "GLB com Z para cima: reprovadas {zup_failing:?}");

    studio.evidence(&project, "m04", "prop.glb", revision["glbDigest"].as_str().unwrap());
    studio.evidence(&project, "m04", "laudo-qa.json", &report_digest(&studio, &project, &qa));
    Studio::evidence_json(
        "m04",
        "glb-isolado.json",
        &json!({
            "aviso": NOTICE,
            "regrasDoQa": {"glb.roundtrip": roundtrip, "glb.axes": check(&qa, "glb.axes")},
            "copiaAvaliadaMm": {"largura": m["widthMm"], "profundidade": m["depthMm"], "altura": m["heightMm"], "caixa": m["bboxMm"]},
            "glbSegundoOQa": g,
            "arquivoSemBlender": {"extensaoXYZmm": file_mm, "materiais": file_materials.iter().map(|x| x["name"].clone()).collect::<Vec<_>>(), "uris": found, "imagens": 0, "bytes": bytes.len()},
            "reimportacaoIsolada": {"caixaMm": isolated["bboxMm"], "dimensoesMm": isolated["dimensionsMm"], "piorDiferencaMm": worst, "triangulos": isolated["triangles"], "materiais": isolated["materials"]},
            "eixoTrocado": {"estimulo": "glb_zup", "regrasReprovadas": zup_failing},
        }),
    );

    // 5. GLB corrompido no caminho de criação: falha técnica do QA, nunca em revisão.
    let good_len = bytes.len();
    let broken = imported_attempt(&studio, &project, "Estilingue com GLB corrompido", 64);
    studio.core.inject(Fault::CorruptGlb);
    let revision = produce(&studio, &project, &broken);
    let snap = studio.snap(&project);
    let jobs = jobs_of_work(&snap, &broken.work);
    let status = |kind: &str| jobs.iter().find(|j| j["kind"] == kind).map(|j| j["status"].as_str().unwrap().to_string());
    assert_eq!((status("build").as_deref(), status("render").as_deref(), status("qa_create").as_deref()), (Some("succeeded"), Some("succeeded"), Some("failed")));
    assert_eq!(revision["state"], "qa_error", "versão: {}", revision["state"]);
    let truncated = stored(&studio, &project, revision["glbDigest"].as_str().unwrap());
    assert!(truncated.len() < good_len / 2 && parse_glb(&truncated).is_err(), "GLB guardado com {} bytes", truncated.len());
    let run = report(&studio, &project, &revision);
    assert_eq!(run["verdict"], "error");
    assert!(run["checks"].as_array().unwrap().is_empty() && run["error"]["code"].is_string(), "laudo técnico: {run}");
    assert_eq!(revision["canApprove"], false);
    assert!(revision["blockers"][0].as_str().unwrap().contains("falha técnica"), "pendências: {}", revision["blockers"]);
    assert_eq!(studio.err("approve_revision", json!({"projectId": project, "revisionId": broken.revision, "expectedRevision": head_lock(&snap, &broken.asset)})).code, "approval_blocked");
    assert_eq!(Studio::work(&snap, &broken.work)["state"], "failed");
    let reviews: i64 = studio.query("SELECT COUNT(*) FROM events WHERE project_id = ?1 AND entity = 'revision' AND entity_id = ?2 AND state = 'in_review'", &[&project, &broken.revision]);
    assert_eq!(reviews, 0, "a versão nunca esteve em revisão");
    assert!(Studio::asset(&snap, &broken.asset)["head"]["approvedRevisionId"].is_null());
    let errors: Vec<&str> = snap["thread"]["messages"].as_array().unwrap().iter().filter(|x| x["kind"] == "error" && x["workId"] == broken.work.as_str()).filter_map(|x| x["text"].as_str()).collect();
    assert_eq!(errors.len(), 1, "um aviso do Gestor: {errors:?}");
    assert!(errors[0].contains("falha técnica (não é reprovação)"));

    // Saída para o diretor: uma nova tentativa reconstrói tudo a partir da ficha; a versão com o GLB cortado fica no histórico.
    let retried = studio.ok("retry_work", json!({"projectId": project, "workId": broken.work, "reason": ""}));
    let rebuilt_id = retried["revisionId"].as_str().expect("nova versão").to_string();
    assert_ne!(rebuilt_id, broken.revision);
    assert_eq!(studio.run(), 3);
    let after = studio.snap(&project);
    let rebuilt = Studio::revision(&after, &rebuilt_id);
    assert_eq!(rebuilt["state"], "in_review", "nova tentativa: {}", rebuilt["blockers"]);
    assert!(parse_glb(&stored(&studio, &project, rebuilt["glbDigest"].as_str().unwrap())).is_ok());
    assert_eq!(Studio::revision(&after, &broken.revision)["state"], "qa_error", "a versão com o GLB cortado não muda");
    assert!(Studio::asset(&after, &broken.asset)["head"]["approvedRevisionId"].is_null());
    Studio::evidence_json(
        "m04",
        "glb-corrompido.json",
        &json!({"estimulo": "Fault::CorruptGlb (GLB cortado a um terço antes de ser guardado)", "bytesDoGlbIntegro": good_len, "bytesDoGlbGuardado": truncated.len(), "leituraSemBlender": parse_glb(&truncated).unwrap_err(), "jobs": jobs.iter().map(|j| json!({"etapa": j["kind"], "estado": j["status"], "erro": j["error"]})).collect::<Vec<_>>(), "versao": revision["state"], "laudo": {"veredito": run["verdict"], "erro": run["error"]}, "pendencias": revision["blockers"], "avisoDoGestor": errors[0], "novaTentativa": {"versao": rebuilt["version"], "estado": rebuilt["state"]}}),
    );
}

/// Peça construída aqui muda de tamanho pela ficha, nunca por escala: o Gestor diz isso de saída, sem
/// perguntar alvo nem apoio. A cópia de entrega, guardada numa coleção desligada, nunca é oferecida como alvo.
#[test]
fn m01_built_piece_changes_size_through_the_sheet_and_the_stored_copy_is_never_a_target() {
    let studio = Studio::new();
    let project = studio.project("Ajuste em peça construída");
    let attempt = imported_attempt(&studio, &project, "Estilingue construído", 81);
    let (revision, _) = reviewed(&studio, &project, &attempt);
    for warning in revision["warnings"].as_array().unwrap() {
        studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": attempt.revision, "code": warning["code"]}));
    }
    studio.ok("approve_revision", json!({"projectId": project, "revisionId": attempt.revision, "expectedRevision": head_lock(&studio.snap(&project), &attempt.asset)}));
    studio.run();
    let snap = studio.snap(&project);
    let asset = Studio::asset(&snap, &attempt.asset).clone();
    assert_eq!(asset["inspectionState"], "ready", "inspeção da peça aprovada: {}", snap["jobs"]);
    let parts: Vec<&str> = asset["inspection"]["objects"].as_array().unwrap().iter().filter(|o| o["editable"] == true).map(|o| o["name"].as_str().unwrap()).collect();
    assert!(parts.len() >= 10 && parts.contains(&"VS_Sling_Wood") && !parts.contains(&DELIVERY), "partes ajustáveis: {parts:?}");
    let (works, jobs, revisions): (i64, i64, i64) = (
        studio.query("SELECT COUNT(*) FROM works WHERE project_id = ?1", &[&project]),
        studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1", &[&project]),
        studio.query("SELECT COUNT(*) FROM revisions WHERE project_id = ?1", &[&project]),
    );

    // O pedido da jornada de ajuste, feito sobre a peça construída: limite com o caminho certo, nenhuma pergunta, nenhum trabalho.
    let sent = studio.say(&project, "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão", Some(&attempt.asset));
    assert!(sent["workIds"].as_array().unwrap().is_empty(), "nenhum trabalho: {sent}");
    assert_eq!(sent["replyIds"].as_array().unwrap().len(), 1, "uma resposta só: {sent}");
    let reply = Studio::message(&studio.snap(&project), sent["replyIds"][0].as_str().unwrap()).clone();
    assert_eq!((reply["kind"].as_str(), reply["author"].as_str()), (Some("limit"), Some("manager")), "resposta: {reply}");
    assert!(reply["question"].is_null(), "sem pergunta antes do limite: {reply}");
    let text = reply["text"].as_str().unwrap().to_string();
    assert!(text.contains("“Estilingue construído” foi construída pelo estúdio a partir de uma ficha") && text.contains("altere a altura na ficha em Arte e aprove uma nova revisão"), "texto: {text}");
    assert_eq!((reply["route"]["area"].as_str(), reply["route"]["assetId"].as_str()), (Some("arte"), Some(attempt.asset.as_str())), "o limite leva à Arte da peça: {reply}");
    assert_eq!(studio.run(), 0, "nada entrou na fila");
    let after: (i64, i64, i64) = (
        studio.query("SELECT COUNT(*) FROM works WHERE project_id = ?1", &[&project]),
        studio.query("SELECT COUNT(*) FROM jobs WHERE project_id = ?1", &[&project]),
        studio.query("SELECT COUNT(*) FROM revisions WHERE project_id = ?1", &[&project]),
    );
    assert_eq!(after, (works, jobs, revisions), "nenhum trabalho, etapa ou versão nasceu do pedido");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &attempt.asset)["head"]["approvedRevisionId"], attempt.revision.as_str());
    assert_eq!(Studio::revision(&snap, &attempt.revision)["blendDigest"], revision["blendDigest"], "a fonte aprovada continua a mesma");

    // Definir o alvo por comando: a cópia de entrega é recusada, com o motivo que a inspeção deu.
    let refused = studio.err("set_target", json!({"projectId": project, "assetId": attempt.asset, "target": DELIVERY, "anchor": {"kind": "object", "name": ROOT}}));
    assert_eq!(refused.code, "target_ineligible");
    assert!(refused.message.contains("Está oculta ou desligada na cena."), "motivo da recusa: {}", refused.message);
    assert!(Studio::asset(&studio.snap(&project), &attempt.asset)["target"].is_null(), "nenhum alvo ficou registrado");
    Studio::evidence_json(
        "m01",
        "ajuste-em-peca-construida.json",
        &json!({"partesAjustaveis": parts, "pedido": "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão", "resposta": reply, "recusaDaCopiaDeEntrega": {"codigo": refused.code, "mensagem": refused.message}}),
    );
}
