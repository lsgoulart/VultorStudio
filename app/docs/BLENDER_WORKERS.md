# Contrato dos workers Blender • v1

O Rust é o único chamador. Cada worker é um script Python confiável, versionado em `src-tauri/resources/blender/`, executado em processo separado:

```
blender --background --factory-startup --disable-autoexec --threads <n> --python-exit-code 41 --python <worker.py> -- <manifest.json>
```

Regras comuns, válidas para todos:

- Único argumento depois de `--`: caminho absoluto do manifesto JSON (UTF-8). Chaves em camelCase.
- O manifesto traz `schemaVersion: 1`, `op`, `outDir` (pasta privada da tentativa, já existente) e os campos da operação. Recusar `op` errado, `schemaVersion` diferente e campos obrigatórios ausentes.
- O worker escreve **somente** dentro de `outDir`. Nunca grava nos arquivos de entrada. Abre cenas com `bpy.ops.wm.open_mainfile(filepath=..., use_scripts=False)`.
- O laudo é `outDir/report.json`, gravado por último e de forma atômica (escrever `report.json.tmp`, fechar, renomear). Código de saída 0 sem laudo válido é falha técnica para o Rust.
- Laudo comum: `{ "schemaVersion": 1, "op": "...", "ok": true|false, "blender": "5.2.1 LTS", "error": {"code": "...", "message": "..."} | null, "files": {"chave": "nome_relativo"}, ... }`.
- `ok: false` com `error.code` é **recusa de domínio** legível (alvo inelegível, ficha inválida). Exceção Python é falha técnica (código 41).
- Sem números não finitos no JSON (`allow_nan=False`). Distâncias em **mm**, ângulos em graus, cores sRGB como `#RRGGBB`. Matrizes como 16 floats em ordem de linhas.
- mm por unidade Blender = `1000 × scene.unit_settings.scale_length`. Se `unit_settings.system == 'NONE'`, recusar com `unit_undeclared`.
- Nomes de objetos são dados. Nunca usar `eval`, `exec`, `os.system`, `subprocess`, rede ou import fora da biblioteca padrão, `bpy`, `bmesh` e `mathutils`.
- Workers de QA não importam nem compartilham código com workers de edição ou criação. Cada arquivo é autocontido.
- Renders: Cycles, CPU, sem denoise, amostras do manifesto, PNG RGB 8 bits, fundo opaco. Não exigir GPU.
- Nada de caminho absoluto do ambiente de desenvolvimento dentro dos scripts.
- Nenhum código de falha proposital nos scripts de `resources/`. Estímulos de teste ficam em `app/tests/blender/`.

## Semântica de `checks` nos laudos de QA

O Rust recalcula o veredito de cada regra a partir de `measured`, `expected` e `limit`, e nunca promove um veredito do worker. Por isso `measured`, `expected` e `limit` são **sempre números finitos**, com este significado fixo por regra:

| Comparador | Regras | `measured` | Passa quando |
|---|---|---|---|
| `abs_diff_le` | `scale.ratio`, `create.height`, `create.span` | valor medido | `abs(measured − expected) ≤ limit + 1e-9` |
| `le` | `anchor.displacement`, `geometry.vertex_error`, `glb.roundtrip`, `create.colors`, `create.budget` | erro em mm, pior canal em unidades de 1/255, ou triângulos | `measured ≤ limit + 1e-9` |
| `ge` | `create.volume`, `create.parts` | profundidade em mm, ou número de partes editáveis | `measured ≥ limit − 1e-9` |
| `zero` | todas as demais (`topology.preserved`, `uv.preserved`, `materials.preserved`, `protected.objects`, `camera.preserved`, `lights.preserved`, `pose.frame`, `mesh.integrity`, `mesh.finite`, `mesh.faces`, `mesh.duplicates`, `mesh.open_edges`, `uv.valid`, `glb.axes`) | **contagem de diferenças ou defeitos** | `measured == 0`, com `expected = 0` e `limit = 0` |

O worker pode reprovar uma regra por motivo secundário (por exemplo, contagem de triângulos diferente no `glb.roundtrip`, slots acima do teto em `create.budget`) pondo `verdict: "fail"` e explicando em `evidence`. O Rust aceita veredito mais severo que o recalculado. Veredito `pass` com número fora do limite é tratado como laudo inconsistente (falha técnica). `evidence` é texto curto em PT-BR, sem caminhos absolutos.

## 1. `probe.py` · op `probe`

Entrada: só os campos comuns. Saída: `versionString`, `version: [5,2,1]`, `python`, `cycles: bool`, `gltfExport: bool`, `gltfImport: bool`.

## 2. `inspect.py` · op `inspect`

