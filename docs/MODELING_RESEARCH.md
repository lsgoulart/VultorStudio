# Departamento de Modelagem 3D • pesquisa aplicada e manual de produção

**Decisão para o piloto.** A maior incerteza de Léo é qualidade artística previsível sob direção. Uma imagem bonita não especifica profundidade, verso, escala física ou deformação. Para isolar essa incerteza, o primeiro modelo deve ter estrutura editável, proporções derivadas de marcações, material reconhecível e uma referência fixa de escala. A criação começa por um estilingue. A edição aceita outros adereços rígidos separáveis. A mesma ficha técnica orienta fluxos mais complexos no futuro.

As referências entre parênteses remetem ao [catálogo de fontes](SOURCES.md). Os relatos de artistas descrevem decisões de produção. Manuais de ferramentas definem operações e limitações técnicas. Guias de mobile ajudam a pensar em custo relativo, sem impor limites de celular ao desktop. Esta pesquisa é uma síntese para implementação e exige confirmação na versão local.

## 0 · Condição para iniciar a Modelagem

Antes de escrever o executor de produção, o responsável deve produzir `reports/MODELING_DECISIONS.md`. Ler ao menos model0, model1, art0, art1, more3, bpy6, bpy8, pbr1 e pbr5 nas fontes disponíveis. Pesquisar diferenças da API local de Blender, abrir o exemplo e comparar um objeto na câmera de jogo e em close. Registrar versão, endereço, princípio, decisão adotada, limitação e teste. Sem acesso externo, usar esta síntese e a introspecção local, indicar as lacunas e revisar as fontes assim que possível. Esta revisão precede a implementação, sem aguardar aprovação humana.

| Caminho avaliado | Onde oferece controle | Risco e escolha |
|---|---|---|
| Paramétrico com curvas, perfis e malhas | Props com estrutura recorrente, escala, variações e encaixe | Cobertura limitada. Primeiro caminho para estilingue. Manter receita reproduzível e fonte editável. |
| Edição de asset existente | Preserva identidade, UV e materiais quando só o transform muda | Requer alvo isolado e apoio definido. Segundo caminho obrigatório. |
| Subdivision ou escultura, retopo e bake | Heróis vistos de perto, ornamentos, desgaste, tecido | Demanda revisão e um baixo polígono verificável. Aplicar seletivamente quando a câmera justificar. |
| Imagem para 3D por modelo generativo | Exploração e bloqueio de formas pouco definidas | Partes ocultas inventadas, escala e topologia incertas. Importar como rascunho futuro, reconstruir e validar antes de promover. |
| Kit modular já licenciado | Ambientes e famílias recorrentes | Testar grade, junções, densidade, variação, compatibilidade de estilo e proveniência. |

## 1 · Como a equipe trabalha

Atlas coordena funções especializadas. Elas podem ser regras e módulos do mesmo processo. Não é preciso manter vários modelos carregados. Vega possui critérios e implementação de verificação próprios.

| Responsabilidade | Decisão e saída verificável |
|---|---|
| Direção e leitura de conceito | Iris fixa a vista principal, referências auxiliares, medidas conhecidas, suposições e elementos proibidos. Conflito entre vistas volta ao Gestor. |
| Blockout | Atlas testa proporções, eixo de função, massa negativa, escala e ponto de contato com volumes simples. Entrega silhueta plana e render cinza. |
| Forma final | Especialista em props escolhe perfil, raios, junções e subdivisão. Salva construção editável e malha avaliada. |
| Topologia e orçamento | Artista técnico remove duplicação acidental, distribui geometria por curvatura e mede custo depois da triangulação e exportação. |
| UV e superfície | Especialista em materiais separa superfícies, verifica UV, mapas e comportamento sob duas luzes. |
| Integração | Técnico de exportação valida nomes, eixo, unidade, pivô, referências, colisão quando exigida e reimportação. |
| Revisão | Vega compara fontes e saídas, registra limites e falhas. O diretor avalia identidade, intenção e apelo na câmera do jogo. |

## 2 · Da imagem ao volume

