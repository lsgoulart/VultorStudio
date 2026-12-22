"""VultorStudio · QA independente do ajuste de escala (op qa_scale) — Vega.

Contrato em app/docs/BLENDER_WORKERS.md, item 5. Mede tudo sozinho a partir de tres arquivos (base,
candidata e GLB) e nunca le o laudo do editor. Nao compartilha codigo com nenhum outro worker.
Arquivo ilegivel, alvo ausente ou GLB corrompido sao excecao (falha tecnica), nunca reprovacao.

Em cada regra, `measured`, `expected` e `limit` sao numeros finitos:
  scale.ratio                                  razao medida, fator pedido, tolerancia
  anchor.displacement, geometry.vertex_error,  erro em mm, 0, limite em mm
  glb.roundtrip
  demais regras                                contagem de diferencas ou defeitos, 0, 0
As comparacoes com limite usam o valor medido sem arredondar, com folga de 1e-9.
Uso: blender --background --factory-startup --disable-autoexec --python qa_scale.py -- manifest.json
"""
import array
import hashlib
import json
import math
import os
import sys

import bpy

OP = "qa_scale"
EPS = 1e-9          # folga numerica das comparacoes com limite, em mm ou em razao
UV_TOL = 1e-6
SENTINEL = 1e9      # erro que nao pode ser calculado
WALK_DEPTH = 3
WALK_ITEMS = 512
SKIP_PROPS = {"rna_type", "original", "id_data", "preview", "tag", "use_nodes", "library", "library_weak_reference",
              "override_library", "asset_data", "node", "internal_links"}
PATH_SUBTYPES = {"FILE_PATH", "DIR_PATH", "FILE_NAME"}
ATTRIBUTE_FIELDS = {"FLOAT": ("value", 1, "f"), "INT": ("value", 1, "i"), "INT8": ("value", 1, "i"),
                    "BOOLEAN": ("value", 1, "i"), "FLOAT_VECTOR": ("vector", 3, "f"), "FLOAT2": ("vector", 2, "f"),
                    "FLOAT_COLOR": ("color", 4, "f"), "BYTE_COLOR": ("color", 4, "f"), "INT32_2D": ("value", 2, "i"),
                    "INT16_2D": ("value", 2, "i"), "QUATERNION": ("value", 4, "f"), "FLOAT4X4": ("value", 16, "f")}
CHANNELS = ("location", "rotation_mode", "rotation_euler", "rotation_quaternion", "rotation_axis_angle", "scale",
            "delta_location", "delta_rotation_euler", "delta_rotation_quaternion", "delta_scale", "matrix_parent_inverse")
VISIBILITY = ("hide_render", "hide_viewport", "hide_select", "visible_camera", "visible_diffuse", "visible_glossy",
              "visible_transmission", "visible_volume_scatter", "visible_shadow", "is_holdout", "is_shadow_catcher")