Entrada: `scene` (cópia privada do .blend), `thumbnails: bool`, `thumbSize: int`, `samples: int`.

Saída:

```jsonc
{
  "unit": {"system": "METRIC", "scaleLength": 1.0, "mmPerUnit": 1000.0},
  "frame": 1,
  "camera": "VS_Camera" | null,
  "objects": [{
    "name": "VS_Prop", "type": "MESH", "parent": null, "library": null,
    "modifiers": [{"name": "...", "type": "SUBSURF"}],
    "constraints": ["COPY_LOCATION"],
    "hasShapeKeys": false, "hasArmature": false, "vertexGroups": 0,
    "materials": ["Nogueira", "Couro"],
    "triangles": 3960, "vertices": 2040,
    "bboxMm": {"min": [x,y,z], "max": [x,y,z]}, "dimensionsMm": [x,y,z],
    "matrixWorld": [16 floats],
    "uniformScale": true, "shear": false, "negativeScale": false,
    "editable": true, "reasons": []          // códigos quando editable=false
  }],
  "anchors": [{"name": "VS_Grip", "type": "EMPTY", "worldMm": [x,y,z], "nearestMesh": "VS_Prop", "distanceMm": 0.0}],
  "impediments": [{"code": "external_library", "detail": "..."}],
  "files": {"thumb:VS_Prop": "thumb_0.png"}
}
```

Elegível para edição: `MESH` local, sem pai deformador, sem armature, sem shape keys, sem modificadores deformadores (`ARMATURE`, `LATTICE`, `CLOTH`, `SOFT_BODY`, `MESH_DEFORM`, `SURFACE_DEFORM`, `HOOK`, `SHRINKWRAP`, `SIMPLE_DEFORM`, `CURVE`, `WARP`, `WAVE`, `LAPLACIANDEFORM`, `CORRECTIVE_SMOOTH`), sem constraints, com escala não singular e sem shear na matriz mundial, e avaliada pela cena (um objeto ou coleção desligados na viewport ficam de fora: a cena não os mostra nas vistas). Códigos de `reasons`: `not_mesh`, `linked_library`, `has_armature`, `has_shape_keys`, `deform_modifier`, `has_constraints`, `singular_scale`, `shear`, `no_geometry`, `hidden`.

Impedimentos de cena: `external_library`, `missing_image`, `python_driver`, `registered_script`, `unit_undeclared`. Uma cena com impedimento ainda é inspecionada; o Rust decide o bloqueio.

Miniaturas: uma por objeto `MESH` elegível, objeto isolado (demais com `hide_render`), câmera ortográfica temporária enquadrando a caixa do objeto, luz de estúdio temporária. Nada disso é salvo em arquivo .blend.

## 3. `scale.py` · op `scale_about_anchor`

Entrada: `scene` (cópia privada da base), `target` (nome), `anchor`: `{"kind":"object","name":"VS_Grip"}` ou `{"kind":"world","pointMm":[x,y,z]}`, `factor` (0,5–1,5).

Operação: seja `A` o apoio em mundo e `M` a matriz mundial original do alvo. `M' = T(A) · S(f) · T(−A) · M`. Só o transform do alvo muda. Malha, UV, materiais, demais objetos, câmera, luzes, frame e unidades ficam intocados. Recusar alvo inexistente, inelegível (mesmas regras do `inspect`) ou âncora inexistente.

Saída: `candidate.blend` (salvo com `save_as_mainfile` em `outDir`, `copy=True`), `candidate.glb` (somente o alvo selecionado, opções de MD-09), e no laudo: `appliedMatrix`, `anchorWorldMm`, `before`/`after` com `dimensionsMm` e `bboxMm` (informativo; o QA não confia nisso).

## 4. `render.py` · op `render_views`

Entrada: `scene` (qualquer .blend privado), `samples`, `views`: lista de

```jsonc
{"name": "camera", "kind": "scene_camera", "width": 512, "height": 512}
{"name": "front",  "kind": "ortho", "width": 512, "height": 512,
 "centerMm": [x,y,z], "direction": [0,-1,0],   // de onde a câmera olha, vetor do centro para a câmera
 "up": [0,0,1], "orthoScaleMm": 220.0, "distanceMm": 600.0,
 "style": "material" | "clay" | "silhouette" | "flat",
 "background": "#1B2330", "viewTransform": "Standard" | "scene"}
```

