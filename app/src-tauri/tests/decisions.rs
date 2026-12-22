//! Critérios D01–D03: decisões do diretor, concorrência, restauração e exportação.
//! Tudo passa pela camada de comandos, com SQLite e Blender reais, em projetos descartáveis.

mod common;

use common::Studio;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};
use vultorstudio_lib::core::Core;
use vultorstudio_lib::error::AppResult;

const REQUEST: &str = "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem";

fn f(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn sha(path: &Path) -> String {
    vultorstudio_lib::util::sha256_file(path).unwrap_or_else(|e| panic!("hash de {}: {e}", path.display())).0
}

fn head_revision(snap: &Value, asset: &str) -> String {
    Studio::asset(snap, asset)["head"]["approvedRevisionId"].as_str().expect("versão atual").to_string()
}

fn head_lock(snap: &Value, asset: &str) -> i64 {
    Studio::asset(snap, asset)["head"]["lockVersion"].as_i64().expect("lockVersion")
}

fn state(studio: &Studio, project: &str, revision: &str) -> String {
    Studio::revision(&studio.snap(project), revision)["state"].as_str().unwrap().to_string()
}

fn count(studio: &Studio, sql: &str, project: &str) -> i64 {
    studio.query(sql, &[&project])
}

fn decisions_of(studio: &Studio, project: &str, revision: &str, kind: &str) -> i64 {
    studio.query("SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND revision_id = ?2 AND kind = ?3", &[&project, &revision, &kind])
}

/// Pede o ajuste de escala e devolve o trabalho criado.
fn request_scale(studio: &Studio, project: &str, text: &str) -> String {
    let sent = studio.say(project, text, None);
    let works = sent["workIds"].as_array().unwrap();
    assert_eq!(works.len(), 1, "um trabalho: {sent} · {}", Studio::last_message(&studio.snap(project)));
    works[0].as_str().unwrap().to_string()
}

/// Versão em revisão do trabalho, depois de rodar a fila.
fn reviewed(studio: &Studio, project: &str, work: &str) -> String {
    let snap = studio.snap(project);
    let id = Studio::work(&snap, work)["currentRevisionId"].as_str().expect("versão do trabalho").to_string();
    assert_eq!(Studio::revision(&snap, &id)["state"], "in_review", "jobs: {}", snap["jobs"]);
    id
}

fn retry(studio: &Studio, project: &str, work: &str, reason: &str) -> String {
    let id = studio.ok("retry_work", json!({"projectId": project, "workId": work, "reason": reason}))["revisionId"].as_str().expect("nova versão").to_string();
    studio.run();
    assert_eq!(state(studio, project, &id), "in_review");
    id
}

fn acknowledge(studio: &Studio, project: &str, revision: &str) {
    studio.ok("acknowledge_warning", json!({"projectId": project, "revisionId": revision, "code": "anchor_reference_only"}));
}

fn approve(studio: &Studio, project: &str, asset: &str, revision: &str) -> Value {
    let lock = head_lock(&studio.snap(project), asset);
    let out = studio.ok("approve_revision", json!({"projectId": project, "revisionId": revision, "expectedRevision": lock}));
    studio.run();
    out
}

// ───────────────────────── D01 ─────────────────────────

fn pixels(studio: &Studio, project: &str, digest: &Value) -> image::RgbaImage {
    let bytes = std::fs::read(studio.blob_path(project, digest.as_str().expect("vista"))).expect("vista no disco");
    image::load_from_memory(&bytes).expect("PNG da vista").to_rgba8()
}

fn channel_gap(a: &image::Rgba<u8>, b: &image::Rgba<u8>) -> u8 {
    (0..4).map(|i| a.0[i].abs_diff(b.0[i])).max().unwrap_or(0)
}

/// Antes e depois saem do mesmo render: mesmas vistas, mesmo tamanho, mesmo fundo e mesma exposição.
/// Só a região da peça muda. Devolve o que foi medido, para a evidência.
fn compare_before_after(studio: &Studio, project: &str, revision: &Value) -> Value {
    let (after, before) = (revision["views"].as_object().expect("vistas"), revision["baseViews"].as_object().expect("vistas da base"));
    assert_eq!(after.keys().collect::<Vec<_>>(), before.keys().collect::<Vec<_>>(), "as mesmas vistas dos dois lados");
    assert!(["camera", "front", "side", "three_quarter"].iter().all(|v| after.contains_key(*v)), "vistas: {:?}", after.keys());
    assert!(revision["cameraLabel"].as_str().is_some_and(|l| !l.is_empty()), "rótulo da câmera: {}", revision["cameraLabel"]);
    let mut measured = serde_json::Map::new();
    for (view, digest) in after {
        let (new, old) = (pixels(studio, project, digest), pixels(studio, project, &before[view]));
        assert_eq!(new.dimensions(), old.dimensions(), "{view}: mesmo tamanho de imagem");
        let (w, h) = new.dimensions();
        let corners = [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)];
        let corner_gap = corners.iter().map(|(x, y)| channel_gap(new.get_pixel(*x, *y), old.get_pixel(*x, *y))).max().unwrap();
        assert!(corner_gap <= 2, "{view}: o fundo mudou entre antes e depois (diferença {corner_gap}/255): exposição ou enquadramento diferentes");
        let changed = new.pixels().zip(old.pixels()).filter(|(a, b)| channel_gap(a, b) > 12).count() as f64 / (w as f64 * h as f64);
        assert!(changed > 0.0005, "{view}: antes e depois são a mesma imagem ({changed})");
        assert!(changed < 0.5, "{view}: mais da metade da imagem mudou ({changed}): o enquadramento não é o mesmo");
        measured.insert(view.clone(), json!({"largura": w, "altura": h, "diferencaMaximaNosCantos": corner_gap, "fracaoDePixelsAlterados": changed}));
    }
    Value::Object(measured)
}

fn node<'a>(snap: &'a Value, id: &str) -> &'a Value {
    snap["nodes"].as_array().unwrap().iter().find(|n| n["id"] == id).expect("agente no mapa")
}