As práticas descritas em [props de jogo](https://80.lv/articles/guide-game-ready-props-in-zbrush-substance-toolbag-001agt-002mrs-004adk), model1, [conceito 2D para objeto](https://80.lv/articles/creating-a-3d-vintage-bottle-from-a-2d-concept) e art1 convergem na utilidade de resolver escala e massas cedo. Use este procedimento.

1. Separe identidade de acabamento. Para Bram, preserve o Y amplo, a pega de couro, a leitura da bolsa e o ponto de cor. Exclua letras e decoração solta. Registre o objeto em mm, a câmera de uso e uma medida de verdade física. Uma imagem em perspectiva não permite obter milímetros sem escala.
2. Use uma vista frontal aprovada para proporção. O usuário marca topo, base, dois centros das pontas, bifurcação e centro da pega em coordenadas normalizadas. Converta X e Y em pixels antes de medir distâncias. Corrija o eixo vertical. Defina a origem local no apoio. Se a vista for ¾ ou oblíqua, peça correção dos valores ou uma frente. Nunca invente um verso como fato observado.
3. Monte massas primárias em cinza. Posicione a mão de referência ou gabarito, verifique espaço para dedos e percurso das tiras. Verifique em preto sólido no fundo claro e no fundo escuro. Compare na escala em pixels de jogo, inclusive miniatura. Exporte folha frontal, lateral e ¾ sem profundidade de campo e vista de contexto se existir.
4. Aproveite as massas grandes para estabelecer o estilo. Adicione secundárias que reforcem uso ou identidade. Limite terciárias àquelas que mudam leitura em tela. No RTS, alargue a separação visual e simplifique ruído. No broche de Konrad em terceira pessoa, examine bordas, fecho, relevo e contato com tecido em close.
5. Diferencie **correção física** de **compensação visual**. Se a peça precisa ler maior à distância, teste uma variante e exponha a mudança. Não altere a câmera da candidata para aparentar ganho.

## 3 · Receita implementável do estilingue

O exemplo em `reference/blender/` calibra a via de ajuste. A receita de produção precisa receber `examples/handoff.json` ou dados equivalentes, sem dimensões globais fixas. As marcações do exemplo são sintéticas. Crie o mesmo fluxo de marcação para qualquer imagem autorizada.

- Trabalhe com Z para cima, X horizontal e Y de profundidade no Blender. Calcule mm/px = altura_mm / (base_y_px − topo_y_px). Para cada ponto, calcule X = (x − pega_x) × mm/px e Z = (pega_y − y) × mm/px com coordenadas em pixels. Exija topo acima da bifurcação, bifurcação acima da pega, pega acima da base, ponta esquerda à esquerda da direita e vão praticável. Raios das extremidades contam na caixa final. Compense a espessura e confira a altura **avaliada**.
- Modele cabo afunilado por anéis ao longo do eixo. Gere dois braços suaves com curvas e raios por seção. Use referencial transportado ao longo da curva, com eixo auxiliar que não seja paralelo à tangente. Remova amostras de distância zero. Evite torções e auto-interseções. Mantenha continuidade convincente na junção da madeira, por malha compartilhada, ponte de loops ou união limpa inspecionada. Componentes montados podem ser ilhas fechadas distintas. Faces coplanares duplicadas ou aberturas acidentais reprovam.
- Faixas acompanham o perfil da pega, com afastamento suficiente para não cintilar. Apoios metálicos e gema têm chanfro discreto. Tiras saem das duas pontas e encontram uma bolsa curvada com espessura. Distinga explicitamente objetos rígidos, elástico e bolsa. O piloto produz pose estática. Preserve cada parte no fonte sob uma raiz comum. Gere cópia avaliada, triangulada e com materiais consolidados para entrega.
- Parâmetros iniciais para h = 160 mm · raio da pega 9 mm, profundidade da bolsa 7 mm, 12–20 segmentos por seção conforme projeção. Sem indicação de profundidade, mostrar esses valores como estimados e editáveis. Armazenar cores sRGB escolhidas e converter para linear no shader. Ajustar brilho por material, sem inferir metalicidade da luminosidade.
- Ensaiar com duas fichas. Duplicar a primeira e abrir o vão em 12%, trocar couro marrom por azul e manter 160 mm. Medir vão nos centros das pontas identificados, verificar parâmetros do shader e render. Aceitar erro de vão até 2 mm e diferença de cor base até 2/255 por canal após conversão a sRGB. Detectar receita que simplesmente copia a mesma malha ou imagem. A visibilidade do detalhe é julgamento humano.

## 4 · Técnicas por família

| Família | Prática indicada | Erro que a revisão deve capturar |
|---|---|---|
| Rígido, ferramenta ou arma cenográfica | Construção por perfis, booleanas limpas, chanfros de largura coerente, normais deliberadas. Retopo de áreas problemáticas. Testar pega, articulação e silhueta lateral. | Chanfro que some, shading ondulado, escala falsa, pivô deslocado. model7, art3. |
| Orgânico ou personagem | Esculpir massas anatômicas, marcos e planos. Retopo manual guiada por loops de olhos, boca, ombros, cotovelo e joelho. Testar poses extremas, pesos e expressão antes da textura final. | Remesh uniforme em dobra pode colapsar volume. Triângulos e polos fora da linha crítica. more3, art2, art8. |
| Tecido modular | Definir corpo e pose de referência. Separar molde, simulação, espessura de visualização e malha final. Registrar costuras, folga, caimento, variantes de sobreposição e colisão. Projetar dobras finas no bake. | Testar movimento e interseções em poses, sem prometer ajuste com um único quadro. Para Konrad, registrar qual prancha governa cada divergência. |
| Cenário modular | Kit com passos de grade, origem consistente, snap e escala humana. Separar peças únicas de repetidas. Avaliar trim sheets, UV repetível e atlas. | Testar corredor montado, canto, fresta, repetição aparente e custo por instância. art5, model2. |
| Prop estilizado | Variar grossura e ritmo, simplificar silhueta, testar valores sem cor e gradientes pintados por planos. | Evitar grunge uniforme e luz pintada incompatível com iluminação dinâmica. art1, art6. |

As últimas três linhas ampliam o conhecimento da equipe. A automação obrigatória é restrita às operações de props previstas na SPEC.

## 5 · Topologia e desempenho

- Trabalhe no fonte com fluxos de arestas que sirvam à forma. Quads ajudam a editar, subdividir e deformar. Triângulos controlados são válidos em áreas rígidas. Inspecione diagonais de n-gons e fixe a triangulação da cópia de entrega antes do bake para reproduzi-la no destino. Medir triângulos, vértices exportados, slots e texturas. Cortes UV e normais descontínuas podem multiplicar vértices no arquivo final (bpy8, model2).
- Calcule sobre a malha avaliada com transformações reais. Verifique coordenadas finitas, áreas praticamente nulas, índices, normais orientadas, bordas abertas por intenção, duplicatas, ilhas soltas e interseções críticas. Faça diagnóstico em cópia descartável. [Mesh.validate](https://docs.blender.org/api/current/bpy.types.Mesh.html) pode corrigir a própria malha e mascarar o defeito. Confirmar com leitura independente antes de qualquer reparo.
- Em malha rígida detalhada, compare reduzir loops em faces planas com projeção de detalhes finos para normal. Use LODs quando o perfil indicar ganho e valide a troca em movimento, silhouette e custo de material. Não reduzir percentuais cegamente nem aplicar decimate em articulações sem prova. Para o exemplo local, teto de 5.000 triângulos e 5 slots em LOD0. Definir orçamento próprio antes de tratar outro objeto. Não confundir esse teto com desempenho medido no jogo.
- Para ajuste simples de escala, preserve a conectividade, ordem de vértices, UV, materiais, coleções, pose e participantes externos. Se o pipeline exigir transformação congelada, faça na cópia de exportação e teste o resultado em espaço de mundo. Não aplique transformações a rigs ou hierarquias importadas por conveniência.

## 6 · UV, bake, materiais e cor

1. Cortar em partes escondidas, mudanças de plano e regiões de menor distorção. Para normal tangente convencional, separar UV em bordas duras e dar margem a ambos os lados. Uma costura UV não exige sempre borda dura. Validar com checker e luz rasante. Verificar orientação, sobreposição intencional, área zero, estiramento e escala física. Uniformizar densidade por importância antes de empacotar (bpy5, more6, model4).
2. Medir px/m = resolução_lado × √(área_UV / área_m²) para mapa quadrado e ilhas únicas. Registrar exceções de prioridade. Se o alvo é manter 2 px em mip 3, começar com 16 px no nível base e medir bleeding no destino. Não confundir dilatação do conteúdo com distância entre ilhas. Em UV compartilhada, separar peças espelhadas durante bake se interferirem.
3. Para alto → baixo, conferir alinhamento, pares nomeados, projeção por grupo e cage sem cruzamento. Fazer bake teste pequeno, ajustar distância dianteira e traseira para evitar captar o vizinho. Normal tangente, AO, curvatura, ID e espessura só quando necessários. Inspecionar vazamentos, quinas, bandas, simetria e fundo antes de produzir mapas finais. O [manual Cycles](https://docs.blender.org/manual/en/latest/render/cycles/baking.html) e os controles Adobe (pbr0, pbr1) documentam alternativas. O piloto de cores sólidas pode registrar “bake dispensado” com justificativa.
4. Fixar triangulação e base tangente entre baker e visualizador. Conferir a convenção Y com relevo conhecido antes de inverter o canal verde. Base color e emissivo com transformação de cor apropriada. Normal, roughness, metallic e AO como dados lineares. Para glTF, roughness em G e metallic em B, com AO opcional em R referenciado como oclusão. Madeira e couro são dielétricos. Separar latão exposto de pintura ou sujeira. Checar aparência em luz neutra, rasante e de uso (pbr8, bpy8).
5. Para a nova receita exigir UV válida, finita e não colapsada, verificar área e distorção por ilha. Sobreposição de ilhas, densidade e padding precisam de laudo antes de declarar uma malha pronta para texturização. No ajuste legado manter UV original, registrar defeitos anteriores e evitar afirmar que foram corrigidos.

## 7 · Entrega, diagnóstico e revisão

Reimportar o GLB em cena limpa e conferir caixa em mundo, orientação, triângulos, componentes, materiais e ausência de dependências externas. Validar estrutura também com Khronos glTF Validator se disponível (pbr7). Reimportação no próprio Blender e validação de formato são verificações diferentes. Nenhuma comprova desempenho em engine. Para integração futura Unreal via FBX, seguir pbr5 e art8 sobre unidades, pivô, triangulação, colisões por malha, sockets, LODs e esqueleto. Não transferir convenções FBX cegamente ao GLB.

| Sintoma | Investigar primeiro | Correção e evidência |
|---|---|---|
| Escala certa, objeto flutua | Origem local, pai, pose, unidade e apoio | Recalcular matriz em mundo sobre a base e medir ponto físico e âncora. |
| Detalhe preto ou invisível | Faces degeneradas, tangente paralela, winding | Refazer seção local e verificar área e normais sob luz rasante. |
| Linha no bake | UV em borda dura, cage, tangentes, padding | Isolar par, revisar projeção, comparar normal em luz móvel. |
| Cor diferente na engine | Espaço de cor, canal e iluminação | Conferir amostras lineares e importação em visualizador independente. |
| Aprovado em close, ilegível no jogo | Tamanho em tela e contraste de massas | Refazer blockout ou material em nova versão e repetir teste em miniatura. |
| Modelagem diverge do desenho | Hash da referência, marcações e perspectiva | Expor sobreposição frontal registrada e medidas. Voltar à Arte se houver ambiguidade. |

**Revisão criativa humana** · avaliar em escala real de tela a silhueta, estilo, proporção, material, pega, leitura e coerência com referências. Dar 0 (falha), 1 (revisão) ou 2 (adequado) por item, anotar a região e o motivo. A nota orienta o pedido de ajuste. O QA geométrico não concede mérito estético.
