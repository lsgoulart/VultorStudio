# ROADMAP • do MVP 1 ao estúdio completo

O que já foi construído, o que falta para fechar esta entrega e o que os documentos do projeto planejaram para depois. Nenhum item daqui é requisito novo: cada um aponta o documento de onde veio (seção 8). Onde aparece “sugestão”, a ordem é de quem implementou e pode ser trocada pelo diretor.

Atualizado em 22/12/2026. Estado medido da entrega: [reports/MORNING.md](reports/MORNING.md). Ponto de retomada: [reports/STATE.md](reports/STATE.md).

## Visão geral

O plano de experiência recomenda três passos: protótipo, piloto local e expansão. O piloto local virou o MVP 1 deste repositório.

| Fase | O que é | Estado |
|---|---|---|
| 1 · Protótipo | Mapa, Gestor, Modelagem 3D, QA e revisão comparativa, com dados de demonstração | **Feito**: `prototype/` |
| 2 · Piloto local (MVP 1) | Aplicativo desktop que cria uma peça a partir de um conceito e ajusta uma peça existente, com Blender real e aprovação do diretor | **Construído. Entrega parcial**: 22 de 26 critérios passaram, 4 bloqueados por programa ausente, nenhum falhou |
| 2a · Fechar o MVP 1 | Rodar os 4 critérios bloqueados com ComfyUI e Ollama locais | **Próximo passo** (seção 2) |
| 2b · Piloto de eficácia | Seis sessões comparadas que dizem se o estúdio ajuda de fato | **A fazer, pelo diretor** (seção 3) |
| 2c · P1 | Voz, provedor remoto opcional, novas famílias de peça, visualizador GLB | **Não iniciado** (seção 5) |
| 3 · Expansão | Outros departamentos, uma engine, figurino, áudio, troca de provedor, distribuição | **Futuro**, conforme o resultado do piloto (seção 6) |

A divisão da fase 2 em 2a, 2b e 2c é sugestão. A regra do plano é: P1 só depois do P0 executável, e ampliar só depois do piloto.

## 1. O que já está pronto

As oito etapas do [PLAN.md](PLAN.md) foram executadas.

| Etapa | Resultado |
|---|---|
| 00 · Ambiente e linha de base | Kit conferido, ferramentas inventariadas, revisão de pesquisa em [reports/MODELING_DECISIONS.md](reports/MODELING_DECISIONS.md) |
| 01 · Esqueleto que abre | `app/` com Tauri 2, Vue 3, TypeScript, Tailwind 4, Rust e SQLite; projetos isolados que persistem |
| 02 · Caminho vertical pela peça existente | Importar, inspecionar, alvo e apoio, fila, Blender, verificação em outro processo, comparador, aprovação, exportação e restauração |
| 03 · Imagem real e direção criativa | Painel de Iris, adaptador ComfyUI provado contra servidor controlado, variantes, ficha com marcações. A geração real ficou bloqueada (seção 2) |
| 04 · Do conceito à geometria | Receita paramétrica do estilingue, verificação de criação, GLB |
| 05 · Experiência integrada | Mapa, Gestor com menções e anexos, biblioteca, conectores, piloto e diário |
| 06 · Resistência a falhas | Queda forçada, recuperação, aprovação forjada, caminhos inválidos e revisão independente do núcleo (19 achados; os que ficaram sem correção estão na seção 4) |
| 07 · Build e auditoria final | Executável, instalador NSIS, auditoria do pacote, ensaio nativo de 45 passos, relatório |

O aplicativo tem hoje nove áreas: Mapa do estúdio, Conversa (Gestor), Direção de Arte (Iris), Modelagem 3D (Atlas), Qualidade (Vega), Comparador, Biblioteca, Conectores e Piloto e diário. Os requisitos R01 a R12 da [SPEC.md](SPEC.md) têm implementação; o que cada um provou, critério por critério, está na matriz de aceite de [reports/MORNING.md](reports/MORNING.md).

## 2. Próximo passo: fechar o MVP 1

Faltam 4 dos 26 critérios de [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md). Todos dependem de um programa local que não existia na máquina onde a entrega foi fechada. O aplicativo não instala programas nem baixa pesos: a instalação é sua.