#[test]
fn d01_region_note_reject_and_approved_retry_never_duplicate_a_decision() {
    let studio = Studio::new();
    let (project, asset) = studio.example("D01 decisões");
    let base_id = head_revision(&studio.snap(&project), &asset);
    let work = request_scale(&studio, &project, REQUEST);
    studio.run();
    let first = reviewed(&studio, &project, &work);
    let snap = studio.snap(&project);
    let first_view = Studio::revision(&snap, &first).clone();

    // Antes e depois: o comparador recebe pares renderizados com o mesmo enquadramento e a mesma exposição.
    let pair = compare_before_after(&studio, &project, &first_view);
    Studio::evidence_json("d01", "antes-depois.json", &pair);
    for view in ["camera", "front"] {
        studio.evidence(&project, "d01", &format!("antes-{view}.png"), first_view["baseViews"][view].as_str().unwrap());
        studio.evidence(&project, "d01", &format!("depois-{view}.png"), first_view["views"][view].as_str().unwrap());
    }
    assert_eq!(node(&snap, "qa")["state"], "waiting", "mapa: Vega espera a decisão");
    assert!(snap["decisions"].as_array().unwrap().iter().any(|d| d["kind"] == "review_revision" && d["workId"] == work.as_str()));

    // Ajuste sem texto ou com região que não cabe na vista é recusado e não deixa rastro.
    let region = |view: &str, x: f64, y: f64, w: f64, h: f64| json!({"view": view, "x": x, "y": y, "w": w, "h": h});
    let invalid = [
        ("sem comentário", "   ", region("front", 0.3, 0.1, 0.4, 0.35)),
        ("região que passa da borda", "Diminuir a forquilha", region("front", 0.8, 0.1, 0.4, 0.35)),
        ("região sem área", "Diminuir a forquilha", region("front", 0.3, 0.1, 0.0, 0.35)),
        ("coordenada negativa", "Diminuir a forquilha", region("front", -0.1, 0.1, 0.4, 0.35)),
        ("vista que não existe", "Diminuir a forquilha", region("top", 0.3, 0.1, 0.4, 0.35)),
    ];
    for (what, comment, region) in invalid {
        let refused = studio.err("request_changes", json!({"projectId": project, "revisionId": first, "comment": comment, "region": region}));
        assert_eq!(refused.code, "invalid_input", "{what}");
    }
    assert_eq!(count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project), 0, "recusas não gravam decisão");
    assert_eq!(state(&studio, &project, &first), "in_review");

    // Ajuste por região. O duplo clique repete o mesmo pedido e recebe a mesma decisão.
    let marked = region("front", 0.30, 0.10, 0.40, 0.35);
    let note = json!({"requestId": "d01-ajuste-por-regiao-01", "projectId": project, "revisionId": first, "comment": "  A forquilha ainda parece grande perto da mão.  ", "region": marked});
    let asked = studio.ok("request_changes", note.clone());
    assert_eq!(studio.ok("request_changes", note.clone()), asked, "duplo clique devolve a mesma decisão");
    assert_eq!(asked["kind"], "request_changes");
    assert_eq!(asked["kindLabel"], "Ajuste pedido");
    assert_eq!(asked["comment"], "A forquilha ainda parece grande perto da mão.");
    assert_eq!(asked["region"], marked);
    assert_eq!((asked["revisionId"].as_str(), asked["assetId"].as_str(), asked["actor"].as_str()), (Some(first.as_str()), Some(asset.as_str()), Some("diretor")));
    // O mesmo identificador com outro conteúdo é conflito; um clique novo na versão já decidida é recusado.
    let mut other = note.clone();
    other["comment"] = json!("Outro pedido com o mesmo identificador");
    assert_eq!(studio.err("request_changes", other).code, "request_conflict");
    assert_eq!(studio.err("request_changes", json!({"projectId": project, "revisionId": first, "comment": "A forquilha ainda parece grande perto da mão.", "region": marked})).code, "not_reviewable");
    assert_eq!(studio.err("reject_revision", json!({"projectId": project, "revisionId": first, "comment": "Clique atrasado"})).code, "not_reviewable");
    assert_eq!(decisions_of(&studio, &project, &first, "request_changes"), 1);
    assert_eq!(count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project), 1);
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &first)["state"], "changes_requested");
    assert_eq!(Studio::revision(&snap, &first)["stateLabel"], "Ajuste pedido");
    assert_eq!(Studio::work(&snap, &work)["state"], "rejected");
    assert_eq!(head_revision(&snap, &asset), base_id, "pedir ajuste não promove nada");
    assert_eq!(snap["history"][0], asked, "o ajuste aparece no histórico com a região");
    let said = Studio::last_message(&snap);
    assert!(said["text"].as_str().unwrap().contains("com a região marcada") && said["text"].as_str().unwrap().contains("A forquilha ainda parece grande"), "mensagem: {said}");

    // Segunda tentativa, rejeitada. De novo com duplo clique.
    let second = retry(&studio, &project, &work, "A forquilha ainda parece grande perto da mão");
    let refusal = json!({"requestId": "d01-rejeitar-02", "projectId": project, "revisionId": second, "comment": "Ainda não é isso."});
    let rejected = studio.ok("reject_revision", refusal.clone());
    assert_eq!(studio.ok("reject_revision", refusal.clone()), rejected);
    assert_eq!((rejected["kind"].as_str(), rejected["comment"].as_str(), rejected["region"].is_null()), (Some("reject"), Some("Ainda não é isso."), true));
    assert_eq!(studio.err("reject_revision", json!({"projectId": project, "revisionId": second, "comment": "Ainda não é isso."})).code, "not_reviewable");
    assert_eq!(decisions_of(&studio, &project, &second, "reject"), 1);
    let snap = studio.snap(&project);
    assert_eq!(Studio::revision(&snap, &second)["state"], "rejected");
    assert_eq!(head_revision(&snap, &asset), base_id);
    // Uma versão rejeitada não volta por aprovação direta.
    assert_eq!(studio.err("approve_revision", json!({"projectId": project, "revisionId": second, "expectedRevision": head_lock(&snap, &asset)})).code, "approval_blocked");

    // Terceira tentativa, aprovada. Reconhecer o aviso e aprovar também não duplicam.
    let third = retry(&studio, &project, &work, "Nova execução depois da rejeição");
    let ack = json!({"requestId": "d01-reconhecer-03", "projectId": project, "revisionId": third, "code": "anchor_reference_only"});
    let acked = studio.ok("acknowledge_warning", ack.clone());
    assert_eq!(studio.ok("acknowledge_warning", ack), acked);
    acknowledge(&studio, &project, &third);
    assert_eq!(decisions_of(&studio, &project, &third, "acknowledge"), 1);
    assert_eq!(acked["canApprove"], true, "pendências: {}", acked["blockers"]);
    let lock = head_lock(&studio.snap(&project), &asset);
    let click = json!({"requestId": "d01-aprovar-03", "projectId": project, "revisionId": third, "expectedRevision": lock});
    let approved = studio.ok("approve_revision", click.clone());
    assert_eq!(studio.ok("approve_revision", click.clone()), approved, "duplo clique devolve a mesma decisão");
    // Segundo clique que chega como pedido novo, com a tela ainda no estado antigo.
    let late = studio.ok("approve_revision", json!({"projectId": project, "revisionId": third, "expectedRevision": lock}));
    assert_eq!(late["decision"], approved["decision"]);
    assert_eq!(late["head"], approved["head"]);
    assert_eq!(decisions_of(&studio, &project, &third, "approve"), 1);
    assert_eq!(approved["head"]["approvedRevisionId"], third.as_str());
    assert_eq!(approved["head"]["lockVersion"], lock + 1, "uma única promoção");
    let kinds: Vec<String> = studio.snap(&project)["history"].as_array().unwrap().iter().map(|d| d["kind"].as_str().unwrap().to_string()).collect();
    assert_eq!(kinds, vec!["approve", "acknowledge", "reject", "request_changes"], "uma decisão por gesto, da mais nova para a mais antiga");
    studio.run();

    // Reabrir: conversa, mapa, trabalhos, histórico e biblioteca contam a mesma história.
    let before = studio.snap(&project);
    let studio = studio.restart();
    let after = studio.snap(&project);
    for part in ["assets", "works", "jobs", "nodes", "edges", "decisions", "thread", "concepts", "sheets", "revisions", "qaRuns", "history", "exports"] {
        assert_eq!(after[part], before[part], "{part} mudou ao reabrir");
    }
    // Mapa: a peça aprovada está com o Gestor, concluída, e ninguém espera decisão.
    let manager = node(&after, "gestor");
    let item = manager["items"].as_array().unwrap().iter().find(|i| i["workId"] == work.as_str()).expect("trabalho no mapa").clone();
    assert_eq!(item["state"], "done");
    assert!(item["label"].as_str().unwrap().contains("aprovada, na biblioteca"), "rótulo: {item}");
    assert_eq!(item["route"]["area"], "biblioteca");
    for agent in ["modelagem", "qa"] {
        assert_eq!(node(&after, agent)["state"], "idle", "{agent}: {}", node(&after, agent));
    }
    assert!(after["decisions"].as_array().unwrap().is_empty(), "nenhuma decisão pendente: {}", after["decisions"]);
    assert_eq!(Studio::work(&after, &work)["state"], "approved");
    assert_eq!(Studio::work(&after, &work)["attempts"], 3);
    // Biblioteca: a terceira é a atual; as outras continuam lá, cada uma com o seu desfecho.
    let head = &Studio::asset(&after, &asset)["head"];
    assert_eq!((head["approvedRevisionId"].as_str(), head["lockVersion"].as_i64()), (Some(third.as_str()), Some(lock + 1)));
    let outcome: Vec<(String, bool)> = [&base_id, &first, &second, &third].iter().map(|id| (Studio::revision(&after, id)["state"].as_str().unwrap().to_string(), Studio::revision(&after, id)["isCurrent"].as_bool().unwrap())).collect();
    assert_eq!(outcome, vec![("approved".into(), false), ("changes_requested".into(), false), ("rejected".into(), false), ("approved".into(), true)]);
    let current = Studio::revision(&after, &third);
    assert!(current["manifestHash"].is_string() && current["approvedAt"].is_string());
    assert!((f(&current["measurements"]["candidateHeightMm"]) - 144.0).abs() < 0.5);
    // O clique antigo, repetido depois de reabrir, ainda devolve a mesma decisão e não cria outra.
    assert_eq!(studio.ok("approve_revision", click), approved);
    assert_eq!(studio.ok("request_changes", note), asked);
    assert_eq!(count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project), 4);
    Studio::evidence_json("d01", "historico-e-mapa-depois-de-reabrir.json", &json!({"historico": after["history"], "mapa": after["nodes"], "biblioteca": Studio::asset(&after, &asset)["head"], "versoes": outcome}));
}