- `scene_camera`: usa a câmera, a luz e o mundo da cena sem alterar nada. Se a cena não tiver câmera, `ok:false`, `error.code = "no_camera"`.
- `ortho`: câmera temporária. Se a cena não tiver luzes, cria três luzes de área de estúdio temporárias fixas em relação ao centro. `clay` troca todos os materiais por um cinza neutro temporário. `silhouette` rende o conteúdo em preto chapado sobre o fundo. `flat` rende a cor base sem iluminação (emissão), para conferência de paleta.
- O mesmo `views` aplicado à base e à candidata tem de produzir enquadramento, exposição e iluminação idênticos. O worker não recalcula enquadramento.
- Nada é salvo no .blend. Saída: um PNG por vista em `files` (`view:<name>`), e no laudo `views: [{name, width, height, engine, samples}]`.

## 5. `qa_scale.py` · op `qa_scale` (Vega, independente)

Entrada selada pelo Rust: `base`, `candidate`, `glb` (caminhos privados), `target`, `anchor` (mesmo formato do item 3), `factor`, `limits`: `{"ratioTol": 0.01, "anchorMm": 2.0, "vertexMm": 2.0, "glbMm": 0.1}`.

O QA mede tudo sozinho a partir dos arquivos. Posição do apoio vem da **base**. Saída: `checks`, uma entrada por regra abaixo, **todas sempre presentes, uma única vez**:

```jsonc
{"id": "scale.ratio", "expected": 0.9, "measured": 0.9000, "unit": "razão", "limit": 0.01,
 "verdict": "pass" | "fail" | "inconclusive", "evidence": "texto curto em PT-BR"}
```

| id | Medida | Passa quando |
|---|---|---|
| `scale.ratio` | razão das dimensões da caixa avaliada em mundo (pior eixo) | `abs(medido − fator) ≤ ratioTol + 1e-9` |
| `anchor.displacement` | `p = inverse(M_base)·A`; erro `|M_cand·p − A|` em mm | `≤ anchorMm` |
| `geometry.vertex_error` | máximo de `|A + f·(v_base − A) − v_cand|` por vértice correspondente, em mm | mesma contagem e `≤ vertexMm` |
| `topology.preserved` | contagens e índices de faces e arestas | idênticos |
| `uv.preserved` | camadas e coordenadas por loop | idênticas (Δ ≤ 1e-6) |
| `materials.preserved` | slots, índice por face e parâmetros dos nós de todos os materiais do arquivo | idênticos |
| `protected.objects` | matriz mundial, pai, visibilidade e impressão digital dos dados de cada objeto que não é o alvo | idênticos; objeto novo ou removido reprova |
| `camera.preserved` | objeto e dados da câmera, resolução e transformação de cor do render | idênticos |
| `lights.preserved` | matriz, tipo, energia, cor e tamanho de cada luz | idênticos |
| `pose.frame` | frame atual, unidades e poses de armatures | idênticos |
| `mesh.integrity` | coordenadas finitas; triângulos degenerados não aumentam; mesma contagem de triângulos | — |
| `glb.roundtrip` | GLB reimportado em cena limpa: caixa em mundo contra a candidata avaliada, por eixo, em mm | `≤ glbMm` e contagem de triângulos igual |

Além de `checks`: `measurements` (alturas em mm da base, candidata e GLB, razão, erro de apoio, erro máximo por vértice, triângulos) e `verdict` (`pass` só se todas passarem). GLB ilegível ou cena que não abre é exceção (falha técnica), não reprovação.

O limite é inclusivo: 2,00 mm passa e 2,01 mm reprova.

## 6. `build_slingshot.py` · op `build_slingshot` (Atlas)

Entrada: `brief`, a ficha aprovada, com a forma de `examples/handoff.json` do kit:

```jsonc
{"recipe": "slingshot.v1",
 "annotationFrame": {"width": 1000, "height": 1000},        // pixels intrínsecos da imagem
 "points": {"top":[x,y], "bottom":[x,y], "leftTip":[x,y], "rightTip":[x,y], "fork":[x,y], "grip":[x,y]},  // normalizados, origem no canto superior esquerdo
 "heightMm": 160,
 "materials": {"wood":"#99542D","leather":"#673721","metal":"#B78648","gem":"#28A47A","band":"#E3CBAB"},
 "inferred": {"gripRadiusMm": 9, "pouchDepthMm": 7},
 "budget": {"triangles": 5000, "slots": 5}}
```

Matemática: converter cada ponto para pixels (`x·width`, `y·height`). `mmPerPx = heightMm / (bottom_y_px − top_y_px)`. `X = (x_px − grip_x_px) · mmPerPx`, `Z = (grip_y_px − y_px) · mmPerPx`. Blender com Z para cima, X horizontal, Y profundidade. Origem local da raiz no ponto `grip` (apoio).

Validar antes de construir, recusando com `ok:false`: topo acima da bifurcação, bifurcação acima da pega, pega acima da base, ponta esquerda à esquerda da direita, vão praticável, altura 40–400 mm, cores válidas. Códigos: `brief_invalid_order`, `brief_span_impractical`, `brief_height_out_of_range`, `brief_color_invalid`, `recipe_unsupported`.