| Critérios | O que falta | Como fechar |
|---|---|---|
| G02, M01, S04 | ComfyUI local em `127.0.0.1:8188` com um checkpoint (MODEL, CLIP e VAE) | Abrir o ComfyUI. Se houver mais de um checkpoint, escolher um em Conectores. Em `app/`: `node scripts/native-smoke.mjs --only a --evidence <pasta nova>` e olhar as duas imagens geradas |
| U03 | Ollama local em `127.0.0.1:11434` com um modelo já baixado | No aplicativo: Conectores → Testar; Ajustes do projeto → Planejador do Gestor → Ollama local. Enviar “reduza em 10%” e “deixe em 90%” e conferir fator 0,90 nos dois planos. Não há script para este passo |

Depois de rodar, atualizar a matriz em `reports/MORNING.md` com a evidência nova. Com os 26 aprovados, o resultado passa a **MVP verificado**.

Ficam com o diretor, e nenhuma automação substitui:

1. Avaliação criativa do piloto e decisão de viabilidade comercial.
2. Instalar pelo instalador NSIS. Ele foi gerado e teve o conteúdo conferido, mas não foi executado na validação.
3. Conferir leitor de tela e escala do Windows. Contraste, foco, teclado e zoom de 125% foram medidos por script.

## 3. Piloto: a decisão de continuar

Um teste técnico mostra que o fluxo funciona. A comparação com o processo atual mostra se ele ajuda. O protocolo completo está em [docs/PILOT.md](docs/PILOT.md).

**Rodada 1 · Viabilidade.** Ajustar, salvar, reabrir e comparar numa cópia descartável; provocar uma falha conhecida mudando o apoio; interromper e retomar sem duplicar a tarefa; conferir que o original não mudou. Isto está coberto pelos critérios B01 a B05 e D01 a D04, que passaram na cena de calibração do exemplo (sem mão nem personagem).

**Rodada 2 · Eficácia.** Três pedidos equivalentes pelos dois caminhos (fluxo direto atual e estúdio), seis sessões, alternando a ordem.

| Par | Pedido | Controle |
|---|---|---|
| 1 | Estilingue 10% menor com a empunhadura no lugar | 0,90 ± 0,01 e apoio até 2 mm |
| 2 | Pá presa às costas com encaixe melhor | Peça separável; se exigir translação fora do escopo, trocar de prop e registrar |
| 3 | Chapéu mais legível na câmera de jogo | Aumento uniforme e apoio combinados antes; se a peça for fundida, usar prop separado |

O aplicativo já registra as sessões em **Piloto e diário** e exporta CSV (critério P01).

**Regra de decisão proposta.** Parar em qualquer dano ao arquivo original. Avançar para outra família de peça se os três resultados do estúdio passarem na verificação, pelo menos dois empatarem ou vencerem visualmente e a mediana da redução de tempo ativo for de 30% ou mais.

| Resultado | Caminho indicado pelo plano |
|---|---|
| A regra é atendida | Outra peça ou um caso de animação |
| O tempo não melhora | Rever a fricção do Gestor; se ele não agrega valor, simplificar |
| O problema é de aparência | Investir em direção de arte e blockout antes de ampliar o catálogo |

**Criação por conceito**, medida à parte: variantes até a primeira imagem escolhida, minutos de marcação, desvios da ficha, tempo até o primeiro render utilizável e intervenções manuais no Blender. Perguntar ao diretor se usaria a peça no jogo, a que distância e o que ainda impede.

Um criador e três pares dão um sinal inicial. O piloto não demonstra geração 3D de alta qualidade do zero.

## 4. Limites e dívidas do MVP 1

Fatos medidos nesta entrega. A lista completa está em [app/README.md](app/README.md), “Limites desta versão”, e em [reports/MORNING.md](reports/MORNING.md), “Limitações conhecidas”.

| Área | Limite |
|---|---|
| Modelagem | Só a família estilingue é construída. Peça construída aqui não recebe ajuste de escala: o tamanho muda pela ficha. Malha fundida, com armadura ou com chaves de forma é recusada |
| Qualidade | Mede geometria, materiais, câmera, luzes e reimportação do GLB. Não julga beleza, leitura em jogo nem interpenetração entre partes fechadas |
| Arte | Sem ComfyUI não há geração por prompt. A ficha não confere o orçamento de triângulos antes da aprovação |
| Gestor | A pergunta sobre qual objeto ajustar mostra até 8 opções |
| Robustez | Quatro achados raros, sem perda de dados e sem correção: projeto de exemplo incompleto após queda, duplicação num instante intermediário, render duplicado da base, falha do banco durante a recuperação |
| Interface | Só português do Brasil. Em janelas de 1280×720 ou menores, parte da Arte rola em coluna própria. O aviso flutuante pode cobrir botões do rodapé abaixo de 1360 px |
| Plataforma | Só Windows 11. Instalador sem assinatura |
| Testes e ferramentas | Os testes de tela abrem `prototype/` e gravam capturas em `reports/runs/20261222-a/ui/`, caminho fixo. O gerador do relatório está preso a essa mesma execução |