// ───────────────────────── D02 ─────────────────────────

/// Dispara os comandos ao mesmo tempo, cada um na sua thread, direto na camada de comandos.
fn race(core: &Arc<Core>, calls: Vec<(&'static str, Value)>) -> Vec<AppResult<Value>> {
    let barrier = Arc::new(Barrier::new(calls.len()));
    let threads: Vec<_> = calls
        .into_iter()
        .map(|(command, mut payload)| {
            let (core, barrier) = (core.clone(), barrier.clone());
            payload["requestId"] = json!(vultorstudio_lib::util::new_id());
            std::thread::spawn(move || {
                barrier.wait();
                vultorstudio_lib::commands::dispatch(&core, command, payload)
            })
        })
        .collect();
    threads.into_iter().map(|t| t.join().expect("thread da decisão")).collect()
}

/// Exatamente uma das decisões vale. Devolve o índice da vencedora e o código de erro da outra.
fn single_winner(results: &[AppResult<Value>]) -> (usize, String) {
    let winners: Vec<usize> = results.iter().enumerate().filter(|(_, r)| r.is_ok()).map(|(i, _)| i).collect();
    assert_eq!(winners.len(), 1, "exatamente uma decisão válida: {results:?}");
    let loser = results.iter().find_map(|r| r.as_ref().err()).expect("a outra decisão falha");
    (winners[0], loser.code.clone())
}

fn promotions(studio: &Studio, project: &str) -> i64 {
    count(studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1 AND kind IN ('approve', 'restore')", project)
}

/// Estado das versões e das peças de um projeto, para provar que nada mudou.
fn fingerprint(studio: &Studio, project: &str) -> Value {
    let snap = studio.snap(project);
    json!({"assets": snap["assets"], "revisions": snap["revisions"], "works": snap["works"], "history": snap["history"], "exports": snap["exports"], "jobs": snap["jobs"].as_array().unwrap().len(), "qaRuns": snap["qaRuns"].as_array().unwrap().len()})
}

#[test]
fn d02_concurrent_decisions_promote_once_restore_keeps_history_and_other_project_is_isolated() {
    let studio = Studio::new();
    let (project, asset) = studio.example("D02 concorrência");
    let base_id = head_revision(&studio.snap(&project), &asset);

    // Duas candidatas da mesma base, as duas aprovadas pelo QA e prontas para a decisão.
    let work_a = request_scale(&studio, &project, REQUEST);
    let work_b = request_scale(&studio, &project, "@Modelagem reduza o estilingue em 12%");
    studio.run();
    let (rev_a, rev_b) = (reviewed(&studio, &project, &work_a), reviewed(&studio, &project, &work_b));
    for id in [&rev_a, &rev_b] {
        acknowledge(&studio, &project, id);
        let view = Studio::revision(&studio.snap(&project), id).clone();
        assert_eq!(view["canApprove"], true, "pendências: {}", view["blockers"]);
        assert_eq!(view["parentRevisionId"], base_id.as_str());
    }

    // Tentativa a partir de outro projeto: nenhuma decisão vale e nada muda em nenhum dos dois.
    let (other, other_asset) = studio.example("D02 outro projeto");
    let other_base = head_revision(&studio.snap(&other), &other_asset);
    let (mine, theirs) = (fingerprint(&studio, &project), fingerprint(&studio, &other));
    let lock = head_lock(&studio.snap(&project), &asset);
    let other_lock = head_lock(&studio.snap(&other), &other_asset);
    let foreign: Vec<(&str, Value)> = vec![
        ("approve_revision", json!({"projectId": other, "revisionId": rev_a, "expectedRevision": other_lock})),
        ("approve_revision", json!({"projectId": other, "revisionId": rev_a, "expectedRevision": lock})),
        ("reject_revision", json!({"projectId": other, "revisionId": rev_a, "comment": "de outro projeto"})),
        ("request_changes", json!({"projectId": other, "revisionId": rev_a, "comment": "de outro projeto", "region": null})),
        ("acknowledge_warning", json!({"projectId": other, "revisionId": rev_b, "code": "anchor_reference_only"})),
        ("run_qa", json!({"projectId": other, "revisionId": rev_a})),
        ("export_release", json!({"projectId": other, "revisionId": base_id, "selectionToken": null})),
        ("restore_revision", json!({"projectId": other, "assetId": other_asset, "revisionId": base_id, "expectedRevision": other_lock})),
        ("restore_revision", json!({"projectId": other, "assetId": asset, "revisionId": base_id, "expectedRevision": lock})),
        ("retry_work", json!({"projectId": other, "workId": work_a, "reason": "de outro projeto"})),
        ("cancel_work", json!({"projectId": other, "workId": work_a})),
        // E no sentido contrário: uma versão do outro projeto não entra nesta peça.
        ("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": other_base, "expectedRevision": lock})),
        ("approve_revision", json!({"projectId": project, "revisionId": other_base, "expectedRevision": lock})),
    ];
    for (command, payload) in foreign {
        let refused = studio.err(command, payload.clone());
        assert_eq!(refused.code, "not_found", "{command} {payload}: {}", refused.message);
    }
    assert_eq!(studio.run(), 0, "nenhum job nasceu das tentativas");
    assert_eq!(fingerprint(&studio, &project), mine, "o projeto dono das versões não mudou");
    assert_eq!(fingerprint(&studio, &other), theirs, "o outro projeto não mudou");
    assert_eq!(count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &other), 0);

    // Corrida 1: duas aprovações com a mesma revisão esperada. Só uma promove.
    let results =
        race(&studio.core, vec![("approve_revision", json!({"projectId": project, "revisionId": rev_a, "expectedRevision": lock})), ("approve_revision", json!({"projectId": project, "revisionId": rev_b, "expectedRevision": lock}))]);
    let (index, lost_with) = single_winner(&results);
    assert!(matches!(lost_with.as_str(), "conflict" | "stale"), "a aprovação que perdeu: {lost_with}");
    let (winner, loser, loser_work) = if index == 0 { (rev_a.clone(), rev_b.clone(), work_b.clone()) } else { (rev_b.clone(), rev_a.clone(), work_a.clone()) };
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(head_revision(&snap, &asset), winner);
    assert_eq!(head_lock(&snap, &asset), lock + 1, "uma única promoção");
    assert_eq!(promotions(&studio, &project), 1);
    assert_eq!(results[index].as_ref().unwrap()["head"]["approvedRevisionId"], winner.as_str());
    let lost = Studio::revision(&snap, &loser).clone();
    assert_eq!(lost["state"], "stale", "a candidata que perdeu fica desatualizada");
    assert!(lost["staleReason"].as_str().is_some_and(|r| r.contains("Outra versão desta peça foi aprovada")), "motivo: {}", lost["staleReason"]);
    assert_eq!(lost["canApprove"], false);
    assert_eq!(Studio::work(&snap, &loser_work)["state"], "stale");
    assert_eq!(decisions_of(&studio, &project, &loser, "approve"), 0);

    // A que perdeu não volta por nenhum caminho.
    let lock = head_lock(&snap, &asset);
    let again = studio.err("approve_revision", json!({"projectId": project, "revisionId": loser, "expectedRevision": lock}));
    assert!(matches!(again.code.as_str(), "stale" | "approval_blocked"), "aprovar a desatualizada: {}", again.code);
    assert_eq!(studio.err("acknowledge_warning", json!({"projectId": project, "revisionId": loser, "code": "anchor_reference_only"})).code, "not_reviewable");
    assert_eq!(studio.err("reject_revision", json!({"projectId": project, "revisionId": loser, "comment": "tarde demais"})).code, "not_reviewable");
    assert_eq!(studio.err("run_qa", json!({"projectId": project, "revisionId": loser})).code, "qa_unavailable");
    assert_eq!(studio.err("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": loser, "expectedRevision": lock})).code, "restore_unavailable");
    assert_eq!(studio.err("retry_work", json!({"projectId": project, "workId": loser_work, "reason": "insistir"})).code, "work_not_retryable");
    assert_eq!(studio.err("export_release", json!({"projectId": project, "revisionId": loser, "selectionToken": null})).code, "export_unavailable");
    assert_eq!(studio.run(), 0);
    let snap = studio.snap(&project);
    assert_eq!((state(&studio, &project, &loser).as_str(), head_revision(&snap, &asset), head_lock(&snap, &asset)), ("stale", winner.clone(), lock));
    Studio::evidence_json("d02", "corrida-de-aprovacoes.json", &json!({"vencedora": winner, "perdedora": {"id": loser, "erro": lost_with, "estado": lost["state"], "motivo": lost["staleReason"]}, "lockAntes": lock - 1, "lockDepois": lock}));

    // Corrida 2: aprovar uma candidata nova contra restaurar a versão anterior, com a mesma revisão esperada.
    let work_c = request_scale(&studio, &project, "@Modelagem reduza o estilingue em 5%");
    studio.run();
    let rev_c = reviewed(&studio, &project, &work_c);
    acknowledge(&studio, &project, &rev_c);
    assert_eq!(Studio::revision(&studio.snap(&project), &rev_c)["parentRevisionId"], winner.as_str(), "a nova candidata parte da versão atual");
    let before = promotions(&studio, &project);
    let results = race(
        &studio.core,
        vec![("approve_revision", json!({"projectId": project, "revisionId": rev_c, "expectedRevision": lock})), ("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": base_id, "expectedRevision": lock}))],
    );
    let (index, lost_with) = single_winner(&results);
    assert!(matches!(lost_with.as_str(), "conflict" | "stale"), "a decisão que perdeu: {lost_with}");
    studio.run();
    let snap = studio.snap(&project);
    assert_eq!(head_lock(&snap, &asset), lock + 1, "uma única troca de versão atual");
    assert_eq!(promotions(&studio, &project), before + 1);
    let expected_head = if index == 0 { rev_c.clone() } else { base_id.clone() };
    assert_eq!(head_revision(&snap, &asset), expected_head);
    assert_eq!(Studio::revision(&snap, &rev_c)["state"], if index == 0 { "approved" } else { "stale" });
    Studio::evidence_json("d02", "corrida-aprovar-contra-restaurar.json", &json!({"venceu": if index == 0 { "aprovar" } else { "restaurar" }, "erroDaOutra": lost_with, "versaoAtual": expected_head}));

    // Corridas de restauração: a cada rodada, duas restaurações com a mesma revisão esperada. Sempre uma só vale.
    let mut rounds = Vec::new();
    for round in 0..6 {
        let snap = studio.snap(&project);
        let (lock, current) = (head_lock(&snap, &asset), head_revision(&snap, &asset));
        let others: Vec<String> = snap["revisions"].as_array().unwrap().iter().filter(|r| r["assetId"] == asset.as_str() && r["state"] == "approved" && r["id"] != current.as_str()).map(|r| r["id"].as_str().unwrap().to_string()).collect();
        assert!(!others.is_empty(), "há versão aprovada anterior para restaurar");
        let targets = [others[round % others.len()].clone(), others[(round + 1) % others.len()].clone()];
        let before = promotions(&studio, &project);
        let results = race(&studio.core, targets.iter().map(|id| ("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": id, "expectedRevision": lock}))).collect());
        let (index, lost_with) = single_winner(&results);
        assert!(matches!(lost_with.as_str(), "conflict" | "restore_unavailable"), "rodada {round}: {lost_with}");
        let snap = studio.snap(&project);
        assert_eq!((head_lock(&snap, &asset), head_revision(&snap, &asset)), (lock + 1, targets[index].clone()), "rodada {round}");
        assert_eq!(promotions(&studio, &project), before + 1, "rodada {round}");
        rounds.push(json!({"rodada": round, "alvos": targets, "venceu": index, "erroDaOutra": lost_with}));
    }
    studio.run();

    // Restaurar a versão aprovada anterior: nada é apagado, todas as versões e arquivos continuam.
    let snap = studio.snap(&project);
    let known: Vec<(String, String)> = snap["revisions"].as_array().unwrap().iter().map(|r| (r["id"].as_str().unwrap().to_string(), r["state"].as_str().unwrap().to_string())).collect();
    let target = if head_revision(&snap, &asset) == base_id { winner.clone() } else { base_id.clone() };
    let lock = head_lock(&snap, &asset);
    let rows = count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project);
    let restored = studio.ok("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": target, "expectedRevision": lock}));
    assert_eq!(restored["decision"]["kind"], "restore");
    assert_eq!(restored["head"], json!({"activeSheetId": null, "approvedRevisionId": target, "versionCounter": Studio::asset(&snap, &asset)["head"]["versionCounter"], "lockVersion": lock + 1}));
    studio.run();
    let snap = studio.snap(&project);
    let now: Vec<(String, String)> = snap["revisions"].as_array().unwrap().iter().map(|r| (r["id"].as_str().unwrap().to_string(), r["state"].as_str().unwrap().to_string())).collect();
    assert_eq!(now, known, "restaurar não apaga nem muda o estado de nenhuma versão");
    assert_eq!(count(&studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project), rows + 1, "o histórico só cresce");
    for revision in snap["revisions"].as_array().unwrap() {
        assert_eq!(revision["isCurrent"], revision["id"] == target.as_str());
        for key in ["blendDigest", "glbDigest"] {
            if let Some(digest) = revision[key].as_str() {
                assert_eq!(sha(&studio.blob_path(&project, digest)), digest, "arquivo {key} da versão {} intacto", revision["version"]);
            }
        }
    }
    assert_eq!(Studio::asset(&snap, &asset)["inspectionState"], "ready", "a cena restaurada foi inspecionada de novo");
    assert!(snap["thread"]["messages"].as_array().unwrap().iter().any(|m| m["author"] == "manager" && m["text"].as_str().unwrap().contains("Nenhuma versão foi apagada")));
    // Restaurar com a tela desatualizada é conflito e não muda nada.
    let stale_click = studio.err("restore_revision", json!({"projectId": project, "assetId": asset, "revisionId": if target == base_id { &winner } else { &base_id }, "expectedRevision": lock}));
    assert_eq!(stale_click.code, "conflict");
    assert_eq!(head_revision(&studio.snap(&project), &asset), target);
    assert_eq!(fingerprint(&studio, &other), theirs, "o outro projeto continua como estava");
    Studio::evidence_json("d02", "restauracoes.json", &json!({"rodadas": rounds, "restauradaNoFim": target, "versoes": now}));
}

