//! Critério S01 pelo núcleo: caminhos, links, URLs, entradas grandes e texto hostil em nome de objeto.
//! Tudo roda em pastas temporárias e projetos descartáveis.

mod common;

use base64::Engine;
use common::{Studio, fixture, run_test_script, test_png};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use vultorstudio_lib::commands::media;
use vultorstudio_lib::util;

fn f(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().expect("lista")
}

fn junction(link: &Path, target: &Path) {
    let out = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(link).arg(target).output().expect("mklink");
    assert!(out.status.success(), "junction de teste: {}", String::from_utf8_lossy(&out.stderr));
}

/// Responde às perguntas do Gestor até o plano: escolhe o objeto pelo rótulo e, se preciso, o apoio.
fn plan_for(studio: &Studio, project: &str, asset: &str, text: &str, target: &str, anchor: &str) -> Value {
    let mut sent = studio.say(project, text, Some(asset));
    for _ in 0..3 {
        let snap = studio.snap(project);
        let message = Studio::message(&snap, sent["replyIds"][0].as_str().expect("resposta")).clone();
        if message["kind"] != "question" {
            assert_eq!(message["kind"], "plan", "{message}");
            return sent;
        }
        let wanted = if message["question"]["kind"] == "target" { target } else { anchor };
        let option = list(&message["question"]["options"]).iter().find(|o| o["label"] == wanted).unwrap_or_else(|| panic!("opção {wanted}: {}", message["question"])).clone();
        sent = studio.ok("answer_clarification", json!({"projectId": project, "messageId": message["id"], "optionId": option["id"]}));
    }
    panic!("o Gestor não chegou a um plano");
}

