//! Rótulos em PT-BR. Todo estado tem texto, nunca só cor.

pub fn work_state(state: &str) -> &'static str {
    match state {
        "awaiting_info" => "Aguardando informação",
        "ready" => "Pronto para iniciar",
        "running" => "Em produção",
        "validating" => "Em validação",
        "in_review" => "Em revisão",
        "approved" => "Aprovado",
        "rejected" => "Rejeitado",
        "blocked" => "Bloqueado",
        "cancelled" => "Cancelado",
        "interrupted" => "Interrompido",
        "qa_failed" => "Reprovado pelo QA",
        "failed" => "Falha técnica",
        "stale" => "Desatualizado",
        _ => "Estado desconhecido",
    }
}

pub fn revision_state(state: &str) -> &'static str {
    match state {
        "building" => "Em produção",
        "candidate" => "Candidata aguardando QA",
        "qa_failed" => "Reprovada pelo QA",
        "qa_error" => "Falha técnica no QA",
        "in_review" => "Em revisão",
        "approved" => "Aprovada",
        "rejected" => "Rejeitada",
        "changes_requested" => "Ajuste pedido",
        "stale" => "Desatualizada",
        "failed" => "Falha técnica",
        "cancelled" => "Cancelada",
        _ => "Estado desconhecido",
    }
}

pub fn job_status(status: &str) -> &'static str {
    match status {
        "queued" => "Na fila",
        "running" => "Executando",
        "succeeded" => "Concluído",
        "failed" => "Falhou",
        "cancelled" => "Cancelado",
        "interrupted" => "Interrompido",
        _ => "Estado desconhecido",
    }
}

pub fn job_kind(kind: &str) -> &'static str {
    match kind {
        "inspect" => "Inspeção da cena",
        "concept" => "Geração de imagem",
        "scale" => "Ajuste de escala no Blender",
        "render" => "Render das vistas",
        "qa_scale" => "Verificação independente do ajuste",
        "build" => "Construção do estilingue no Blender",
        "qa_create" => "Verificação independente da criação",
        _ => "Tarefa",
    }
}

pub fn job_agent(kind: &str) -> &'static str {
    match kind {
        "concept" => "arte",
        "qa_scale" | "qa_create" => "qa",
        _ => "modelagem",
    }
}

pub fn concept_state(state: &str) -> &'static str {
    match state {
        "queued" => "Na fila",
        "generating" => "Gerando",
        "ready" => "Disponível",
        "failed" => "Falhou",
        "cancelled" => "Cancelada",
        "interrupted" => "Interrompida",
        _ => "Estado desconhecido",
    }
}

pub fn concept_origin(origin: &str) -> &'static str {
    match origin {
        "comfyui" => "Gerada por IA · ComfyUI local",
        "import" => "Importada · sem IA",
        "sketch" => "Esboço geométrico · sem IA",
        _ => "Origem desconhecida",
    }
}

pub fn sheet_state(state: &str) -> &'static str {
    match state {
        "draft" => "Rascunho",
        "approved" => "Aprovada",
        "superseded" => "Substituída",
        _ => "Estado desconhecido",
    }
}

pub fn qa_verdict(verdict: &str) -> &'static str {
    match verdict {
        "pass" => "Aprovado",
        "fail" => "Reprovado",
        "error" => "Falha técnica",
        "inconclusive" => "Inconclusivo",
        _ => "Estado desconhecido",
    }
}

pub fn decision_kind(kind: &str) -> &'static str {
    match kind {
        "approve_concept" => "Conceito aprovado",
        "approve" => "Versão aprovada",
        "reject" => "Versão rejeitada",
        "request_changes" => "Ajuste pedido",
        "restore" => "Versão restaurada",
        "acknowledge" => "Aviso reconhecido",
        _ => "Decisão",
    }
}

pub fn export_state(state: &str) -> &'static str {
    match state {
        "pending" => "Cópia em andamento",
        "done" => "Exportada",
        "failed" => "Exportação pendente",
        _ => "Estado desconhecido",
    }
}

pub fn node_state(state: &str) -> &'static str {
    match state {
        "blocked" => "Bloqueado",
        "waiting" => "Aguardando você",
        "working" => "Trabalhando",
        "done" => "Concluído",
        _ => "Livre",
    }
}

/// Motivos de inelegibilidade devolvidos pela inspeção.
pub fn reason(code: &str) -> &'static str {
    match code {
        "not_mesh" => "Não é uma malha.",
        "linked_library" => "Vem de biblioteca vinculada.",
        "has_armature" => "Está ligada a um esqueleto.",
        "has_shape_keys" => "Tem shape keys.",
        "deform_modifier" => "Tem modificador que deforma a malha.",
        "has_constraints" => "Tem constraints.",
        "singular_scale" => "Tem escala nula em algum eixo.",
        "shear" => "Tem cisalhamento que a escala uniforme não preserva.",
        "no_geometry" => "Não tem geometria.",
        "hidden" => "Está oculta ou desligada na cena.",
        _ => "Fora do escopo desta versão.",
    }
}

pub fn impediment(code: &str) -> &'static str {
    match code {
        "external_library" => "A cena depende de biblioteca externa.",
        "missing_image" => "A cena referencia imagem que não está no arquivo.",
        "python_driver" => "A cena usa drivers em Python.",
        "registered_script" => "A cena pede execução automática de script.",
        "unit_undeclared" => "A cena não declara unidade de medida.",
        _ => "A cena tem recurso não suportado.",
    }
}