Geometria exigida:

- Altura **avaliada** da peça inteira = `heightMm` ± 1 mm, medida na malha final. Distância entre os centros das pontas = vão da ficha ± 2 mm.
- Corpo de madeira em Y contínuo e fechado (cabo afunilado + dois braços suaves, junção por malha compartilhada). Faixas de couro na pega, anéis metálicos, gema na bifurcação, duas tiras elásticas das pontas até uma bolsa com espessura.
- Cada parte é um objeto nomeado sob uma raiz comum (`VS_Sling_Root`), com construção editável preservada no fonte (modificadores ou curvas não aplicados onde fizer sentido).
- Cópia de entrega: malha avaliada, triangulada, um objeto `VS_Sling_LOD0`, no máximo 5 slots (`wood`, `leather`, `metal`, `gem`, `band`), no máximo 5.000 triângulos.
- UV presente, finita, não colapsada. Sem faces degeneradas, sem faces coplanares duplicadas, sem bordas abertas. Ilhas fechadas distintas são permitidas.
- Materiais Principled sem textura. Cor base = sRGB da ficha convertida para linear. Madeira, couro e elástico dielétricos (`Metallic 0`). Metal `Metallic 1`. Roughness por material.

Saída: `source.blend` (partes editáveis + raiz + objeto de entrega em coleção separada `Entrega`), `prop.glb` (só `VS_Sling_LOD0`), e no laudo:

```jsonc
{"measured": {"heightMm": 160.02, "spanMm": 102.1, "depthMm": 24.0, "triangles": 3120, "slots": 5},
 "derived": {"mmPerPx": 0.2, "pointsMm": {"top":[x,z], ...}},
 "provenance": [{"param": "heightMm", "value": 160, "source": "ficha"}, {"param": "gripRadiusMm", "value": 9, "source": "estimado"}, ...],
 "parts": [{"name": "VS_Sling_Wood", "kind": "rigid", "material": "wood", "editable": "Skin + Subdivision"}],
 "tipCentersMm": {"left": [x,y,z], "right": [x,y,z]},
 "frame": {"centerMm": [x,y,z], "widthMm": w, "heightMm": h},   // quadro da imagem em mm, para a vista frontal registrada
 "limitations": ["Verso e profundidade estimados", "..."]}
```

## 7. `qa_create.py` · op `qa_create` (Vega, independente)

Entrada selada: `source` (.blend), `glb`, `brief` (mesma ficha), `deliveryObject: "VS_Sling_LOD0"`, `limits`: `{"heightMm": 1.0, "spanMm": 2.0, "colorChannel": 2, "glbMm": 0.1}`.

Mede tudo sozinho. O vão é medido por corte da malha avaliada na altura dos centros das pontas da ficha, pelo centróide da seção de cada braço. Não usar valores do laudo do construtor.

`checks`, todas sempre presentes, uma única vez:

| id | Passa quando |
|---|---|
| `create.height` | altura avaliada = `heightMm` ± `limits.heightMm` |
| `create.span` | vão medido = vão da ficha ± `limits.spanMm` |
| `create.colors` | cada material da ficha: cor base do shader convertida a sRGB com erro por canal ≤ `colorChannel`/255 |
| `create.budget` | triângulos ≤ `budget.triangles` e slots ≤ `budget.slots` |
| `create.volume` | não é plano com imagem: profundidade ≥ 5 mm, volume fechado positivo, nenhuma textura de imagem como cor base |
| `create.parts` | fonte tem raiz e partes nomeadas editáveis além do objeto de entrega |
| `mesh.finite` | coordenadas finitas |
| `mesh.faces` | índices válidos, zero triângulos degenerados |
| `mesh.duplicates` | zero faces duplicadas coplanares |
| `mesh.open_edges` | zero bordas abertas e zero arestas não-manifold |
| `uv.valid` | UV presente, finita, área UV total > 0, zero faces com UV colapsada |
| `glb.roundtrip` | GLB reimportado isolado: caixa por eixo dentro de `glbMm`, mesma contagem de triângulos, mesmo número de materiais, cores dentro de `colorChannel`/255 |
| `glb.axes` | eixo de altura reimportado é Z e a maior dimensão coincide com a da cópia avaliada |

Além de `checks`: `measurements` (altura, vão, profundidade, triângulos, vértices, slots, componentes, densidade UV estimada em px/m para mapa de 512, cores medidas por material), `notes` (inspeção de junções, limitações, “bake dispensado” com justificativa) e `verdict`.

GLB corrompido ou ausente é falha técnica (exceção).