#[test]
fn s01_paths_links_urls_and_oversized_inputs_are_refused() {
    let studio = Studio::new();
    let core = &studio.core;
    let project = studio.project("Peça d'água");
    let outside = tempfile::Builder::new().prefix("vs fora d'água ").tempdir().unwrap();
    let real = outside.path().join("alvo real");
    std::fs::create_dir_all(&real).unwrap();
    let blend = real.join("cena.blend");
    std::fs::copy(fixture("sling_calibration"), &blend).unwrap();

    // Rede, traversal, relativo e URL nunca viram seleção.
    for bad in [
        r"\\servidor\partilha\cena.blend",
        r"\\?\UNC\servidor\partilha\cena.blend",
        r"\\.\PhysicalDrive0",
        "//servidor/partilha/cena.blend",
        r"C:\Users\..\Windows\win.ini",
        "cena.blend",
        r"..\cena.blend",
        "file:///C:/Windows/win.ini",
        "http://127.0.0.1:8188/cena.blend",
    ] {
        for purpose in ["blend", "image", "export_dir", "blender_exe", "csv_dir"] {
            let refused = core.register_selection(purpose, Path::new(bad)).expect_err(bad);
            assert_eq!(refused.code, "path_refused", "{purpose} {bad}");
        }
    }

    // Link para fora: junction no caminho é recusada, na escolha e de novo no uso.
    let link = outside.path().join("atalho");
    junction(&link, &real);
    assert!(link.join("cena.blend").is_file(), "a junction de teste aponta para a pasta real");
    for (purpose, path) in [("blend", link.join("cena.blend")), ("export_dir", link.clone()), ("csv_dir", link.clone())] {
        assert_eq!(core.register_selection(purpose, &path).unwrap_err().code, "path_refused", "{purpose}");
    }
    let swapped = outside.path().join("saída");
    std::fs::create_dir_all(&swapped).unwrap();
    let token = core.register_selection("export_dir", &swapped).unwrap().token;
    std::fs::remove_dir(&swapped).unwrap();
    junction(&swapped, &real);
    assert_eq!(studio.err("set_export_dir", json!({"projectId": project, "selectionToken": token})).code, "path_refused");
    assert!(studio.snap(&project)["project"]["exportDirLabel"].is_null());

    // Token forjado, de outro propósito ou reutilizado.
    let import = |token: &str| studio.cmd("import_asset", json!({"projectId": project, "selectionToken": token, "name": "Cena", "originNote": "Cena de teste"}));
    for forged in [r"..\..\Windows\win.ini", r"C:\Windows\win.ini", "", "00000000-0000-4000-8000-000000000000"] {
        assert_eq!(import(forged).unwrap_err().code, "selection_invalid", "{forged}");
    }
    let picture = outside.path().join("imagem.png");
    std::fs::write(&picture, test_png(8, 8, 3)).unwrap();
    let image_token = core.register_selection("image", &picture).unwrap().token;
    assert_eq!(import(&image_token).unwrap_err().code, "selection_invalid");
    let fake = outside.path().join("falso.blend");
    std::fs::write(&fake, b"MZ isto nao e um arquivo do Blender").unwrap();
    assert_eq!(import(&core.register_selection("blend", &fake).unwrap().token).unwrap_err().code, "not_blend");
    let renamed = outside.path().join("cena.txt");
    std::fs::copy(&blend, &renamed).unwrap();
    assert_eq!(import(&core.register_selection("blend", &renamed).unwrap().token).unwrap_err().code, "not_blend");
    let not_blender = PathBuf::from(std::env::var_os("SystemRoot").expect("SystemRoot")).join("System32").join("cmd.exe");
    let exe_token = core.register_selection("blender_exe", &not_blender).unwrap().token;
    assert_eq!(studio.err("configure_connector", json!({"kind": "blender", "selectionToken": exe_token, "baseUrl": null, "model": null})).code, "path_refused");
    // O nome certo com outra extensão também é recusado: um script rodaria pelo interpretador de comandos.
    for name in ["blender.bat", "blender.cmd", "blender"] {
        let script = outside.path().join(name);
        std::fs::write(&script, b"@echo off\r\n").unwrap();
        let token = core.register_selection("blender_exe", &script).unwrap().token;
        assert_eq!(studio.err("configure_connector", json!({"kind": "blender", "selectionToken": token, "baseUrl": null, "model": null})).code, "path_refused", "{name}");
    }

    let token = core.register_selection("blend", &blend).unwrap().token;
    let imported = import(&token).expect("importação legítima");
    assert_eq!(import(&token).unwrap_err().code, "selection_invalid", "o token vale uma vez");
    assert_eq!(studio.snap(&project)["assets"].as_array().unwrap().len(), 1);
    studio.run();

    // IDs que não são UUID nunca chegam a uma consulta nem a um caminho.
    for bad in ["../../Windows", "..", r"C:\Windows", "abc", "", "00000000-0000-4000-8000-00000000000g"] {
        assert_eq!(studio.err("get_snapshot", json!({"projectId": bad})).code, "invalid_input", "{bad}");
        assert_eq!(studio.err("get_plan", json!({"projectId": project, "workId": bad})).code, "invalid_input", "{bad}");
        assert!(media::image_bytes(core, bad, &"a".repeat(64), 0).is_err());
    }
    assert_eq!(studio.err("get_snapshot", json!({"projectId": "00000000-0000-4000-8000-000000000000"})).code, "not_found");

    // Arquivos do projeto para a tela: só imagens registradas no projeto pedido.
    let snap = studio.snap(&project);
    let asset = Studio::asset(&snap, imported["assetId"].as_str().unwrap()).clone();
    let thumb = asset["thumbDigest"].as_str().expect("miniatura da peça").to_string();
    let source = asset["sourceDigest"].as_str().unwrap().to_string();
    let full = media::image_bytes(core, &project, &thumb, 0).expect("imagem do projeto");
    let small = image::load_from_memory(&media::image_bytes(core, &project, &thumb, 64).unwrap()).unwrap();
    assert!(image::load_from_memory(&full).is_ok() && small.width() <= 64 && small.height() <= 64);
    assert_eq!(media::image_bytes(core, &project, &source, 0).unwrap_err().code, "not_image", "o .blend não sai como imagem");
    for bad in ["../../../Windows/win.ini", r"..\..\x", "", "zz", &format!("{}/../{thumb}", &thumb[..2]), &thumb.to_uppercase()[..63]] {
        assert!(media::image_bytes(core, &project, bad, 0).is_err(), "{bad}");
    }
    let other = studio.project("Outro projeto");
    assert!(media::image_bytes(core, &other, &thumb, 0).is_err(), "arquivo de outro projeto");

    // Endereço arbitrário: só http em loopback, com porta, sem caminho nem credenciais.
    let stored = |kind: &str| -> String { studio.query("SELECT config FROM connectors WHERE kind = ?1", &[&kind]) };
    let before = (stored("comfyui"), stored("ollama"));
    for bad in [
        "http://example.com:8188",
        "https://127.0.0.1:8188",
        "http://127.0.0.1.evil.test:8188",
        "http://usuario:senha@127.0.0.1:8188",
        "http://127.0.0.1:8188/api?x=1",
        "http://127.0.0.1:8188/caminho",
        "file:///C:/Windows/win.ini",
        "http://192.168.0.10:8188",
        "http://0.0.0.0:8188",
        "http://[::ffff:8.8.8.8]:8188",
        "ftp://127.0.0.1:2121",
        "http://127.0.0.1",
        "javascript:alert(1)",
        r"\\servidor\partilha",
        "127.0.0.1:8188",
    ] {
        for kind in ["comfyui", "ollama"] {
            let refused = studio.err("configure_connector", json!({"kind": kind, "selectionToken": null, "baseUrl": bad, "model": null}));
            assert_eq!(refused.code, "endpoint_refused", "{kind} {bad}");
        }
    }
    assert_eq!((stored("comfyui"), stored("ollama")), before, "endereço recusado não muda a configuração");
    assert_eq!(studio.err("configure_connector", json!({"kind": "shell", "selectionToken": null, "baseUrl": null, "model": null})).code, "invalid_input");

    // Entradas grandes demais, campos a mais e comandos desconhecidos.
    assert_eq!(studio.err("create_project", json!({"name": "x".repeat(81), "example": false})).code, "invalid_input");
    assert_eq!(studio.err("create_project", json!({"name": "nome\u{0}com nulo", "example": false})).code, "invalid_input");
    assert_eq!(studio.err("submit_message", json!({"projectId": project, "text": "x".repeat(4001), "attachmentIds": [], "assetId": null})).code, "invalid_input");
    assert_eq!(studio.err("save_draft", json!({"projectId": project, "text": "x".repeat(20_001)})).code, "invalid_input");
    assert_eq!(studio.err("create_project", json!({"name": "ok", "example": false, "extra": "y".repeat(47 * 1024 * 1024)})).code, "payload_too_large");
    assert_eq!(studio.err("create_project", json!({"name": "ok", "example": false, "naoExiste": 1})).code, "invalid_input");
    assert_eq!(studio.err("apagar_tudo", json!({})).code, "unknown_command");
    assert_eq!(studio.ok("list_projects", json!({})).as_array().unwrap().len(), 2, "nenhum projeto nasceu de pedido recusado");

    // Nome de arquivo vindo de fora só serve para exibir.
    let attached = studio.ok("attach_bytes", json!({"projectId": project, "name": r"..\..\..\Windows\System32\evil.png", "mime": "image/png", "dataBase64": base64::engine::general_purpose::STANDARD.encode(test_png(8, 8, 9))}));
    assert_eq!(attached["name"], "evil.png");
    assert!(studio.blob_path(&project, attached["digest"].as_str().unwrap()).starts_with(&studio.root));
}