// ───────────────────────── D03 ─────────────────────────

/// Arquivos de uma pasta, com caminho relativo e barra normal.
fn listing(root: &Path) -> BTreeSet<String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeSet<String>) {
        for entry in std::fs::read_dir(dir).expect("pasta exportada").flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                out.insert(path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(root, root, &mut out);
    out
}

/// Confere uma exportação concluída contra a versão aprovada: arquivos, hashes e manifesto.
fn check_export(revision: &Value, asset_name: &str, export: &Value) -> (PathBuf, Value) {
    assert_eq!(export["state"], "done", "exportação: {export}");
    assert!(export["error"].is_null() && export["finishedAt"].is_string());
    assert_eq!(export["revisionId"], revision["id"]);
    let dir = PathBuf::from(export["destLabel"].as_str().expect("pasta de destino"));
    assert!(dir.is_dir(), "pasta exportada: {}", dir.display());
    let stem = format!("{}-v{:02}", vultorstudio_lib::util::slug(asset_name), revision["version"].as_i64().unwrap());
    assert!(dir.file_name().unwrap().to_string_lossy().starts_with(&format!("{stem}-")), "nome da pasta: {}", dir.display());
    let mut partial = dir.clone().into_os_string();
    partial.push(".parcial");
    assert!(!Path::new(&partial).exists(), "não sobra pasta parcial");

    let manifest_path = dir.join("manifesto.json");
    assert_eq!(sha(&manifest_path), export["manifestHash"].as_str().unwrap(), "hash do manifesto registrado na biblioteca");
    let manifest: Value = serde_json::from_slice(&std::fs::read(&manifest_path).unwrap()).expect("manifesto em JSON");
    let files = manifest["files"].as_array().expect("arquivos no manifesto");
    let mut named: BTreeSet<String> = files.iter().map(|x| x["name"].as_str().unwrap().to_string()).collect();
    assert_eq!(named.len(), files.len(), "sem nome repetido no manifesto");
    for file in files {
        let path = dir.join(file["name"].as_str().unwrap());
        assert_eq!(sha(&path), file["sha256"].as_str().unwrap(), "hash de {}", path.display());
        assert_eq!(std::fs::metadata(&path).unwrap().len(), file["bytes"].as_u64().unwrap(), "tamanho de {}", path.display());
    }
    named.insert("manifesto.json".into());
    assert_eq!(listing(&dir), named, "a pasta tem exatamente o que o manifesto lista");

    // Cada arquivo é o mesmo que a biblioteca guarda para esta versão.
    let mut expected: BTreeSet<String> = ["manifesto.json".to_string(), "laudo-qa.json".to_string(), format!("{stem}.blend"), format!("{stem}.glb")].into();
    assert_eq!(sha(&dir.join(format!("{stem}.blend"))), revision["blendDigest"].as_str().unwrap());
    assert_eq!(sha(&dir.join(format!("{stem}.glb"))), revision["glbDigest"].as_str().unwrap());
    for (view, digest) in revision["views"].as_object().unwrap() {
        assert_eq!(sha(&dir.join("vistas").join(format!("{view}.png"))), digest.as_str().unwrap(), "vista {view}");
        expected.insert(format!("vistas/{view}.png"));
    }
    assert_eq!(named, expected);
    let report: Value = serde_json::from_slice(&std::fs::read(dir.join("laudo-qa.json")).unwrap()).expect("laudo em JSON");
    assert_eq!((report["op"].as_str(), report["verdict"].as_str(), report["checks"].as_array().map(Vec::len)), (Some("qa_scale"), Some("pass"), Some(12)));
    assert_eq!(manifest["schemaVersion"], 1);
    assert_eq!(manifest["asset"]["name"], asset_name);
    assert_eq!(manifest["version"]["number"], revision["version"]);
    assert_eq!(manifest["version"]["approvalManifestSha256"], revision["manifestHash"]);
    assert_eq!(manifest["version"]["approvedAt"], revision["approvedAt"]);
    assert_eq!(manifest["qa"]["verdict"], "pass");
    assert_eq!(manifest["qa"]["runId"], revision["latestQaRunId"]);
    assert_eq!(manifest["measurements"], revision["measurements"]);
    assert!(manifest["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "anchor_reference_only"), "o aviso do apoio acompanha a exportação");
    (dir, manifest)
}

#[test]
fn d03_export_writes_verified_new_folder_reopens_outside_and_retries_only_the_copy() {
    let studio = Studio::new();
    let (project, asset) = studio.example("D03 exportação");
    let work = request_scale(&studio, &project, REQUEST);
    studio.run();
    let revision = reviewed(&studio, &project, &work);
    // Só versão aprovada sai do estúdio.
    assert_eq!(studio.err("export_release", json!({"projectId": project, "revisionId": revision, "selectionToken": null})).code, "export_unavailable");
    acknowledge(&studio, &project, &revision);
    approve(&studio, &project, &asset, &revision);
    let snap = studio.snap(&project);
    let view = Studio::revision(&snap, &revision).clone();
    let asset_name = Studio::asset(&snap, &asset)["name"].as_str().unwrap().to_string();
    let head = Studio::asset(&snap, &asset)["head"].clone();
    let quiet = |studio: &Studio| -> (i64, i64, i64, i64) {
        (
            count(studio, "SELECT COUNT(*) FROM jobs WHERE project_id = ?1", &project),
            count(studio, "SELECT COUNT(*) FROM qa_runs WHERE project_id = ?1", &project),
            count(studio, "SELECT COUNT(*) FROM revisions WHERE project_id = ?1", &project),
            count(studio, "SELECT COUNT(*) FROM decisions WHERE project_id = ?1", &project),
        )
    };
    let produced = quiet(&studio);
    let export = |token: Option<String>| studio.ok("export_release", json!({"projectId": project, "revisionId": revision, "selectionToken": token}));
    let select = |dir: &Path| studio.core.register_selection("export_dir", dir).expect("seleção de pasta").token;

    // 1. Pasta nova escolhida pelo diretor, com espaços e acentos no caminho.
    let chosen = studio.root.join("entrega para o jogo");
    std::fs::create_dir_all(&chosen).unwrap();
    let token = select(&chosen);
    let first = export(Some(token.clone()));
    let (first_dir, manifest) = check_export(&view, &asset_name, &first);
    assert_eq!(first_dir.parent(), Some(chosen.as_path()));
    assert_eq!(std::fs::read_dir(&chosen).unwrap().count(), 1, "uma única pasta nova no destino");
    // A seleção vale uma vez só.
    assert_eq!(studio.err("export_release", json!({"projectId": project, "revisionId": revision, "selectionToken": token})).code, "selection_invalid");
    Studio::evidence_json("d03", "manifesto.json", &manifest);

    // 2. Fonte e GLB reabrem fora do aplicativo, com a peça em 144 mm.
    let stem = format!("{}-v{:02}", vultorstudio_lib::util::slug(&asset_name), view["version"].as_i64().unwrap());
    let tmp = tempfile::tempdir().unwrap();
    let outside = common::run_test_script("open_check.py", "open_check", json!({"blend": first_dir.join(format!("{stem}.blend")).to_string_lossy(), "glb": first_dir.join(format!("{stem}.glb")).to_string_lossy()}), tmp.path());
    let objects = outside["blend"]["objects"].as_array().expect("objetos da cena");
    let prop = objects.iter().find(|o| o["name"] == "VS_Prop").expect("prop na cena exportada");
    assert!((f(&prop["dimensionsMm"][2]) - 144.0).abs() < 0.5, "altura do prop na fonte exportada: {}", prop["dimensionsMm"]);
    for name in ["VS_Camera", "VS_Bram_Standin", "VS_Hand_Template", "VS_Grip", "VS_Key"] {
        assert!(objects.iter().any(|o| o["name"] == name), "{name} continua na cena exportada");
    }
    assert_eq!(outside["blend"]["camera"], "VS_Camera");
    let glb = &outside["glb"];
    assert_eq!(glb["meshes"], 1, "o GLB leva só a peça: {}", glb["objects"]);
    assert!((f(&glb["dimensionsMm"][2]) - 144.0).abs() < 0.5, "altura no GLB reaberto: {}", glb["dimensionsMm"]);
    assert!((f(&glb["dimensionsMm"][2]) - f(&prop["dimensionsMm"][2])).abs() <= 0.1, "fonte e GLB com a mesma altura");
    assert_eq!(glb["triangles"], prop["triangles"], "mesma malha na fonte e no GLB");
    assert_eq!(glb["materials"].as_array().map(Vec::len), prop["materials"].as_array().map(Vec::len), "materiais: {} × {}", glb["materials"], prop["materials"]);
    Studio::evidence_json("d03", "reabertura-fora-do-app.json", &outside);

    // 3. Sem pasta escolhida, a exportação vai para a raiz padrão do estúdio.
    let second = export(None);
    let (second_dir, _) = check_export(&view, &asset_name, &second);
    assert_eq!(second_dir.parent(), Some(studio.root.join("exportações").as_path()));

    // 4. Nunca sobrescreve: exportar de novo para a mesma pasta cria outra subpasta.
    let first_manifest = std::fs::read(first_dir.join("manifesto.json")).unwrap();
    let third = export(Some(select(&chosen)));
    let (third_dir, _) = check_export(&view, &asset_name, &third);
    assert_eq!(third_dir.parent(), Some(chosen.as_path()));
    assert_ne!(third_dir, first_dir);
    assert_ne!(third["id"], first["id"]);
    assert_eq!(std::fs::read(first_dir.join("manifesto.json")).unwrap(), first_manifest, "a primeira exportação não foi tocada");
    check_export(&view, &asset_name, &first);
    assert_eq!(std::fs::read_dir(&chosen).unwrap().count(), 2);

    // 5. Disco indisponível: a pasta do projeto some antes da cópia.
    let drive = studio.root.join("disco externo");
    std::fs::create_dir_all(&drive).unwrap();
    let detail = studio.ok("set_export_dir", json!({"projectId": project, "selectionToken": select(&drive)}));
    assert_eq!(detail["exportDirLabel"], drive.to_string_lossy().as_ref());
    std::fs::remove_dir_all(&drive).unwrap();
    let failed = export(None);
    assert_eq!(failed["state"], "failed", "a cópia falha, o comando não: {failed}");
    assert_eq!(failed["stateLabel"].as_str().map(str::is_empty), Some(false));
    assert_eq!((failed["error"]["code"].as_str(), failed["error"]["retryable"].as_bool()), (Some("export_unavailable"), Some(true)));
    assert!(failed["manifestHash"].is_null());
    assert!(!drive.exists(), "o estúdio não recria a pasta escolhida pelo diretor");
    let snap = studio.snap(&project);
    assert_eq!(Studio::asset(&snap, &asset)["head"], head, "a biblioteca mantém a versão atual");
    assert_eq!((Studio::revision(&snap, &revision)["state"].as_str(), Studio::revision(&snap, &revision)["isCurrent"].as_bool()), (Some("approved"), Some(true)));
    let pending: Vec<&Value> = snap["decisions"].as_array().unwrap().iter().filter(|d| d["kind"] == "export_pending").collect();
    assert_eq!(pending.len(), 1, "decisões pendentes: {}", snap["decisions"]);
    assert_eq!(pending[0]["id"], format!("e:{}", failed["id"].as_str().unwrap()));
    assert!(pending[0]["detail"].as_str().unwrap().contains("repita só a cópia"));
    assert_eq!(snap["exports"].as_array().unwrap().iter().filter(|e| e["state"] == "failed").count(), 1);
    // Repetir sem a pasta continua pendente, na mesma exportação.
    let still = studio.ok("retry_export", json!({"projectId": project, "exportId": failed["id"]}));
    assert_eq!((still["id"].clone(), still["state"].as_str()), (failed["id"].clone(), Some("failed")));
    assert!(!drive.exists());

    // 6. A pasta volta: repetir só a cópia conclui a mesma exportação.
    std::fs::create_dir_all(&drive).unwrap();
    let done = studio.ok("retry_export", json!({"projectId": project, "exportId": failed["id"]}));
    assert_eq!(done["id"], failed["id"]);
    assert_eq!(done["destLabel"], failed["destLabel"], "o destino é o mesmo da primeira tentativa");
    let (done_dir, _) = check_export(&view, &asset_name, &done);
    assert_eq!(done_dir.parent(), Some(drive.as_path()));
    assert_eq!(studio.err("retry_export", json!({"projectId": project, "exportId": done["id"]})).code, "export_not_retryable");
    assert_eq!(studio.run(), 0, "repetir a cópia não cria job");
    assert_eq!(quiet(&studio), produced, "nenhum job, laudo, versão ou decisão nova: só a cópia foi repetida");
    let snap = studio.snap(&project);
    assert_eq!(snap["exports"].as_array().unwrap().len(), 4);
    assert!(snap["exports"].as_array().unwrap().iter().all(|e| e["state"] == "done"));
    assert!(!snap["decisions"].as_array().unwrap().iter().any(|d| d["kind"] == "export_pending"));
    assert_eq!(Studio::asset(&snap, &asset)["head"], head);
    for key in ["blendDigest", "glbDigest"] {
        let digest = view[key].as_str().unwrap();
        assert_eq!(sha(&studio.blob_path(&project, digest)), digest, "o arquivo guardado não mudou");
    }

    // 7. Queda no meio de uma cópia. O que a queda deixa para trás (exportação ainda "em andamento" no banco e
    //    pasta parcial no disco) é montado aqui pelo teste; quem reconcilia ao reabrir é o aplicativo.
    let second_drive = studio.root.join("disco externo 2");
    std::fs::create_dir_all(&second_drive).unwrap();
    studio.ok("set_export_dir", json!({"projectId": project, "selectionToken": select(&second_drive)}));
    std::fs::remove_dir_all(&second_drive).unwrap();
    let crashed = export(None);
    assert_eq!(crashed["state"], "failed");
    std::fs::create_dir_all(&second_drive).unwrap();
    let mut leftover = PathBuf::from(crashed["destLabel"].as_str().unwrap()).into_os_string();
    leftover.push(".parcial");
    let leftover = PathBuf::from(leftover);
    std::fs::create_dir_all(leftover.join("vistas")).unwrap();
    std::fs::write(leftover.join("resto-de-copia.blend"), b"copia pela metade").unwrap();
    assert_eq!(studio.exec("UPDATE exports SET state = 'pending', error = NULL, finished_at = NULL WHERE project_id = ?1 AND id = ?2", &[&project, &crashed["id"].as_str().unwrap()]), 1);

    // Reabrir: a biblioteca e as exportações concluídas continuam registradas; a interrompida fica pendente.
    let exports = snap["exports"].clone();
    let studio = studio.restart();
    let snap = studio.snap(&project);
    let finished: Vec<Value> = snap["exports"].as_array().unwrap().iter().filter(|e| e["id"] != crashed["id"]).cloned().collect();
    assert_eq!(Value::Array(finished), exports);
    assert_eq!(Studio::asset(&snap, &asset)["head"], head);
    let interrupted = snap["exports"].as_array().unwrap().iter().find(|e| e["id"] == crashed["id"]).expect("exportação interrompida").clone();
    assert_eq!((interrupted["state"].as_str(), interrupted["error"]["code"].as_str()), (Some("failed"), Some("export_interrupted")));
    assert!(snap["decisions"].as_array().unwrap().iter().any(|d| d["id"] == format!("e:{}", crashed["id"].as_str().unwrap())), "a cópia interrompida aparece como pendência: {}", snap["decisions"]);
    let resumed = studio.ok("retry_export", json!({"projectId": project, "exportId": crashed["id"]}));
    assert_eq!(resumed["id"], crashed["id"]);
    let (resumed_dir, _) = check_export(&view, &asset_name, &resumed);
    assert_eq!(resumed_dir.parent(), Some(second_drive.as_path()));
    assert!(!leftover.exists(), "a sobra da cópia interrompida foi descartada");
    assert_eq!(listing(&second_drive).iter().filter(|name| name.contains("resto-de-copia")).count(), 0);
    assert_eq!(quiet(&studio), produced);

    // 8. O disco não volta mais. Uma cópia nova e concluída da mesma versão, em outra pasta, encerra a
    //    pendência antiga; a exportação que falhou continua na lista e ainda pode ser repetida.
    let gone = studio.root.join("disco que não volta");
    std::fs::create_dir_all(&gone).unwrap();
    studio.ok("set_export_dir", json!({"projectId": project, "selectionToken": studio.core.register_selection("export_dir", &gone).unwrap().token}));
    std::fs::remove_dir_all(&gone).unwrap();
    let lost = studio.ok("export_release", json!({"projectId": project, "revisionId": revision, "selectionToken": null}));
    assert_eq!(lost["state"], "failed");
    let nagging = |studio: &Studio| studio.snap(&project)["decisions"].as_array().unwrap().iter().any(|d| d["id"] == format!("e:{}", lost["id"].as_str().unwrap()));
    assert!(nagging(&studio), "a cópia que falhou aparece como pendência");
    let elsewhere = studio.root.join("outra pasta");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let replaced = studio.ok("export_release", json!({"projectId": project, "revisionId": revision, "selectionToken": studio.core.register_selection("export_dir", &elsewhere).unwrap().token}));
    assert_eq!(replaced["state"], "done", "{replaced}");
    assert!(!nagging(&studio), "a cópia concluída depois encerra a pendência antiga");
    let snap = studio.snap(&project);
    let kept = snap["exports"].as_array().unwrap().iter().find(|e| e["id"] == lost["id"]).expect("a exportação que falhou continua na lista");
    assert_eq!(kept["state"], "failed");
    assert_eq!(studio.ok("retry_export", json!({"projectId": project, "exportId": lost["id"]}))["state"], "failed", "sem a pasta, repetir continua falhando sem apagar nada");
    assert_eq!(quiet(&studio), produced);
    Studio::evidence_json(
        "d03",
        "exportacoes.json",
        &json!({"pastaEscolhida": first, "raizPadrao": second, "segundaNaMesmaPasta": third, "discoIndisponivel": failed, "copiaRepetida": done, "copiaInterrompida": interrupted, "copiaRetomada": resumed, "discoQueNaoVolta": lost, "copiaEmOutraPasta": replaced}),
    );
}
