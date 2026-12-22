# Especificação funcional • MVP 1

## Resultado de produto

Léo descreve um adereço, escolhe uma imagem criada no estúdio, vê como a referência orientou uma peça 3D e decide se a versão passa a valer. Também pode ajustar uma peça existente sem refazer a arte. Tudo acontece em um projeto local recuperável. O ativo licenciado de teste é o exemplo procedural do kit. Bram aparece como contexto narrativo, sem pressupor uma malha do personagem.

**P0** cobre todos os requisitos R01–R12 abaixo. **P1** entra depois do P0 executável. Os limites numéricos são parâmetros iniciais para o piloto. Congele-os por execução.

## Duas jornadas obrigatórias

**A · Novo asset.** Criar projeto Gnome Wars → pedir ao Gestor “@Iris faça duas opções de estilingue de nogueira com couro azul, aro de latão e gema verde, para leitura em câmera isométrica” → gerar duas imagens reais → ampliar e escolher uma → marcar silhueta, empunhadura e cores → aprovar conceito → Gestor transfere a referência para Atlas → produzir base paramétrica, render e GLB → Vega verifica → comparar referência, vistas e métricas → aprovar ou pedir ajuste → reabrir a versão escolhida.

**B · Ajuste.** Abrir peça existente → “@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem” → identificar alvo e apoio → mostrar critérios → produzir cópia → QA separado → comparar antes/depois com a mesma câmera → rejeitar a primeira tentativa e aprovar uma segunda → reabrir e restaurar a anterior. Se não houver mão real, descrever a âncora medida como ponto de referência. Com a cena de calibração, jamais alegar que o encaixe na mão de Bram foi verificado.

## Comportamento obrigatório

| ID | Superfície | O que precisa funcionar |
|---|---|---|
| R01 | Projetos | Criar, abrir, renomear, listar recentes, duplicar para teste, escolher pasta de exportação. Oferecer “Criar projeto de exemplo” com o estilingue. Separar conversas, anexos, caminhos e versões, inclusive com nomes iguais. Sem dados fictícios em projetos vazios. |
| R02 | Mapa | Tela inicial do projeto. Gestor, Iris · Direção de Arte, Atlas · Modelagem 3D e Vega · Qualidade. Mostrar peça, atividade, dependências, motivo do bloqueio e decisões com ação direta. A rota de ajuste reutiliza arte existente. Oferecer lista acessível e painel de trabalhos. Voltar conserva seleção e zoom. |
| R03 | Gestor | Único chat. Composer expansível, quebra de linha com Shift+Enter, envio com Enter fora de IME, colar ou soltar imagem, botão +, chips removíveis, prévia, rascunho persistente e sugestões @ por nome, função e departamento com teclado. Resolver @Arte/@Iris, @Modelagem/@Atlas e @QA/@Vega sem criar canais diretos. Aceitar várias menções. Mensagens de status apontam para tarefas reais. |
| R04 | Orquestração | Produzir plano tipado com operação, dependências, referência, alvo, valores, invariantes e testes. Distribuir e avançar automaticamente até uma decisão humana ou impedimento. Se houver dois alvos possíveis, mostrar uma pergunta com miniaturas. Não adivinhar medidas, objeto nem autorização. Provedor local estruturado e modo guiado sem LLM identificados na UI. |
| R05 | Arte | Editor de prompt, estilo do projeto, exclusões suportadas, formato, modelo, semente quando suportada, quantidade 1–4, progresso por imagem, parar, repetir, variar, comparar, importar e inspecionar em tamanho real. Geração real por prompt é mandatória. Preservar histórico e indicar origem em cada opção. |
| R06 | Passagem | Diretor fixa **uma** versão, define altura em mm, marca pontos e materiais. Mostrar resumo e ação “Aprovar conceito e enviar à Modelagem”. Persistir referência, parâmetros, máscaras ou pontos, autoria, versão e hash. Bloquear se faltar evidência. Registrar recebimento pelo Gestor e exibir o mesmo material em Modelagem. |
| R07 | Modelagem | Painel próprio com referência lado a lado, escala, âncora, silhueta, paleta, orçamento, árvore de objetos, alertas e vistas frente, lado, ¾ e câmera do projeto quando disponível. Executar Blender real para criar a família estilingue e ajustar escala de props estáticos separados. Mostrar base, candidata, materiais e diferença de dimensões. |
| R08 | Qualidade | Outro processo reabre os arquivos. Exibir esperado, medido, unidade, limite, estado, evidência e ação para cada regra. Histórico de tentativas, falha técnica distinta de reprovação. Falha obrigatória impede aprovação no Rust e na UI. “Corrigir e revalidar” gera nova tentativa rastreável. |
| R09 | Comparador | Alternar A/B, lado a lado e sobreposição com zoom sincronizado, mesma câmera para duas versões. Na primeira criação, identificar “Conceito 2D” e “Modelo 3D” e evitar falsa sobreposição entre perspectivas distintas. Aprovar, rejeitar ou pedir alteração com comentário e região. Mostrar versão exata e pendências. |
| R10 | Biblioteca | Histórico imutável, abrir pasta do resultado, restaurar versão aprovada, exportar cópia local com fonte .blend, GLB, renders, conceito se aplicável, licença/origem informada, critérios, relatório e manifesto de hashes. Falha de cópia mantém versão aprovada com exportação pendente. Nunca sobrescrever originais. |
| R11 | Conectores | Detectar e testar Blender, ComfyUI e Ollama separadamente. Mostrar versão observada, capacidade, modelo, último teste e solução de falha. Permitir selecionar executável, modelo e conector por projeto. Sem servidor, oferecer importação, esboço identificado e edição existente. Indicar claramente qual integração falta. |
| R12 | Resiliência | Cancelar, repetir, recuperar depois de queda, proteger arquivos e permitir revalidação. Diário local com etapa, duração, consumo se informado, erros, tentativas, tempo ativo do piloto e exportação CSV. Sem telemetria remota. |