#[test]
fn s01_shell_text_in_object_name_is_only_data() {
    // Se algum passo entregasse este nome a um shell, o arquivo-canário nasceria na pasta temporária.
    const HOSTILE: &str = "VS\";&echo x>%TEMP%\\vs_s01.txt&$(echo y)'|";
    let canary = std::env::temp_dir().join("vs_s01.txt");
    let _ = std::fs::remove_file(&canary);

    let scenes = tempfile::tempdir().unwrap();
    let report = run_test_script("rename_object.py", "rename_object", json!({"scene": fixture("sling_calibration"), "object": "VS_Prop", "newName": HOSTILE, "fileName": "hostil.blend"}), scenes.path());
    assert_eq!(report["name"], HOSTILE, "o Blender guardou o nome como texto");

    let studio = Studio::new();
    let project = studio.project("Vesper");
    let asset = studio.import(&project, &scenes.path().join("hostil.blend"), "Prop com nome hostil");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &asset)["inspectionState"], "ready", "jobs: {}", snap["jobs"]);
    let objects = list(&Studio::asset(&snap, &asset)["inspection"]["objects"]).clone();
    assert!(objects.iter().any(|o| o["name"] == HOSTILE && o["editable"] == true), "o objeto aparece com o nome exato");

    plan_for(&studio, &project, &asset, "reduza em 10% mantendo o apoio no lugar", HOSTILE, "VS_Grip");
    studio.run();
    let snap = studio.snap(&project);
    let revision = Studio::latest_revision(&snap, &asset);
    assert_eq!(revision["state"], "in_review", "jobs: {}", snap["jobs"]);
    assert!((0.89..=0.91).contains(&f(&revision["measurements"]["ratio"])));
    assert!(!canary.exists(), "nenhum shell interpretou o nome do objeto");
    Studio::evidence_json("s01", "nome-hostil.json", &json!({"objeto": HOSTILE, "estado": revision["state"], "medidas": revision["measurements"]}));
}

