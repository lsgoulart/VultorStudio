# Critérios de aceite • roteiro de auditoria

Registrar cada ID em `reports/MORNING.md` com um estado entre PASSOU, FALHOU, BLOQUEADO ou NÃO EXECUTADO. Cada PASSOU exige evidência nova da build ou do teste correspondente em `reports/runs/<id>/`. Guardar comandos, versão, horário, saída relevante e caminho relativo. Rodar testes de mutação somente em projetos de teste. Guardar hashes SHA-256 das entradas e saídas usadas.

O resultado **MVP verificado** exige todos os IDs abaixo aprovados. Qualquer falha ou bloqueio deixa a entrega parcial, com os fluxos disponíveis descritos. Testes em bridge simulada, arquivos de evidência do kit ou esboço sem IA não substituem integração real. A decisão de viabilidade comercial e a avaliação criativa do piloto permanecem com Léo.

## Interface e direção · R01–R04, R11

| ID | Estímulo e resultado observável |
|---|---|
| U01 | Criar Gnome Wars e Vesper, inclusive em caminho com espaços e acentos. Reiniciar e abrir cada projeto no mapa. A tarefa de um nunca aparece no outro. Clicar no bloqueio leva à decisão correta. Listar os mesmos estados sem o grafo. |
| U02 | Anexar dois arquivos homônimos, remover um, inserir @Iris e @Atlas pelo teclado, salvar rascunho e reabrir. Enviar uma vez. Só o Gestor responde. Input multiline e erro de arquivo grande preservam o rascunho. |
| U03 | Pedir “reduza em 10%” e “deixe em 90%”. Obter 0,90 nos dois casos. Com dois objetos candidatos, pedir qual antes de agir. Testar Ollama real com schema, modelo ausente, resposta inválida e instrução maliciosa em anexo. Apenas o plano validado pode disparar trabalho. |
| U04 | Capturar as seis rotas originais e equivalentes mais Arte nas larguras da SPEC. Conferir identidade visual, contraste, texto longo, zoom, foco, navegação apenas pelo teclado, nenhuma ação essencial oculta e nenhum estado fictício no projeto real. |

## Direção de Arte · R05–R06, R11

| ID | Estímulo e resultado observável |
|---|---|
| G01 | Provar contrato do adaptador Rust com servidor controlado. Injetar checkpoint ausente, 4xx, ausência de histórico, PNG truncado, erro em uma de duas variantes, tempo excedido e cancelamento. Impedir duplicação e preservar a variante íntegra. |
| G02 | Pelo app, enviar prompt ao ComfyUI real com checkpoint compatível. Gerar duas imagens decodificáveis, distintas, com seeds diferentes. Gravar IDs, parâmetros e hashes. Verificar conteúdo visual, ampliar, comparar, selecionar e reabrir offline. Um PNG de teste não satisfaz este ID. |
| G03 | Marcar pontos com zoom e deslocamento, escolher amostras e altura. Persistir e reabrir sem deslocar pontos além de 1 px da imagem original. Aprovar uma alternativa. O conceito, os valores e o hash recebidos por Atlas têm de coincidir. Imagem substituída bloqueia o job. |
| G04 | Nova variante preserva a anterior. Aprovar uma nova referência enquanto a anterior processa impede promover o resultado obsoleto. Desligar o serviço deixa importação e esboço explicitamente identificados disponíveis. |

## Criação · R06–R08

| ID | Estímulo e resultado observável |
|---|---|
| M01 | Uma imagem aprovada em G02 deve chegar à base 3D, às vistas e à ficha de exportação. Remover a aprovação ou o hash bloqueia a criação. Abrir o .blend e identificar partes editáveis. Verificar que não se trata de uma imagem aplicada a um plano. |
| M02 | Com a ficha sintética, medir altura 160 ± 1 mm e vão 102 ± 2 mm. Mudar abertura para 114,24 ± 2 mm e couro para #255EA2, mantendo a altura. Conferir geometria avaliada, shader com erro sRGB por canal ≤ 2/255 e renders correspondentes. |
| M03 | Estilingue com no máximo 5.000 triângulos e 5 slots, coordenadas finitas, faces válidas, UV não colapsada, sem faces degeneradas, duplicação coplanar ou bordas abertas não declaradas. Relatar inspeção de junções, densidade e limitações. Inspecionar em cinza e material, frente, lado e ¾. |
| M04 | Reimportar GLB isolado. Verificar eixos, componentes, cores, dimensões dentro de 0,1 mm da cópia avaliada e ausência de referências externas. Corromper GLB de teste deve produzir falha. Pedido de personagem complexo recebe limite de capacidade, nunca um estilingue renomeado. |

