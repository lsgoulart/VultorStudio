# MODELING_DECISIONS • revisão antes do executor de produção

Exigida por `docs/MODELING_RESEARCH.md` §0. Consulta em 22/12/2026. Cada fonte foi lida por busca direta nesta sessão. O que não pôde ser lido está marcado como **lacuna** e não foi preenchido de memória.

## 1. Fontes consultadas

| ID | Endereço | Versão / data | Leitura |
|---|---|---|---|
| model0 | https://80.lv/articles/guide-game-ready-props-in-zbrush-substance-toolbag-001agt-002mrs-004adk | A. Bouhedda, 04/03/2019 | lida |
| model1 | https://80.lv/articles/001agt-props-for-games-sculpting-retopology-lods | D. Nollen, 17/12/2019 | lida |
| art0 | https://80.lv/articles/creating-a-3d-vintage-bottle-from-a-2d-concept | V. Kalangi, 15/09/2021 | lida |
| art1 | https://80.lv/articles/advice-for-stylized-3d-art-production | M. Myrvold, 14/08/2018 | lida |
| pbr1 | https://experienceleague.adobe.com/en/docs/substance-3d-painter/using/baking/mesh-map-settings | Substance 3D Painter, sem versão na página | lida (texto truncado) |
| pbr5 | https://dev.epicgames.com/documentation/unreal-engine/fbx-static-mesh-pipeline-in-unreal-engine | Unreal Engine 5.9 | lida |
| more3 | https://docs.blender.org/manual/en/4.5/modeling/meshes/retopology.html | Blender 4.5 | **lacuna · HTTP 403** |
| bpy6 | https://docs.blender.org/manual/en/latest/render/cycles/baking.html | Blender 5.2 | **lacuna · HTTP 403** |
| bpy8 | https://docs.blender.org/manual/en/latest/addons/scene_gltf2.html | Blender 5.2 | **lacuna · HTTP 403** |
| local | Introspecção do Blender instalado | 5.2.1 LTS, hash 9e2066aef7ef, Python 3.13.13 | executada · `reports/runs/20261222-a/modeling/blender-5.2.1-introspect.json` |

As três páginas do manual do Blender recusam busca automatizada (403). Bake e remesh não são usados pelo piloto, então a lacuna não altera a receita. Para o glTF a lacuna foi coberta pela introspecção do operador local, que é a fonte mais fiel da versão instalada. Revisar as três páginas em navegador quando possível.

## 2. Decisões