Sugestão de ordem para a próxima iteração:

1. Fechar os 4 critérios (seção 2).
2. Decidir se peça construída deve aceitar ajuste de escala ou se o caminho pela ficha basta. Hoje a jornada B não se aplica à peça que a jornada A acabou de criar.
3. Tirar os caminhos fixos dos testes de tela e do gerador do relatório, para cada execução ter a própria pasta.
4. Corrigir os quatro achados raros de robustez.
5. Segunda família de peça (seção 5).

## 5. P1 · depois do P0 executável

Definido em [SPEC.md](SPEC.md), “Limites explícitos”. Nada disto foi iniciado.

| Item | O que o plano pede |
|---|---|
| Voz | Permissão só ao tocar no microfone, nível, tempo, cancelar, parar, ouvir, excluir e anexar. Transcrição apenas com serviço configurado. Não oferecer microfone inerte. A gravação demonstrada no protótipo é a referência |
| Provedor remoto opcional | Só depois de escolha explícita de provedor, modelo, custo e dados enviados. O adaptador OpenAI Images em Rust está especificado em [docs/ART_DIRECTION.md](docs/ART_DIRECTION.md), seção 3 |
| Novos modelos paramétricos | Outras famílias além do estilingue. Técnicas por família (rígido, orgânico, tecido modular, cenário modular, prop estilizado) em [docs/MODELING_RESEARCH.md](docs/MODELING_RESEARCH.md), seção 4. O broche de Vesper, por exemplo, exige receita nova |
| Visualizador GLB interativo | Girar a peça na tela. Hoje a Modelagem mostra vistas renderizadas |

## 6. Expansão · depois do piloto

Do plano de experiência: “Adicionar voz, uma engine, figurino, materiais, áudio e outros departamentos conforme a necessidade do projeto. Validar troca de provedor, fluxos personalizáveis, instalação de conectores e trilha de distribuição.”

### O catálogo de 14 áreas

O Gestor ativa as áreas necessárias por projeto. O plano original validava Modelagem 3D e QA primeiro; a Direção de Arte entrou no MVP 1 por decisão posterior (ver [START_HERE.md](START_HERE.md)). Animação e Engenharia são as seguintes, conforme o resultado. A tabela segue os nomes do plano de experiência; o protótipo (`prototype/studio.js`) traz as mesmas 14 com nomes mais curtos, como Engenharia, Animação e rig, Qualidade, Interface e UX e Arte técnica.

| # | Área | Instrumento previsto | Estado |
|---|---|---|---|
| 1 | Direção de arte | Prancha de referências com imagem fixada, paleta amostrada, comparador, marcação de regiões | **MVP 1** (Iris): prompt, variantes, ficha com medidas, pontos e cores |
| 2 | Modelagem 3D | Inspeção com rotação, vistas ortográficas, malha, normais e UV; escala e triângulos contra o orçamento | **MVP 1** (Atlas): cria o estilingue e ajusta escala de props rígidos separados |
| 3 | Figurino e materiais | Molde 2D e drapeado 3D sincronizados; postura, tecido, camadas, colisões | Futuro |
| 4 | Rig e animação | Linha do tempo com poses-chave, contato dos pés, câmera técnica e de jogo, comparação no mesmo tempo | Futuro |
| 5 | Game design | Editor de regras que liga ações, recursos e consequências; cenários repetíveis | Futuro |
| 6 | Mundo e fases | Planta interativa com rotas, escala, obstáculos, iluminação e campo de visão da câmera | Futuro |
| 7 | Narrativa | Grafo de eventos, condições, personagens e efeitos persistentes | Futuro |
| 8 | Interface e experiência | Protótipo do HUD com troca de resolução, dispositivo, idioma e estado de jogo | Futuro |
| 9 | Áudio | Linha do tempo com forma de onda, eventos de jogo, camadas e prévia espacial | Futuro |
| 10 | Engenharia de gameplay | Alterações de código comparadas com o comportamento em cena; ficha de mecânica com testes | Futuro |
| 11 | Arte técnica e integração | Importação, escala, esqueleto, materiais e custo de renderização; vínculo do asset com a engine | Futuro |
| 12 | QA e playtests | Matriz de cenários por versão e plataforma, com vídeo e passos de reprodução | **MVP 1** (Vega): verificação de peças em outro processo. Playtests: futuro |
| 13 | Builds e distribuição | Compilação, empacotamento, validação e destino; aprovação criativa separada da autorização de publicar | Futuro |
| 14 | Produção e operações | Calendário de marcos e dependências, filas de ferramentas, capacidade | Futuro |