def read_manifest():
    if "--" not in sys.argv:
        raise RuntimeError("manifesto ausente")
    path = sys.argv[sys.argv.index("--") + 1]
    with open(path, "r", encoding="utf8") as handle:
        manifest = json.load(handle)
    if not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1 or manifest.get("op") != OP:
        raise RuntimeError("manifesto incompativel")
    out_dir = manifest.get("outDir")
    if not isinstance(out_dir, str) or not os.path.isdir(out_dir):
        raise RuntimeError("outDir invalido")
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def number(value, name, low=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise RuntimeError(name + " precisa ser um numero finito")
    if low is not None and value < low:
        raise RuntimeError(name + " fora da faixa")
    return float(value)


def fmt(value, digits=3):
    return ("%.*f" % (digits, value)).replace(".", ",")


def fmt_near(value, limit):
    """Casas suficientes para a medida nao parecer igual ao limite quando esta colada nele."""
    digits = 3
    while digits < 12 and value != limit and fmt(value, digits) == fmt(limit, digits):
        digits += 2
    return fmt(value, digits)


# ---------------------------------------------------------------- algebra em precisao dupla


def rows_of(matrix):
    return [[float(matrix[r][c]) for c in range(4)] for r in range(4)]


def transform(rows, p):
    return [rows[r][0] * p[0] + rows[r][1] * p[1] + rows[r][2] * p[2] + rows[r][3] for r in range(3)]


def affine_inverse(m):
    a, b, c = m[0][0], m[0][1], m[0][2]
    d, e, f = m[1][0], m[1][1], m[1][2]
    g, h, i = m[2][0], m[2][1], m[2][2]
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if not math.isfinite(det) or abs(det) < 1e-30:
        raise RuntimeError("matriz do alvo na base e singular")
    inv = [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
           [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
           [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]
    t = [m[0][3], m[1][3], m[2][3]]
    return [row + [-(row[0] * t[0] + row[1] * t[1] + row[2] * t[2])] for row in inv]


def distance(p, q):
    return math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2)


# ---------------------------------------------------------------- impressoes digitais


def plain(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (set, frozenset)):
        return sorted(value)
    try:
        return [plain(item) for item in value]
    except TypeError:
        return repr(value)


def walk(struct, depth=0):
    """Impressao digital generica de um bloco RNA: propriedades editaveis, ponteiros e colecoes.

    Propriedades somente leitura ficam de fora: sao derivadas ou de sessao (tempo de execucao de
    modificador, identificador de sessao) e nao podem ser adulteradas por elas mesmas.
    """
    out = {"tipo": struct.bl_rna.identifier}
    for prop in struct.bl_rna.properties:
        ident = prop.identifier
        if ident in SKIP_PROPS:
            continue
        kind = prop.type
        if kind in ("BOOLEAN", "INT", "FLOAT", "STRING", "ENUM"):
            if prop.is_readonly or (kind == "STRING" and prop.subtype in PATH_SUBTYPES):
                continue
        elif depth >= WALK_DEPTH and kind == "COLLECTION":
            continue
        try:
            value = getattr(struct, ident)
        except Exception:  # algumas propriedades RNA recusam leitura fora do seu contexto
            out[ident] = "<ilegivel>"
            continue
        if kind == "POINTER":
            if value is None:
                out[ident] = None
            elif isinstance(value, bpy.types.ID):
                out[ident] = "ID:" + value.name_full
            elif isinstance(value, bpy.types.Node):
                out[ident] = "no:" + value.name
            elif depth < WALK_DEPTH:
                out[ident] = walk(value, depth + 1)
        elif kind == "COLLECTION":
            items = []
            for index, item in enumerate(value):
                if index >= WALK_ITEMS:
                    items.append("total:%d" % len(value))
                    break
                items.append("ID:" + item.name_full if isinstance(item, bpy.types.ID) else walk(item, depth + 1))
            out[ident] = items
        else:
            out[ident] = plain(value)
    return out


def tree_fingerprint(tree):
    """Parametros de todos os nos e as ligacoes de uma arvore de nos."""
    return {"nos": {node.name: walk(node) for node in tree.nodes},
            "ligacoes": sorted([link.from_node.name, link.from_socket.identifier, link.to_node.name,
                                link.to_socket.identifier, link.is_muted] for link in tree.links)}


def shading_fingerprints():
    """Todos os materiais, grupos de nos e imagens do arquivo."""
    found = {}
    for material in bpy.data.materials:
        entry = walk(material)
        if material.node_tree:
            entry.update(tree_fingerprint(material.node_tree))
        found["material " + material.name_full] = entry
    for group in bpy.data.node_groups:
        found["grupo de nós " + group.name_full] = tree_fingerprint(group)
    for image in bpy.data.images:
        resolved = bpy.path.abspath(image.filepath, library=image.library) if image.filepath else ""
        found["imagem " + image.name_full] = {
            "source": image.source, "size": list(image.size), "colorspace": image.colorspace_settings.name,
            "alpha": image.alpha_mode, "packed": image.packed_file.size if image.packed_file else None,
            "arquivo": os.path.normcase(os.path.normpath(resolved)) if resolved else ""}
    return found


def mesh_digest(obj, own_rules=False):
    """SHA-256 do conteudo da malha: posicoes, topologia, atributos (UV, cores, indices), pesos e shape keys.

    Com `own_rules` (o alvo) ficam de fora posicoes, topologia, UV e materiais, que tem regra propria.
    """
    mesh = obj.data
    digest = hashlib.sha256()
    skip = set()

    def feed(label, collection, field, width, kind):
        count = len(collection) * width
        digest.update(("%s:%d;" % (label, count)).encode("utf8"))
        if not count:
            return
        if kind == "f":
            values = array.array("f", bytes(4 * count))
            collection.foreach_get(field, values)
        else:
            raw = [0] * count
            collection.foreach_get(field, raw)
            values = array.array("q", [int(v) for v in raw])
        digest.update(values.tobytes())

    if own_rules:
        skip = {"position", ".corner_vert", ".corner_edge", ".edge_verts", "material_index"}
        skip.update(layer.name for layer in mesh.uv_layers)
    else:
        feed("co", mesh.vertices, "co", 3, "f")
        feed("edges", mesh.edges, "vertices", 2, "i")
        feed("loops", mesh.loops, "vertex_index", 1, "i")
        feed("loop_start", mesh.polygons, "loop_start", 1, "i")
        feed("loop_total", mesh.polygons, "loop_total", 1, "i")
        feed("material_index", mesh.polygons, "material_index", 1, "i")
        digest.update(repr([m.name_full if m else None for m in mesh.materials]).encode("utf8"))
    for attribute in sorted(mesh.attributes, key=lambda item: item.name):
        if attribute.name.startswith(".select") or attribute.name in skip:
            continue
        digest.update(repr((attribute.name, attribute.domain, attribute.data_type)).encode("utf8"))
        spec = ATTRIBUTE_FIELDS.get(attribute.data_type)
        if spec:
            feed(attribute.name, attribute.data, spec[0], spec[1], spec[2])
    if len(obj.vertex_groups):
        for vertex in mesh.vertices:
            digest.update(repr([(g.group, g.weight) for g in vertex.groups]).encode("utf8"))
    if mesh.shape_keys:
        for block in mesh.shape_keys.key_blocks:
            digest.update(repr((block.name, block.value, block.mute)).encode("utf8"))
            feed("key", block.data, "co", 3, "f")
    return digest.hexdigest()


def object_fingerprint(obj, view_layer, protected):
    """Pai, visibilidade, modificadores e slots. Com `protected`, tambem transform e dados.

    Sem `protected` (o alvo), o transform fica de fora e da malha entra so o que nao tem regra propria.
    """
    in_layer = view_layer.objects.get(obj.name) == obj
    found = {
        "tipo": obj.type,
        "bloco de dados": obj.data.name_full if obj.data else None,
        "pai": {"objeto": obj.parent.name_full if obj.parent else None, "tipo": obj.parent_type, "osso": obj.parent_bone},
        "visibilidade": {flag: getattr(obj, flag) for flag in VISIBILITY},
        "oculto na camada": obj.hide_get() if in_layer else None,
        "colecoes": sorted(c.name_full for c in obj.users_collection),
        "slots": [[slot.link, slot.material.name_full if slot.material else None] for slot in obj.material_slots],
        "modificadores": [walk(modifier) for modifier in obj.modifiers],
        "restricoes": [walk(constraint) for constraint in obj.constraints],
        "grupos de vertices": [group.name for group in obj.vertex_groups],
        "instancia": [obj.instance_type, obj.instance_collection.name_full if obj.instance_collection else None],
    }
    if protected:
        found["transform"] = {channel: plain(getattr(obj, channel)) for channel in CHANNELS}
        found["matriz mundial"] = rows_of(obj.matrix_world) if in_layer else None
        found["empty"] = [obj.empty_display_type, obj.empty_display_size]
        if obj.type == "MESH":
            found["malha"] = mesh_digest(obj)
        elif obj.data is not None:
            found["dados"] = walk(obj.data)
            if getattr(obj.data, "node_tree", None):
                found["dados"].update(tree_fingerprint(obj.data.node_tree))
    elif obj.type == "MESH":
        found["atributos da malha"] = mesh_digest(obj, True)
    return found


def collection_fingerprints(scene, view_layer):
    found = {"coleção da cena": {"objetos": sorted(o.name_full for o in scene.collection.objects),
                                 "filhas": sorted(c.name_full for c in scene.collection.children)}}
    for collection in bpy.data.collections:
        found["coleção " + collection.name_full] = {
            "visibilidade": [collection.hide_render, collection.hide_viewport, collection.hide_select],
            "objetos": sorted(o.name_full for o in collection.objects),
            "filhas": sorted(c.name_full for c in collection.children)}

    def layer(node, path):
        found["camada " + path] = [node.exclude, node.hide_viewport, node.holdout, node.indirect_only]
        for child in node.children:
            layer(child, path + "/" + child.name)

    layer(view_layer.layer_collection, "raiz")
    return found


def first_difference(a, b, path=""):
    """Caminho curto ate a primeira diferenca entre duas impressoes digitais."""
    if isinstance(a, dict) and isinstance(b, dict):
        for key in sorted(set(a) | set(b)):
            if key not in a or key not in b:
                return path + "/" + key
            if a[key] != b[key]:
                return first_difference(a[key], b[key], path + "/" + key)
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for index, (x, y) in enumerate(zip(a, b)):
            if x != y:
                named = isinstance(x, dict) and isinstance(x.get("name"), str) and x["name"]
                return first_difference(x, y, "%s[%s]" % (path, x["name"] if named else index))
    return path


def compare_named(base, candidate):
    """Compara dois dicionarios nome → impressao digital. Devolve (1, nota) por item diferente."""
    tally = []
    for name in sorted(set(base) | set(candidate)):
        if name not in candidate:
            tally.append((1, name + " removido"))
        elif name not in base:
            tally.append((1, name + " novo"))
        elif base[name] != candidate[name]:
            where = first_difference(base[name], candidate[name]).lstrip("/")
            tally.append((1, "%s alterado%s" % (name, " em " + where if where else "")))
    return tally


# ---------------------------------------------------------------- leitura dos arquivos


def target_geometry(target, depsgraph, rows, mm):
    """Malha avaliada do alvo: posicoes em mundo (mm), topologia, UV, indices de material e triangulos."""
    evaluated = target.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        count = len(mesh.vertices)
        co = array.array("f", bytes(12 * count))
        mesh.vertices.foreach_get("co", co)
        loops = [0] * len(mesh.loops)
        mesh.loops.foreach_get("vertex_index", loops)
        starts = [0] * len(mesh.polygons)
        totals = [0] * len(mesh.polygons)
        material_index = [0] * len(mesh.polygons)
        mesh.polygons.foreach_get("loop_start", starts)
        mesh.polygons.foreach_get("loop_total", totals)
        mesh.polygons.foreach_get("material_index", material_index)
        edges = [0] * (2 * len(mesh.edges))
        mesh.edges.foreach_get("vertices", edges)
        uv_layers = []
        for layer in mesh.uv_layers:
            values = array.array("f", bytes(8 * len(mesh.loops)))
            layer.data.foreach_get("uv", values)
            uv_layers.append((layer.name, values.tolist()))
        mesh.calc_loop_triangles()
        triangles = [0] * (3 * len(mesh.loop_triangles))
        mesh.loop_triangles.foreach_get("vertices", triangles)
    finally:
        evaluated.to_mesh_clear()

    local = co.tolist()
    points = []
    non_finite = 0
    low, high = [math.inf] * 3, [-math.inf] * 3
    for i in range(0, 3 * count, 3):
        p = transform(rows, (local[i], local[i + 1], local[i + 2]))
        p = [p[0] * mm, p[1] * mm, p[2] * mm]
        points.append(p)
        if not (math.isfinite(p[0]) and math.isfinite(p[1]) and math.isfinite(p[2])):
            non_finite += 1
            continue
        for axis in range(3):
            if p[axis] < low[axis]:
                low[axis] = p[axis]
            if p[axis] > high[axis]:
                high[axis] = p[axis]
    if non_finite == count:
        raise RuntimeError("alvo sem geometria mensuravel")
    diagonal_sq = sum((high[axis] - low[axis]) ** 2 for axis in range(3))
    degenerate = 0
    for i in range(0, len(triangles), 3):
        a, b, c = points[triangles[i]], points[triangles[i + 1]], points[triangles[i + 2]]
        u = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
        v = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
        cross = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        area = 0.5 * math.sqrt(cross[0] ** 2 + cross[1] ** 2 + cross[2] ** 2)
        if not area > 1e-12 * diagonal_sq:
            degenerate += 1
    return {"points": points, "low": low, "high": high, "non_finite": non_finite, "degenerate": degenerate,
            "triangles": len(triangles) // 3, "edges": edges, "loops": loops, "starts": starts, "totals": totals,
            "material_index": material_index, "uv_layers": uv_layers}


def snapshot(path, target_name, anchor):
    """Abre um .blend e recolhe tudo o que as regras comparam. `anchor` so e lido na base."""
    bpy.ops.wm.open_mainfile(filepath=path, use_scripts=False)
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    unit = scene.unit_settings
    if unit.system == "NONE":
        raise RuntimeError("cena sem unidade declarada")
    mm = 1000.0 * unit.scale_length
    target = view_layer.objects.get(target_name)
    if target is None or target.type != "MESH":
        raise RuntimeError("alvo ausente ou nao e malha")

    rows = rows_of(target.matrix_world)
    snap = {"mm": mm, "rows": rows}
    snap.update(target_geometry(target, depsgraph, rows, mm))
    snap["target"] = object_fingerprint(target, view_layer, False)
    snap["objects"], snap["cameras"], snap["lights"] = {}, {}, {}
    for obj in bpy.data.objects:
        if obj == target:
            continue
        fingerprint = object_fingerprint(obj, view_layer, True)
        snap["objects"][obj.name_full] = fingerprint
        if obj.type == "CAMERA":
            snap["cameras"][obj.name_full] = fingerprint
        elif obj.type == "LIGHT":
            snap["lights"][obj.name_full] = fingerprint
    snap["collections"] = collection_fingerprints(scene, view_layer)
    snap["shading"] = shading_fingerprints()
    render = scene.render
    snap["render"] = {"câmera ativa": scene.camera.name_full if scene.camera else None,
                      "resolução": [render.resolution_x, render.resolution_y, render.resolution_percentage,
                                    render.pixel_aspect_x, render.pixel_aspect_y],
                      "transformação de cor": [scene.display_settings.display_device, walk(scene.view_settings)]}
    world = scene.world
    snap["environment"] = {"mundo": [world.name_full, walk(world),
                                     tree_fingerprint(world.node_tree) if world.node_tree else None] if world else None}
    snap["pose"] = {"cena ativa": scene.name, "frame": [scene.frame_current, scene.frame_subframe],
                    "unidades": walk(unit)}
    for obj in bpy.data.objects:
        if obj.type == "ARMATURE" and obj.pose:
            snap["pose"]["pose de " + obj.name_full] = {bone.name: plain(bone.matrix_basis) for bone in obj.pose.bones}

    if anchor is not None:
        if anchor.get("kind") == "object":
            holder = view_layer.objects.get(anchor.get("name")) if isinstance(anchor.get("name"), str) else None
            if holder is None:
                raise RuntimeError("apoio ausente na base")
            anchor_rows = rows_of(holder.matrix_world)
            snap["anchor"] = [anchor_rows[r][3] for r in range(3)]
        elif anchor.get("kind") == "world":
            point = anchor.get("pointMm")
            if not isinstance(point, list) or len(point) != 3:
                raise RuntimeError("apoio invalido")
            snap["anchor"] = [number(v, "pointMm") / mm for v in point]
        else:
            raise RuntimeError("apoio invalido")
    return snap


def read_glb(path):
    """Reimporta o GLB em cena limpa (1 unidade = 1 m) e mede caixa em mundo (mm) e triangulos."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=path)
    if "FINISHED" not in result:
        raise RuntimeError("GLB nao importou")
    view_layer = bpy.context.view_layer
    view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mm = 1000.0 * bpy.context.scene.unit_settings.scale_length
    low, high = [math.inf] * 3, [-math.inf] * 3
    triangles = 0
    non_finite = 0
    for obj in view_layer.objects:
        if obj.type != "MESH":
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            count = len(mesh.vertices)
            co = array.array("f", bytes(12 * count))
            mesh.vertices.foreach_get("co", co)
            mesh.calc_loop_triangles()
            triangles += len(mesh.loop_triangles)
        finally:
            evaluated.to_mesh_clear()
        rows = rows_of(obj.matrix_world)
        local = co.tolist()
        for i in range(0, 3 * count, 3):
            p = transform(rows, (local[i], local[i + 1], local[i + 2]))
            for axis in range(3):
                value = p[axis] * mm
                if not math.isfinite(value):
                    non_finite += 1
                    continue
                if value < low[axis]:
                    low[axis] = value
                if value > high[axis]:
                    high[axis] = value
    if not triangles or not all(math.isfinite(v) for v in low + high):
        raise RuntimeError("GLB sem malha mensuravel")
    return {"low": low, "high": high, "triangles": triangles, "non_finite": non_finite}


# ---------------------------------------------------------------- regras


def check(rule, expected, measured, unit, limit, passed, evidence, inconclusive=False):
    verdict = "inconclusive" if inconclusive else ("pass" if passed else "fail")
    return {"id": rule, "expected": expected, "measured": measured, "unit": unit, "limit": limit,
            "verdict": verdict, "evidence": evidence[:300]}


def count_check(rule, tally, unit, clean):
    """Regra de contagem. `tally` e uma lista de (quantidade, nota); passa somente com total zero."""
    notes = [note for count, note in tally if count]
    total = sum(count for count, _note in tally)
    if not total:
        return check(rule, 0, 0, unit, 0, True, clean)
    shown = "; ".join(notes[:3]) + ("; e mais %d" % (len(notes) - 3) if len(notes) > 3 else "")
    return check(rule, 0, total, unit, 0, False, shown + ".")


def judge(base, cand, glb, factor, limits):
    checks = []
    a_mm = [v * base["mm"] for v in base["anchor"]]
    dims_base = [base["high"][axis] - base["low"][axis] for axis in range(3)]
    dims_cand = [cand["high"][axis] - cand["low"][axis] for axis in range(3)]
    dims_glb = [glb["high"][axis] - glb["low"][axis] for axis in range(3)]

    # scale.ratio · razao das dimensoes da caixa em mundo, pior eixo
    ratios = [dims_cand[axis] / dims_base[axis] for axis in range(3) if dims_base[axis] > 1e-6]
    if ratios:
        ratio = max(ratios, key=lambda value: abs(value - factor))
        checks.append(check("scale.ratio", factor, ratio, "razão", limits["ratioTol"],
                            abs(ratio - factor) <= limits["ratioTol"] + EPS,
                            "Altura %s mm → %s mm. Razão medida %s no pior eixo; pedido %s ± %s."
                            % (fmt(dims_base[2]), fmt(dims_cand[2]), fmt(ratio, 6), fmt(factor, 4), fmt(limits["ratioTol"], 4))))
    else:
        ratio = 0.0
        checks.append(check("scale.ratio", factor, 0.0, "razão", limits["ratioTol"], False,
                            "A caixa do alvo na base não tem dimensão mensurável.", inconclusive=True))

    # anchor.displacement · o ponto fisico do alvo que estava no apoio continua no apoio?
    physical = transform(affine_inverse(base["rows"]), base["anchor"])
    moved = [v * cand["mm"] for v in transform(cand["rows"], physical)]
    anchor_error = distance(moved, a_mm)
    if not math.isfinite(anchor_error):
        anchor_error = SENTINEL
    checks.append(check("anchor.displacement", 0.0, anchor_error, "mm", limits["anchorMm"],
                        anchor_error <= limits["anchorMm"] + EPS,
                        "O ponto do alvo que ficava no apoio deslocou %s mm; o limite é %s mm."
                        % (fmt_near(anchor_error, limits["anchorMm"]), fmt(limits["anchorMm"]))))

    # geometry.vertex_error · cada vertice contra a posicao prevista pela escala em torno do apoio
    if len(base["points"]) == len(cand["points"]):
        vertex_error = 0.0
        for p, q in zip(base["points"], cand["points"]):
            error = distance([a_mm[axis] + factor * (p[axis] - a_mm[axis]) for axis in range(3)], q)
            if not math.isfinite(error):
                vertex_error = SENTINEL
                break
            if error > vertex_error:
                vertex_error = error
        checks.append(check("geometry.vertex_error", 0.0, vertex_error, "mm", limits["vertexMm"],
                            vertex_error <= limits["vertexMm"] + EPS,
                            "Maior desvio entre %d vértices: %s mm; o limite é %s mm."
                            % (len(base["points"]), fmt_near(vertex_error, limits["vertexMm"]), fmt(limits["vertexMm"]))))
    else:
        vertex_error = SENTINEL
        checks.append(check("geometry.vertex_error", 0.0, SENTINEL, "mm", limits["vertexMm"], False,
                            "A contagem de vértices mudou de %d para %d; o desvio não pode ser medido."
                            % (len(base["points"]), len(cand["points"]))))

    # topology.preserved · contagens e indices de faces e arestas
    tally = [(1, "%s: %d → %d" % (label, len(base[key]) // width, len(cand[key]) // width))
             for label, key, width in (("vértices", "points", 1), ("arestas", "edges", 2), ("faces", "starts", 1),
                                       ("cantos", "loops", 1)) if len(base[key]) != len(cand[key])]
    if not tally:
        faces = sum(1 for i in range(len(base["starts"]))
                    if base["totals"][i] != cand["totals"][i]
                    or base["loops"][base["starts"][i]:base["starts"][i] + base["totals"][i]]
                    != cand["loops"][cand["starts"][i]:cand["starts"][i] + cand["totals"][i]])
        edges = sum(1 for i in range(0, len(base["edges"]), 2) if base["edges"][i:i + 2] != cand["edges"][i:i + 2])
        tally = [(faces, "%d face(s) com outros índices" % faces), (edges, "%d aresta(s) com outros índices" % edges)]
    checks.append(count_check("topology.preserved", tally, "diferenças",
                              "Mesmas contagens e mesmos índices em %d faces e %d arestas."
                              % (len(base["starts"]), len(base["edges"]) // 2)))

    # uv.preserved · camadas e coordenadas por canto
    tally = []
    names_base = [name for name, _values in base["uv_layers"]]
    names_cand = [name for name, _values in cand["uv_layers"]]
    if names_base != names_cand:
        tally.append((1, "camadas UV: %s → %s" % (", ".join(names_base) or "nenhuma", ", ".join(names_cand) or "nenhuma")))
    else:
        for (name, values_base), (_name, values_cand) in zip(base["uv_layers"], cand["uv_layers"]):
            if len(values_base) != len(values_cand):
                tally.append((1, "camada %s com outro número de cantos" % name))
                continue
            corners = sum(1 for i in range(0, len(values_base), 2)
                          if not (abs(values_base[i] - values_cand[i]) <= UV_TOL
                                  and abs(values_base[i + 1] - values_cand[i + 1]) <= UV_TOL))
            tally.append((corners, "%d canto(s) com UV deslocada na camada %s" % (corners, name)))
    checks.append(count_check("uv.preserved", tally, "diferenças",
                              "%d camada(s) UV com coordenadas idênticas." % len(names_base)))

    # materials.preserved · slots do alvo, indice por face e parametros de todos os materiais do arquivo
    tally = [(int(base["target"]["slots"] != cand["target"]["slots"]), "slots de material do alvo alterados")]
    if len(base["material_index"]) == len(cand["material_index"]):
        faces = sum(1 for x, y in zip(base["material_index"], cand["material_index"]) if x != y)
        tally.append((faces, "%d face(s) com outro material" % faces))
    else:
        tally.append((1, "índices de material por face com outra contagem"))
    tally += compare_named(base["shading"], cand["shading"])
    checks.append(count_check("materials.preserved", tally, "diferenças",
                              "Slots, índices por face e %d bloco(s) de material, nós e imagens idênticos." % len(base["shading"])))

    # protected.objects · tudo o que nao e o alvo, mais o que no alvo nao e transform
    tally = compare_named(base["objects"], cand["objects"])
    tally += compare_named({"alvo, fora o transform,": base["target"]}, {"alvo, fora o transform,": cand["target"]})
    tally += compare_named(base["collections"], cand["collections"])
    checks.append(count_check("protected.objects", tally, "diferenças",
                              "%d objeto(s) protegido(s) com matriz, pai, visibilidade e dados idênticos." % len(base["objects"])))

    # camera.preserved · objetos e dados de camera, camera ativa, resolucao e transformacao de cor
    tally = compare_named(base["cameras"], cand["cameras"]) + compare_named(base["render"], cand["render"])
    checks.append(count_check("camera.preserved", tally, "diferenças",
                              "%d câmera(s), resolução e transformação de cor idênticas." % len(base["cameras"])))

    # lights.preserved · objetos e dados de luz, mais o mundo
    tally = compare_named(base["lights"], cand["lights"]) + compare_named(base["environment"], cand["environment"])
    checks.append(count_check("lights.preserved", tally, "diferenças",
                              "%d luz(es) e o mundo com matriz, tipo, energia, cor e tamanho idênticos." % len(base["lights"])))

    # pose.frame · frame atual, unidades e poses de armatures
    checks.append(count_check("pose.frame", compare_named(base["pose"], cand["pose"]), "diferenças",
                              "Frame %d, unidades e poses idênticos." % base["pose"]["frame"][0]))

    # mesh.integrity · coordenadas finitas, triangulos degenerados e contagem de triangulos
    new_degenerate = max(0, cand["degenerate"] - base["degenerate"])
    tally = [(cand["non_finite"], "%d vértice(s) com coordenada não finita" % cand["non_finite"]),
             (new_degenerate, "%d triângulo(s) degenerado(s) novo(s)" % new_degenerate),
             (int(cand["triangles"] != base["triangles"]), "triângulos: %d → %d" % (base["triangles"], cand["triangles"]))]
    checks.append(count_check("mesh.integrity", tally, "defeitos",
                              "%d triângulos, coordenadas finitas e nenhum triângulo degenerado novo." % cand["triangles"]))

    # glb.roundtrip · caixa do GLB reimportado contra a candidata avaliada, por eixo
    glb_error = max(max(abs(glb["low"][axis] - cand["low"][axis]), abs(glb["high"][axis] - cand["high"][axis]))
                    for axis in range(3))
    if not math.isfinite(glb_error):
        glb_error = SENTINEL
    glb_note = "Maior diferença de caixa por eixo: %s mm; o limite é %s mm. Triângulos: %d no GLB e %d na candidata." % (
        fmt_near(glb_error, limits["glbMm"]), fmt(limits["glbMm"]), glb["triangles"], cand["triangles"])
    if glb["non_finite"]:
        glb_error = SENTINEL
        glb_note = "O GLB tem %d coordenada(s) não finita(s)." % glb["non_finite"]
    checks.append(check("glb.roundtrip", 0.0, glb_error, "mm", limits["glbMm"],
                        glb_error <= limits["glbMm"] + EPS and glb["triangles"] == cand["triangles"], glb_note))

    measurements = {
        "baseHeightMm": dims_base[2], "candidateHeightMm": dims_cand[2], "glbHeightMm": dims_glb[2],
        "baseDimensionsMm": dims_base, "candidateDimensionsMm": dims_cand, "glbDimensionsMm": dims_glb,
        "ratio": ratio, "anchorErrorMm": anchor_error, "vertexErrorMaxMm": vertex_error,
        "anchorWorldMm": a_mm,
        "trianglesBase": base["triangles"], "trianglesCandidate": cand["triangles"], "trianglesGlb": glb["triangles"],
        "verticesBase": len(base["points"]), "verticesCandidate": len(cand["points"]),
    }
    return checks, measurements


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    target = manifest.get("target")
    anchor = manifest.get("anchor")
    limits = manifest.get("limits")
    if not isinstance(target, str) or not isinstance(anchor, dict) or not isinstance(limits, dict):
        raise RuntimeError("manifesto sem alvo, apoio ou limites")
    factor = number(manifest.get("factor"), "factor", 1e-6)
    limits = {key: number(limits.get(key), key, 0.0) for key in ("ratioTol", "anchorMm", "vertexMm", "glbMm")}
    for key in ("base", "candidate", "glb"):
        if not isinstance(manifest.get(key), str) or not os.path.isfile(manifest[key]):
            raise RuntimeError("arquivo ausente: " + key)

    base = snapshot(manifest["base"], target, anchor)
    cand = snapshot(manifest["candidate"], target, None)
    glb = read_glb(manifest["glb"])
    checks, measurements = judge(base, cand, glb, factor, limits)
    verdict = "pass" if all(item["verdict"] == "pass" for item in checks) else "fail"
    write_report(out_dir, {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None,
                           "files": {}, "target": target, "factor": factor, "limits": limits,
                           "checks": checks, "measurements": measurements, "verdict": verdict})


if __name__ == "__main__":
    main()