| # | Princípio (fonte) | Decisão adotada | Limitação | Teste |
|---|---|---|---|---|
| MD-01 | Bloquear com formas simples antes do detalhe (model0, art0). | O corpo em Y é **um** volume primário: esqueleto de vértices → modificador Skin com raio por vértice → Subdivision. Faixas, anéis, gema, tiras e bolsa são ilhas fechadas separadas. Sem ruído terciário. | Cobre só a família estilingue. | Render cinza e silhueta nas vistas frente, lado e ¾. M03. |
| MD-02 | Blockout no tamanho da engine com referência humana (model1, art0). | A ficha traz `heightMm` como verdade física. Origem local no apoio (centro da pega). A cena de exemplo inclui gabarito de mão. | Sem malha de Bram: o encaixe na mão real não é verificado. | Altura avaliada 160 ± 1 mm. Âncora medida como ponto de referência. M02, B03. |
| MD-03 | Definir o orçamento antes da topologia; gastar geometria na silhueta (model1: “budget of 1000 triangles”, “at least 800 triangles just to form your silhouette”; redução de 25–30% por LOD). | Teto do kit: 5.000 triângulos e 5 slots em LOD0. Seções de 16 lados no corpo, menos nas tiras. Contagem feita depois da triangulação e no GLB reimportado. Sem LODs no piloto. | O teto não mede desempenho em jogo. | M03 conta triângulos e slots na cópia avaliada e no GLB. |
| MD-04 | Densidade de texel compartilhada (model1: ~512 px/m em terceira pessoa, 128–256 px/m em câmera de cima, ~1024 px/m em primeira pessoa). | O piloto usa cores sólidas. A UV é gerada válida para texturização futura. Densidade relatada, não imposta. | Sobreposição e padding não são otimizados. | UV presente, finita e não colapsada. Laudo com px/m estimado para mapa de 512. |
| MD-05 | A referência plana orienta proporção; conferir silhuetas em vários ângulos (art0). O artigo **não** descreve como verso e profundidade foram definidos. | A vista frontal dá X e Z pelas marcações. Profundidade (raio da pega, bolsa) entra como **estimada** e editável. O verso nunca é apresentado como observado. | Vista ¾ ou oblíqua exige correção manual ou nova frente. | Ficha registra a origem de cada valor. Comparador só sobrepõe a frente registrada. |
| MD-06 | Malha cinza → cores chapadas → luz; baixa poligonagem direta, sem high-poly nem bake (art1). Exagero e apelo são julgamento humano. | Cores PBR sólidas a partir das amostras sRGB, convertidas para linear no shader. Bake **dispensado**: não há high-poly e as cores são uniformes. | QA geométrico não mede apelo. | Erro de cor ≤ 2/255 por canal. Nota humana 0/1/2 na revisão. |
| MD-07 | Remesh automático (more3, **lacuna**). | Não usar remesh na entrega. A topologia nasce da construção (Skin e varreduras explícitas). | Ressalvas do manual não confirmadas nesta sessão. | M03: sem bordas abertas, sem faces degeneradas, sem duplicatas coplanares. |
| MD-08 | Mapas derivados: ID, AO, curvatura, posição, espessura, altura, bent normals; dilatação, cage e casamento por nome (pbr1). Bake Cycles (bpy6, **lacuna**). | Registrar “bake dispensado” no laudo de criação. | Sem normal map. Detalhe fino fica para versão futura. | Laudo traz a justificativa. |
| MD-09 | glTF (bpy8, **lacuna** coberta por introspecção local). | `export_scene.gltf` com `export_format='GLB'`, `use_selection=True`, `export_yup=True`, `export_apply=True`, `export_animations=False`, `export_cameras=False`, `export_lights=False`, `export_extras=False`, `export_materials='EXPORT'`, `export_texcoords=True`, `export_normals=True`, `export_tangents=False`, `export_skins=False`, `export_morph=False`, Draco e meshopt desligados. | Reimportar no Blender e validar formato são verificações diferentes. Khronos glTF Validator não está instalado. | M04: reimportar GLB isolado, medir caixa em 0,1 mm, contar componentes e cores. O Rust lê o cabeçalho e o JSON do GLB e recusa `uri` externa. |
| MD-10 | FBX para Unreal 5.9 (pbr5): pivô na origem, malha triangulada à mão, colisão `UBX_/UCP_/USP_/UCX_` + nome + `_00`, sockets `SOCKET_`, LODs alinhados, FBX 2020.2, só Color e Normal conectados. | Fora do escopo. A cópia de entrega já fixa a triangulação e o pivô no apoio. | Nenhum FBX é gerado. | — |

## 3. Diferenças da API local (Blender 5.2.1)

| Observação | Consequência no worker |
|---|---|
| `Material.use_nodes` emite aviso de remoção no 6.0. | Não depender do atributo. Localizar o Principled por `node.type == 'BSDF_PRINCIPLED'`. |
| Entradas do Principled: `Base Color`, `Metallic`, `Roughness`, `IOR`, `Alpha`, … `Emission Color`, `Emission Strength`. | Ler e gravar por nome de entrada, com falha explícita se faltar. |
| Engine padrão `BLENDER_EEVEE`. Cycles é registrado dinamicamente e funcionou no smoke do kit. | Renders em Cycles CPU com poucas amostras. Sem exigir GPU. |
| Transformação de vista padrão `AgX`. | Renders de comparação de cor e a frente registrada usam `Standard`. Cenas do usuário mantêm a própria configuração. |
| Unidade padrão `METRIC`, `scale_length = 1.0`. | mm = 1000 × `scale_length` × unidade Blender. Exigir unidade declarada quando ausente. |
| Esqueleto em Y com Skin + Subdivision nível 2: 848 quads, 1.696 triângulos, 0 bordas abertas, 0 arestas não-manifold. | Junção da madeira por malha compartilhada, fechada. Altura final calibrada por medição da malha avaliada. |
| `Mesh.validate` existe e pode alterar a malha. | Não usar para diagnóstico. QA lê em cópia e não repara. |
| Operador glTF: opções listadas no JSON de introspecção. | Ver MD-09. |