#[test]
fn s01_apostrophe_and_unicode_paths_work_end_to_end() {
    let studio = Studio::new();
    let project = studio.project("Peça d'água — 東京 ✓");
    let outside = tempfile::Builder::new().prefix("vs s01 d'água 東京 ").tempdir().unwrap();
    let scenes = outside.path().join("Cenas d'Ávila — 東京");
    std::fs::create_dir_all(&scenes).unwrap();
    let source = scenes.join("prop d'água ✓.blend");
    std::fs::copy(fixture("sling_calibration"), &source).unwrap();
    let (source_hash, _) = util::sha256_file(&source).unwrap();

    // O nome da peça tenta sair da pasta: ele só vira rótulo e um nome de pasta saneado.
    let asset = studio.import(&project, &source, r"..\..\Peça d'água 東京");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &asset)["inspectionState"], "ready", "jobs: {}", snap["jobs"]);
    assert_eq!(Studio::asset(&snap, &asset)["sourceName"], "prop d'água ✓.blend");

    plan_for(&studio, &project, &asset, "reduza em 10% mantendo o apoio no lugar", "VS_Prop", "VS_Grip");
    studio.run();
    let snap = studio.snap(&project);
    let revision = Studio::latest_revision(&snap, &asset);
    let revision_id = revision["id"].as_str().unwrap();
    assert_eq!(revision["state"], "in_review", "jobs: {}", snap["jobs"]);
    for warning in list(&revision["warnings"]) {
        studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": revision_id, "code": warning["code"]}));
    }
    let lock = Studio::asset(&studio.snap(&project), &asset)["head"]["lockVersion"].clone();
    studio.ok("approve_revision", json!({"projectId": project, "revisionId": revision_id, "expectedRevision": lock}));

    let dest = outside.path().join("Saída d'Ávila 東京");
    std::fs::create_dir_all(&dest).unwrap();
    let token = studio.core.register_selection("export_dir", &dest).unwrap().token;
    let export = studio.ok("export_release", json!({"projectId": project, "revisionId": revision_id, "selectionToken": token}));
    assert_eq!(export["state"], "done", "{export}");

    // Uma pasta nova, dentro do destino escolhido, com todos os hashes conferindo.
    let folders: Vec<PathBuf> = std::fs::read_dir(&dest).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(folders.len(), 1, "{folders:?}");
    let folder = &folders[0];
    assert!(folder.is_dir() && folder.parent() == Some(dest.as_path()));
    assert!(!folder.file_name().unwrap().to_string_lossy().contains(".."));
    let manifest: Value = serde_json::from_slice(&std::fs::read(folder.join("manifesto.json")).unwrap()).unwrap();
    let files = list(&manifest["files"]);
    assert!(files.len() >= 4, "{manifest}");
    for file in files {
        let path = folder.join(file["name"].as_str().unwrap());
        let (hash, bytes) = util::sha256_file(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        assert_eq!(hash, file["sha256"].as_str().unwrap(), "{}", path.display());
        assert_eq!(bytes, file["bytes"].as_u64().unwrap());
    }
    // Nada nasceu fora do destino, e a cena de origem continua igual.
    let mut around: Vec<String> = std::fs::read_dir(outside.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    around.sort();
    assert_eq!(around, ["Cenas d'Ávila — 東京", "Saída d'Ávila 東京"]);
    assert_eq!(std::fs::read_dir(&scenes).unwrap().count(), 1);
    assert_eq!(util::sha256_file(&source).unwrap().0, source_hash);
    Studio::evidence_json("s01", "exportacao-unicode-manifesto.json", &manifest);
}

#[test]
fn s01_a_panic_inside_a_command_does_not_lock_the_request_or_the_database() {
    // Regressão: um pânico dentro da transação envenenava o único lock do banco e deixava o
    // identificador do pedido preso; todo comando seguinte falhava até reiniciar o aplicativo.
    let studio = Studio::new();
    let project = studio.project("Pânico contido");
    let id = util::new_id();
    let hit = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        studio.core.once(&id, Some(&project), "teste", "h", || {
            studio.core.db.tx(|tx| -> vultorstudio_lib::error::AppResult<Value> {
                tx.execute("UPDATE projects SET name = 'meio do caminho' WHERE id = ?1", [&project])?;
                panic!("falha dentro da transação")
            })
        })
    }));
    assert!(hit.is_err());
    // O mesmo identificador responde, em vez de esperar para sempre.
    let (sender, receiver) = std::sync::mpsc::channel();
    let (core, again) = (studio.core.clone(), id.clone());
    std::thread::spawn(move || {
        let _ = sender.send(core.once(&again, None, "teste", "h", || Ok(json!({"ok": true}))));
    });
    let answer = receiver.recv_timeout(std::time::Duration::from_secs(10)).expect("o pedido repetido ficou preso").expect("pedido repetido");
    assert_eq!(answer, json!({"ok": true}));
    // A transação interrompida foi desfeita e o banco continua atendendo leitura e escrita.
    let opened = studio.ok("open_project", json!({"projectId": project}));
    assert_eq!(opened["project"]["name"], "Pânico contido");
    let other = studio.project("Depois do pânico");
    assert_ne!(other, project);
}
