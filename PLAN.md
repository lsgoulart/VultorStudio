# Plano de execução autônoma

**Objetivo da sessão** · entregar uma versão que Léo consiga abrir no Windows, produzir uma referência a partir de texto, dirigir sua tradução em uma peça 3D, ajustar uma peça real, provocar e corrigir uma falha e aprovar com evidência. Ainda que o tempo seja curto, colocar integrações de risco à prova logo no início. Evitar uma madrugada inteira dedicada à aparência.

Trabalhe por marcos comprováveis, sem encerrar a sessão entre eles. Comece o preflight e a revisão de pesquisa imediatamente. Mantenha uma lista de tarefas com os IDs de aceite. As etapas independentes podem avançar em paralelo quando os recursos permitirem.

## 00 · Ambiente e linha de base

- Conferir a raiz, arquivos existentes e estado Git sem reset. Criar `reports/{STATE,DECISIONS,MORNING}.md` e `reports/runs/<id>/`. Registrar host, versão da sessão e restrições observadas. Verificar o kit com `python tools/verify_pack.py` ou `py -3 tools/verify_pack.py`.
- Inventariar Node LTS, npm, Rust estável, Cargo, toolchain Windows MSVC, Visual Studio Build Tools C++, WebView2, Blender, Python externo opcional e capacidade de testes visuais. Preferir CLI Tauri local no projeto. Registrar incompatibilidades e meios locais de correção. Se faltar toolchain nativa, continuar domínio, interface, testes de contrato e scripts. Não apresentar build web como desktop concluído.
- Provar interfaces de risco. `python tools/comfy_probe.py`, `python tests/comfy_contract.py` e `python tests/blender_smoke.py`. Definir BLENDER_BIN se necessário. Python do Blender executa os workers. Python externo só orquestra testes do kit. Se houver ComfyUI local autorizado, executar diagnóstico real conforme docs/ART_DIRECTION.md. Testar Ollama local sem baixar pesos. Anotar o que efetivamente respondeu.
- Servir `prototype/` em 127.0.0.1 e capturar telas de referência. Testar conversa → Modelagem → erro → correção → aprovação. Concluir `reports/MODELING_DECISIONS.md` conforme pesquisa antes de implementar o worker de produção.
- **Saída** · tabela de pré-requisitos, decisões técnicas, primeiro teste reproduzível e riscos associados a critérios.

## 01 · Esqueleto que abre

Criar em `app/` Tauri 2, Vue 3, TypeScript estrito, Vite, Tailwind 4, Rust, SQLite e testes. Usar identificador local próprio e recursos empacotados. Implementar migração, criação e reabertura de projeto, registro de artefatos, núcleo de estados, bridge com erro tipado e projeção do mapa. Executar build mínima e inicialização antes de acumular componentes. Contratos e testes de aprovação inválida vêm antes dos comandos de produção.

**Prova** · dois projetos com o mesmo nome, persistência após reinício, dados isolados, executável abrindo sem servidor web de desenvolvimento.

## 02 · Primeiro caminho vertical pela peça existente

Importer seguro → inspeção → alvo e apoio → pedido pelo Gestor guiado → fila → Blender → QA → comparador → promoção local. Começar pela cena de calibração e repetir em cena gerada separadamente, com outra origem e referência de mão. Usar dimensões e renders reais. Fazer falhar por deslocamento de apoio e mutação de material. Implementar nova tentativa da base intacta. Reabrir, exportar para pasta nova e restaurar. Implementar esta fatia antes de portar o restante do catálogo.

**Prova** · testes B01–B05 e D01–D03 com resultados do código em app/. Nenhum caminho absoluto do local de desenvolvimento nos scripts embarcados.

## 03 · Imagem real e direção criativa

Iniciar o adaptador logo após 00 se houver frente independente. Construir painel de Iris, gerador real, histórico, variantes, cancelamento, persistência e diagnóstico com modelo ausente. Integrar marcações, conta-gotas, ficha validada e aprovação imutável. Exercitar servidor de contrato para erros e servidor real para geração. Preservar opção anterior quando outra variante falhar.

**Prova** · G01–G04. Guardar prompt público de teste, comprovante do job, hash e captura. Ausência de checkpoint deixa G02 bloqueado. Continuar a etapa 04 com ficha sintética claramente identificada.

## 04 · Tradução do conceito para geometria

Implementar a receita parametrizada da pesquisa, incluindo controles dimensionais, materiais, UV, origem e fonte editável. Ligar aprovação → ficha → trabalho do Gestor → construção → QA de criação → comparador → biblioteca. Expor suposições. Alterar vão e cor em segunda versão e conferir nos dados e no render. Repetir com imagem realmente gerada se disponível.

**Prova** · M01–M04. Verificar que duas entradas diferentes produzem alterações correspondentes e que trocar um arquivo quebra a cadeia de aprovação. Revisar a estética e a leitura em miniatura antes de encerrar.

## 05 · Experiência integrada

Portar a experiência aprovada componente a componente. Finalizar Gestor com Ollama, modo guiado, anexos e menções, mapa com dependências reais, biblioteca, revisões, fila, histórico, inspeção de conectores e registro do piloto. Completar estados de erro e acessibilidade. Comparar screenshots lado a lado. Corrigir diferenças acidentais e documentar a inserção deliberada de Arte no mapa. Não copiar estados simulados ou escala CSS para o produto.

**Prova** · U01–U04, P01 e demonstração contínua das jornadas A e B em base limpa. Não permitir que a camada de teste seja selecionada em produção.

## 06 · Resistência a falhas e segunda revisão

Provocar queda, arquivo corrompido, saída atrasada, duplo clique, aprovação IPC forjada, caminho inválido, demora de serviço e cenário sem rede. Executar S01–S04 e D04. Revisar processos órfãos, logs, paths e permissões. Reproduzir toda falha encontrada, manter teste, corrigir causa, repetir teste focado, depois suíte completa. Quando uma tentativa não mudar o resultado, formular nova hipótese. Esgotar correções locais antes de registrar dependência externa. Preservar estado a cada marco.

## 07 · Build e auditoria final

- Criar comandos locais em app/ para `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:e2e`, `npm run test:integration`, `npm run build` e `npm run tauri build`. Rodar também `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`, `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` e `cargo test --manifest-path src-tauri/Cargo.toml`. Executar instalação limpa com lockfiles. Não usar scripts vazios ou comandos que suprimam códigos de erro.
- Executar smoke nativo da build final fora da árvore de fontes com pasta nova de dados. Testar recursos empacotados, gerar arte, rodar Blender, fechar e reabrir. Se empacotador falhar, tentar também build de binário sem bundle e registrar o estado de cada uma. Não assinar nem publicar.
- Revisar cada ID de [aceite](ACCEPTANCE_CRITERIA.md) contra evidências. Criar README de execução, configuração, recuperação, testes e limitações dentro de app/. Incluir lista de dependências e licenças de recursos copiados. Manter dados de teste separados de dados reais.
- Entregar `reports/MORNING.md` com **resultado geral**, caminho da build e SHA-256, como abrir, roteiro de cinco minutos, matriz ID/status/comando/evidência, imagens, tempo e uso observáveis, bugs corrigidos, limitações e menor ação humana para cada dependência externa. Distinguir aplicativo, provas do kit, servidor simulado e execução real. Se a sessão for interrompida, o relatório parcial deve continuar útil.
- Se algum P0 ainda tiver correção local possível, fazê-la e retornar ao início de 07. Só depois considerar P1. A sessão pode encerrar quando a entrega estiver verificada ou todas as pendências restantes tiverem impedimento externo comprovado.