## 4. Exemplo na câmera de jogo e em close

Evidência em `reports/runs/20261222-a/blender-create-2/`, com 48 de 48 cenários aprovados. A pasta `blender-create/` é a execução anterior, de antes de duas correções no construtor, e não vale como evidência. A pasta `modeling/` do mesmo run guarda só a introspecção. São as fichas A e B do exemplo, construídas por `build_slingshot.py`, medidas por `qa_create.py` e renderizadas por `render.py` em Cycles CPU, 48 amostras, câmera ortográfica. Reproduzir com `node scripts/blender-selftest-create.mjs <pasta nova>` a partir de `app/`. As imagens de A ficam em `render_A/out/` e as de B em `render_B/out/`.

| Vista | Arquivo | Escala | O que se lê |
|---|---|---|---|
| Câmera de jogo, isométrica de cima | `view_game_iso.png` | 64 px, 3,59 mm/px | Peça em 28×44 px (A) e 30×45 px (B). O Y e a pega escura leem de imediato. A gema vira 4 px verdes. Tiras e amarrações somam 38 px claros (A), com cerca de 1 px de espessura. Os anéis de metal não se separam da madeira. |
| Miniatura ¾ | `view_mini.png` | 64 px, 3,20 mm/px | Peça em 34×52 px (A) e 38×52 px (B). Gema com 8 px. A bolsa lê como um bloco entre os braços. |
| ¾ cinza e com material | `view_three_quarter_clay.png`, `view_three_quarter_material.png` | 512 px, 0,40 mm/px | Corpo como um volume contínuo. Anéis, faixas, amarrações, tiras, bolsa e gema como ilhas separadas. |
| Close da bifurcação | `view_close_fork.png` | 512 px, 0,16 mm/px | Junção sem vinco. Facetas da gema, engaste e anel superior nítidos. |
| Close da ponta | `view_close_tip.png` | 512 px, 0,18 mm/px | Amarração em três voltas. A tira sai por baixo dela e entra na borda da bolsa. |

Medições do laudo que sustentam o close (`qa_A/out/report.json`, `qa_B/out/report.json`): num raio de 22,5 mm em torno da bifurcação há 416 triângulos em A e 446 em B, zero borda aberta, diedro máximo de 37,0° em A e 36,0° em B. A madeira é uma ilha única e fechada nas duas fichas.

Observações:

- **A contra B na escala de jogo.** A cor do couro é a diferença que sobrevive: 120 px azuis em B contra 1 em A na isométrica. Os 12,24 mm a mais de vão viram 2 px de largura. O vão se confere na frente registrada, não na miniatura.
- **Detalhe que a câmera de jogo não mostra.** Facetas da gema, perfil dos anéis e voltas do couro só aparecem em close. Na escala de jogo sobram a silhueta em Y e três manchas de cor: pega, tiras e gema.
- **Limites em close.** Cores chapadas, sem veio de madeira. A faixa de couro são cinco anéis inclinados, não uma tira contínua. A tira encosta na bolsa por interpenetração, sem ilhós nem costura. Ilhas fechadas se interpenetram por construção e isso não é medido.
- **Corpo com 8 lados.** Pega fina, vão muito largo ou peça alta com raio pequeno estouram 5.000 triângulos no nível 2 de subdivisão. O construtor desce para o nível 1 (8 lados em vez dos 16 de MD-03) e registra isso na proveniência e nas limitações. Essas variações (`var_fina`, `var_muito_larga`, `var_alta`) foram construídas e medidas nesta pasta, mas não renderizadas nela.
- **Fichas no limite da receita.** Com a bifurcação rente à linha das pontas (`var_rasa`) a bolsa encolhe para caber entre a madeira e as pontas, e as tiras correm junto aos braços. Com a bifurcação a 24 mm da pega para um raio de 9 mm (`var_cantos`) a junção do Skin fica no limiar entre duas formas, o raio construído da pega fica 2,7% acima do estimado e o laudo do construtor avisa; altura e vão não mudam. As duas foram construídas e medidas nesta pasta, não renderizadas nela.
- **Apelo.** Nenhuma medição avalia leitura do estilo. A nota 0/1/2 da revisão continua sendo do diretor.