### Jornadas planejadas para a expansão

- **Bram volta a correr** (animação): corrida mais natural mantendo velocidade de 2× e a poeira aprovada. Testa a comunicação entre Animação, Modelagem e Áudio e a preservação de escolhas anteriores.
- **O manto de Konrad** (figurino): manter a direção visual ao atravessar várias ferramentas, com referência, molde, simulação, integração e parecer.

### Outras frentes do plano

- **Espaços de navegação**: Projeto, Estúdio, Produção, Biblioteca, Revisão e Operação.
- **Modos de trabalho**: Guiado, Colaborativo (padrão confirmado) e Autônomo (opção futura, com limites explícitos por ação, ferramenta, gasto e ambiente).
- **Conectores**: separar provedores de IA (Claude Code, Codex, Grok) de ferramentas de produção (Blender, Unreal, Godot, Unity, Marvelous Designer, GarmentCode, TextureCraft, MaterialCraft). Hoje existem Blender, ComfyUI e Ollama.
- **Celular**: começar por decisões e bloqueios, depois o mapa compacto.
- **Idioma**: português do Brasil primeiro; reservar espaço para traduções.

### Versões futuras, fora de qualquer fase atual

Da [SPEC.md](SPEC.md): marketplace, multiplayer, automação de engine, rig, animação, simulação de roupa, distribuição e reconstrução universal de malhas por uma foto.

### Como saber se a expansão funcionou

Metas propostas no plano de experiência, em teste moderado:

1. O criador localiza o bloqueio no mapa sem instruções em até 15 segundos, identifica quem precisa agir e abre a evidência.
2. Ao enviar um pedido com duas menções e um anexo, entende que falou com o Gestor, encontra uma única solicitação e vê o que foi distribuído.
3. Pede um ajuste, fecha o estúdio, retoma e aprova uma candidata; a decisão corresponde à versão exibida e nenhuma versão anterior se perde.

## 7. Decisões abertas, todas do diretor

| Decisão | Origem |
|---|---|
| Viabilidade comercial e avaliação criativa do piloto | `ACCEPTANCE_CRITERIA.md` |
| Primeiro provedor de IA e engine do piloto | plano de experiência, página 16 |
| Tratamento de gravações e transcrições | plano de experiência, página 16 |
| Política de retenção | plano de experiência, página 16 |
| Limites de ações autônomas | plano de experiência, página 16 |
| Licença do código: o repositório é público e não tem arquivo de licença (`app/src-tauri/Cargo.toml` declara `UNLICENSED`); o plano fala em “possibilidade de distribuição aberta” | observação de quem implementou |

O nome VultorStudio, o público solo e a autoridade do diretor já estão definidos.

## 8. De onde vem cada coisa

| Documento | O que traz | No repositório |
|---|---|---|
| [SPEC.md](SPEC.md) | Requisitos R01 a R12, P0 e P1, limites explícitos e versões futuras | sim |
| [PLAN.md](PLAN.md) | Etapas 00 a 07 da execução do MVP 1 | sim |
| [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md) | Os 26 critérios de aceite | sim |
| [docs/PILOT.md](docs/PILOT.md) | Protocolo do piloto e regra de decisão | sim |
| [docs/ART_DIRECTION.md](docs/ART_DIRECTION.md) | Direção de Arte, adaptador ComfyUI e adaptador remoto opcional | sim |
| [docs/MODELING_RESEARCH.md](docs/MODELING_RESEARCH.md) | Pesquisa de modelagem e técnicas por família | sim |
| [prototype/LEIA-ME.md](prototype/LEIA-ME.md) | O protótipo navegável; a tela completa mostra possibilidades futuras, não requisitos aprovados | sim |
| Plano de experiência (`design/VultorStudio-Experiencia.pdf`, 16 páginas, 22/12/2026) | Sequência protótipo, piloto e expansão; as 14 áreas; as duas jornadas; decisões abertas | **não**: o PDF fica no computador de origem. As seções 3, 6 e 7 deste arquivo trazem o conteúdo de planejamento dele em texto |
| [reports/MORNING.md](reports/MORNING.md) | Estado medido, matriz de aceite, limitações | sim |
| [reports/DECISIONS.md](reports/DECISIONS.md) | Escolhas reversíveis da implementação, D-001 em diante | sim |