## Edição e verificação independente · R07–R08

| ID | Estímulo e resultado observável |
|---|---|
| B01 | Recriar a cena de referência. A base de 160 mm vai a 144 mm nominais. Aceitar razão entre 0,89 e 0,91 inclusive, deslocamento físico ≤ 2 mm e erro máximo por ponto ≤ 2 mm. A fonte continua com o hash original. |
| B02 | Aplicar 8 mm de deslocamento após escala correta. Outro processo aponta escala aprovada, apoio reprovado, erro medido e limite. A aprovação falha tanto via tela quanto por comando direto. Corrigir da base retorna a 144 mm em nova tentativa. |
| B03 | Usar outro prop rígido com origem afastada da pega e âncora em posição mundial diferente de zero, inclusive com rotação. Verificar ponto físico, gabarito de mão e câmera. Ensaiar fator 1,10 e testar fronteiras 2,00 e 2,01 mm por unidade em teste numérico. |
| B04 | Individualmente adulterar material, posição do personagem de teste, câmera, luz, UV e vértices com bounding box igual. Cada violação deve aparecer no laudo e bloquear promoção. Trocar o arquivo de saída depois do QA também bloqueia. |
| B05 | Interromper o worker, remover laudo, duplicar regra, omitir teste obrigatório e fornecer saída inválida. Todos permanecem bloqueados. Testar importação de peça fundida ou deformada fora do escopo. Cópia original fica intacta. |

## Decisões e segurança · R08–R12

| ID | Estímulo e resultado observável |
|---|---|
| D01 | Alternar antes/depois sem mudar zoom, enquadramento ou exposição. Registrar ajuste por região, rejeitar e aprovar uma nova tentativa. Duplo clique não duplica decisão. Reabrir e conferir também mapa e biblioteca. |
| D02 | Concorrer duas decisões com a mesma revisão esperada. Só uma promoção válida. Restaurar a versão aprovada anterior sem apagar as demais. Tentativa de outro projeto não tem efeito. |
| D03 | Exportar para pasta nova, verificar hashes, reabrir fonte e GLB fora do app. Simular disco indisponível. Biblioteca mantém a versão e permite repetir só a cópia. |
| D04 | Matar app em três pontos do projeto descartável, durante render, após gravação antes da promoção e com imagem em fila. Recuperar sem repetir efeitos remotos nem perder a base. Cancelar deixa sessões externas intactas. |
| S01 | Rejeitar traversal, UNC, links para fora, URL arbitrária, input sobredimensionado e instrução de shell em nome de objeto. Testar caminhos com apóstrofo e caracteres Unicode legais. |
| S02 | Examinar capabilities, CSP, logs e bundle. Não deve haver segredo, caminho de desenvolvimento obrigatório, dependência de arquivo fora da instalação ou modo fake acessível na build. |
| S03 | Rodar lint, tipos, testes Vue, Rust, contratos, E2E e build final com lockfiles. Registrar contagem, falhas e skips. Teste obrigatório ignorado mantém pendência. |
| S04 | Em Windows 11 abrir binário empacotado sem servidor Vite, verificar recursos, executar A e B do início ao fim, reiniciar e exportar. Registrar captura, log, versão e SHA-256 da build. Relatar separadamente se a validação foi manual ou automatizada. |
| P01 | Exportar registro local de seis sessões sintéticas com rótulo de teste. Conferir fórmula e pares conforme docs/PILOT.md. Não publicar conclusão de eficácia com dados sintéticos. |

## Procedimento curto de revisão do diretor

1. Criar o exemplo e pedir a redução de 10%. Conferir valores, vistas e julgamento da empunhadura.
2. Pedir uma revisão e confirmar que a base continua intacta. Aprovar e reabrir.
3. Em Arte, gerar referência, marcar medidas e enviar a Atlas. Acompanhar a peça no mapa e revisar a relação entre desenho e objeto.
4. Exportar uma cópia e abrir no Blender. Anotar onde ainda foi necessário intervir.
