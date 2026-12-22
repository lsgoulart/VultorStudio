# VultorStudio • missão de implementação

**Claude Code, execute agora.** Construa e entregue um aplicativo desktop local usável em Windows 11. Você tem autonomia para decompor, programar, pesquisar, rodar o software, inspecionar a interface, provocar falhas, corrigir e repetir. O resultado esperado é o aplicativo em `app/`, com testes e build. Entregar só um plano, um conjunto de telas ou uma demonstração com dados fixos deixa a missão incompleta.

## Para o Léo

1. Extraia a pasta inteira em um caminho curto e gravável, por exemplo `C:\dev\VultorStudio`. Use uma pasta própria. Deixe a máquina ligada e acordada.
2. Antes de sair, confirme que o Claude Code já entra com a conta desejada nessa pasta. Confira permissões, limites de uso e modelo. Para o teste real de imagens, deixe o ComfyUI local com um checkpoint compatível já instalado e autorizado. Se houver vários, defina `VULTOR_CHECKPOINT` com o nome exato. Configure `BLENDER_BIN` apenas se o Blender não for descoberto.
3. Abra `INICIAR.cmd` **ou** abra o Claude Code na pasta e cole o texto abaixo uma vez. O iniciador pede modo automático e esforço máximo. Confira se a sessão realmente iniciou nesse modo. Caso seu modelo não aceite as opções, use o texto na sessão com o maior esforço disponível. As permissões da conta continuam valendo.
4. De manhã, veja `reports/MORNING.md`, abra a build indicada e confira um conceito e sua candidata. Reabra o mesmo diretório e repita a instrução se a sessão foi interrompida. O diário em `reports/STATE.md` é o ponto de retomada.

> Leia START_HERE.md e CLAUDE.md, execute integralmente PLAN.md e SPEC.md agora. Implemente em app/, teste com Blender e geração real de imagens, revise o resultado contra os HTMLs, corrija e repita até cumprir ACCEPTANCE_CRITERIA.md. Retome pelo STATE se existir. Avance em todas as frentes viáveis sem aguardar decisões rotineiras. Entregue build local, evidências e reports/MORNING.md. Não termine no planejamento.

A sessão pode parar por acesso, consumo, suspensão ou indisponibilidade de serviço. O iniciador abre uma sessão e não agenda nem reinicia processos indefinidamente. A instalação do Claude Code por si só não fornece um gerador de imagens ao aplicativo.

## Para quem executa

- Leia [instruções permanentes](CLAUDE.md), [requisitos](SPEC.md), [plano](PLAN.md), [arquitetura](ARCHITECTURE.md), [aceite](ACCEPTANCE_CRITERIA.md), [direção de arte](docs/ART_DIRECTION.md) e [pesquisa de modelagem](docs/MODELING_RESEARCH.md). Inspecione [as fontes](docs/SOURCES.md) e os arquivos de exemplo. Use [o piloto](docs/PILOT.md) para instrumentar o produto.
- Sirva `prototype/` em loopback. Comece em [mvp.html](prototype/mvp.html). Veja [mapa completo](prototype/index.html), [conversa](prototype/gestor.html), [modelagem](prototype/modelagem.html), [QA](prototype/qualidade.html) e [comparação](prototype/comparador.html). HTML, JS, imagens, fontes e CSS formam a referência **aprovada**. Leia o [PDF](design/VultorStudio-Experiencia.pdf) como contexto.
- A decisão mais recente inclui **Direção de Arte com geração de imagens a partir de texto**. Ela antecede Modelagem na produção de um asset novo. Esta decisão e a stack fixa substituem as ressalvas históricas do PDF e do LEIA-ME do protótipo. Preserve a rota de ajuste de um asset existente.
- Crie os relatórios no início. Execute as etapas sem pedir aprovação do plano. Trabalhe até não haver requisito obrigatório executável pendente. Uma dependência ausente bloqueia apenas os testes ou tarefas que realmente dependem dela.