## Transições que controlam a interface

- **Conceito** · rascunho → na fila → gerando → opções disponíveis → aprovado. Cancelamento e erro preservam opções válidas. Alterar prompt, paleta, medidas ou anotação cria nova revisão. Até aprová-la, a anterior permanece ativa.
- **Trabalho** · aguardando informação → pronto → executando → validando → em revisão → aprovado ou rejeitado. Também pode estar bloqueado, cancelado, interrompido ou reprovado pelo QA. Só `qa.pass` completo libera revisão para aprovação. Um aviso precisa estar visível e ser reconhecido pelo diretor. Um teste obrigatório inconclusivo bloqueia.
- **Correção** · erro técnico transitório permite nova execução com a mesma intenção. Alteração criativa gera nova revisão. Correção de escala ou âncora é recalculada da base, nunca da candidata defeituosa. No máximo duas tentativas automáticas de correção por intenção, com motivo distinto e histórico. Depois, pedir decisão. O teste negativo deve ser inspecionável antes da correção.
- **Concorrência** · uma revisão depende de uma base, um conceito quando aplicável e um conjunto de regras. Ao trocar uma dessas entradas, marcar pendentes anteriores como desatualizadas. Resultados atrasados permanecem no histórico. Só promover se a revisão exibida ainda for a atual. Aprovação dupla é idempotente. Restaurar aponta para outra versão aprovada e cria evento, preservando o histórico.
- **Entrega** · aprovar torna a versão atual da biblioteca. Exportar é uma ação local separada. Nenhum botão publica ou altera o repositório do jogo.

## Contrato visual

Tomar o protótipo aprovado como referência visual fiel. Portar tokens, hierarquia, Inter local com OFL, navegação lateral, ícones, espaçamentos, contraste e estados. Reutilizar a linguagem visual de `areas.js` para Arte. No mapa compacto, inserir Arte entre Gestor e Modelagem sem esconder QA, com filtro por asset. Indicadores derivam da fila real. Em telas estreitas, trocar o grafo pela lista se necessário e abrir o detalhe em coluna única. Evitar scroll horizontal do shell e composer cobrindo ações. Todo controle visível deve funcionar ou ter indisponibilidade explicada. Sem botões de falha simulada na build de uso.

Alvos de inspeção em pixels CSS · 1440×900, 1280×720, 1024×768 e 390×844 na prévia web. Verificar escala do Windows, zoom 125%, foco, contraste, leitores de tela, movimento reduzido, Esc, estados vazios e mensagens longas. Feedback por texto além da cor.

## Limites explícitos

P1 inclui voz com permissão, nível, tempo, cancelar, parar, ouvir, excluir e anexar, com transcrição apenas se houver serviço configurado. Inclui também provedor remoto opcional autorizado, novos modelos paramétricos e visualizador GLB interativo. Manter a gravação demonstrada nos HTMLs como referência. Não oferecer microfone inerte.

O catálogo de 14 áreas, marketplace, multiplayer, automação de engine, rig, animação, simulação de roupa, distribuição e reconstrução universal de malhas por uma foto pertencem a versões futuras. A primeira criação exige uma família de prop íntegra e editável. Pedidos incompatíveis continuam aceitos pela Arte, com indicação franca do limite em Modelagem.
