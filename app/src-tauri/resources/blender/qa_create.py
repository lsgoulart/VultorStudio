"""VultorStudio · Vega · QA independente da criacao (op qa_create).

Contrato em app/docs/BLENDER_WORKERS.md, item 7. Mede tudo a partir dos arquivos selados
(source.blend e prop.glb) e da ficha. Nao importa nem reaproveita codigo do construtor e
nao le o laudo dele. Nada e salvo nos arquivos de entrada; so report.json e gravado em outDir.
Uso: blender --background --factory-startup --disable-autoexec --python qa_create.py -- manifest.json
"""
import json
import math
import os
import re
import struct
import sys

import bpy
from mathutils.kdtree import KDTree

OP = "qa_create"
SHEET_POINTS = ("top", "bottom", "leftTip", "rightTip", "fork", "grip")
SHEET_MATERIALS = ("wood", "leather", "metal", "gem", "band")
ROOT_NAME = "VS_Sling_Root"
UNMEASURED = 1.0e9          # sentinela finita para medida impossivel; em regras "ge" a sentinela e 0
EPS = 1e-9
MIN_DEPTH_MM = 5.0
DEGENERATE_AREA_MM2 = 1e-7
COLLAPSED_UV_AREA = 1e-10
WELD_MM = 1e-4
UV_TOLERANCE = 1e-5
NORMAL_TOLERANCE_DEG = 2.0
PARTS_AREA_TOLERANCE = 0.005


class Refusal(Exception):
    """Recusa de dominio: vira ok=false no laudo, com codigo legivel."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------- entrada e laudo


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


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
    for key in ("source", "glb"):
        value = manifest.get(key)
        if not isinstance(value, str) or not os.path.isfile(value):
            raise RuntimeError("arquivo de entrada ausente: " + key)
    if not isinstance(manifest.get("deliveryObject"), str) or not manifest["deliveryObject"]:
        raise RuntimeError("deliveryObject ausente")
    limits = manifest.get("limits")
    if not isinstance(limits, dict) or not all(
            is_number(limits.get(k)) and limits.get(k) >= 0 for k in ("heightMm", "spanMm", "colorChannel", "glbMm")):
        raise RuntimeError("limits invalido")
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def read_sheet(brief):
    """Le a ficha selada. Ficha ilegivel aqui e falha tecnica: o QA nao tem contra o que medir."""
    if not isinstance(brief, dict):
        raise RuntimeError("ficha ausente")
    frame = brief.get("annotationFrame") or {}
    width, height = frame.get("width"), frame.get("height")
    if not (is_number(width) and is_number(height) and width > 0 and height > 0):
        raise RuntimeError("ficha sem quadro de anotacao")
    points = brief.get("points") or {}
    px = {}
    for key in SHEET_POINTS:
        value = points.get(key)
        if not isinstance(value, (list, tuple)) or len(value) != 2 or not all(is_number(c) for c in value):
            raise RuntimeError("ficha sem a marcacao " + key)
        px[key] = (value[0] * width, value[1] * height)
    height_mm = brief.get("heightMm")
    rows = px["bottom"][1] - px["top"][1]
    if not is_number(height_mm) or height_mm <= 0 or rows <= 0:
        raise RuntimeError("ficha sem altura utilizavel")
    scale = height_mm / rows
    grip_x, grip_y = px["grip"]
    mm = {key: ((x - grip_x) * scale, (grip_y - y) * scale) for key, (x, y) in px.items()}  # (X, Z)
    colors = {}
    materials = brief.get("materials") or {}
    for key in SHEET_MATERIALS:
        value = materials.get(key)
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
            raise RuntimeError("ficha sem cor valida para " + key)
        colors[key] = tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))
    budget = brief.get("budget") or {}
    if not all(isinstance(budget.get(k), int) and not isinstance(budget.get(k), bool) and budget.get(k) > 0
               for k in ("triangles", "slots")):
        raise RuntimeError("ficha sem orcamento")
    inferred = brief.get("inferred") or {}
    grip_radius = inferred.get("gripRadiusMm") if is_number(inferred.get("gripRadiusMm")) else 0.05 * height_mm
    span = mm["rightTip"][0] - mm["leftTip"][0]  # vao da ficha: abertura horizontal entre os centros das pontas
    return {"heightMm": float(height_mm), "mm": mm, "spanMm": span, "colors": colors,
            "triangles": budget["triangles"], "slots": budget["slots"], "gripRadiusMm": float(grip_radius)}


def read_glb_container(path):
    """Valida o conteiner GLB sem o Blender. Estrutura quebrada e excecao (falha tecnica)."""
    with open(path, "rb") as handle:
        data = handle.read()
    if len(data) < 20:
        raise RuntimeError("GLB truncado")
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise RuntimeError("cabecalho GLB invalido")
    if length != len(data):
        raise RuntimeError("GLB com comprimento declarado diferente do arquivo")
    chunks = []
    offset = 12
    while offset < length:
        if offset + 8 > length:
            raise RuntimeError("GLB com bloco truncado")
        size, kind = struct.unpack_from("<I4s", data, offset)
        offset += 8
        if size % 4 or offset + size > length:
            raise RuntimeError("GLB com bloco de tamanho invalido")
        chunks.append((kind, data[offset:offset + size]))
        offset += size
    if not chunks or chunks[0][0] != b"JSON":
        raise RuntimeError("GLB sem bloco JSON")
    document = json.loads(chunks[0][1].decode("utf8"))
    if not isinstance(document, dict) or not str(document.get("asset", {}).get("version", "")).startswith("2"):
        raise RuntimeError("GLB sem asset.version 2.x")
    binary = next((chunk for kind, chunk in chunks[1:] if kind == b"BIN\x00"), b"")
    buffers = document.get("buffers", [])
    views = document.get("bufferViews", [])
    accessors = document.get("accessors", [])
    if not document.get("meshes") or not accessors or not views or not buffers:
        raise RuntimeError("GLB sem malha")
    external = [str(item["uri"])[:60] for item in buffers + document.get("images", []) if "uri" in item]
    if "uri" not in buffers[0] and buffers[0].get("byteLength", 0) > len(binary):
        raise RuntimeError("GLB com bloco binario menor que o declarado")
    for view in views:
        buffer_index = view.get("buffer", -1)
        if not 0 <= buffer_index < len(buffers):
            raise RuntimeError("GLB com bufferView invalido")
        if view.get("byteOffset", 0) + view.get("byteLength", 0) > buffers[buffer_index].get("byteLength", 0):
            raise RuntimeError("GLB com bufferView fora do buffer")
    components = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
    sizes = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
    for accessor in accessors:
        width = components.get(accessor.get("type"), 0) * sizes.get(accessor.get("componentType"), 0)
        view_index = accessor.get("bufferView", -1)
        if width == 0 or not 0 <= view_index < len(views) or accessor.get("count", 0) <= 0:
            raise RuntimeError("GLB com accessor invalido")
        stride = views[view_index].get("byteStride", width)
        needed = accessor.get("byteOffset", 0) + stride * (accessor["count"] - 1) + width
        if needed > views[view_index].get("byteLength", 0):
            raise RuntimeError("GLB com accessor fora do bufferView")
    # Extensao bruta das posicoes no arquivo, quando os nos nao trazem transformacao.
    plain_nodes = all(not any(k in node for k in ("matrix", "translation", "rotation", "scale"))
                      for node in document.get("nodes", []))
    low, high = [math.inf] * 3, [-math.inf] * 3
    for mesh in document["meshes"]:
        for primitive in mesh.get("primitives", []):
            index = primitive.get("attributes", {}).get("POSITION")
            if not isinstance(index, int) or not 0 <= index < len(accessors):
                raise RuntimeError("GLB com primitiva sem POSITION")
            bounds = accessors[index]
            if not all(isinstance(bounds.get(k), list) and len(bounds[k]) == 3 and all(is_number(c) for c in bounds[k])
                       for k in ("min", "max")):
                raise RuntimeError("GLB com POSITION sem min/max")
            low = [min(a, b) for a, b in zip(low, bounds["min"])]
            high = [max(a, b) for a, b in zip(high, bounds["max"])]
    return {"external": external, "plainNodes": plain_nodes, "bytes": len(data),
            "fileExtentMm": [(b - a) * 1000.0 for a, b in zip(low, high)],
            "materials": len(document.get("materials", [])), "images": len(document.get("images", []))}


# ---------------------------------------------------------------- leitura de geometria


def linear_to_srgb255(c):
    c = min(max(c, 0.0), 1.0)
    return 255.0 * (12.92 * c if c <= 0.0031308 else 1.055 * c ** (1.0 / 2.4) - 0.055)


def shader_color(material):
    """Cor base do Principled em sRGB 0..255 (float). Devolve (cor ou None, tem_imagem)."""
    tree = getattr(material, "node_tree", None)
    node = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if tree else None
    if node is None or "Base Color" not in node.inputs:
        return None, False
    base = node.inputs["Base Color"]
    if base.is_linked:
        pending = [link.from_node for link in base.links]
        seen = set()
        image = False
        while pending:
            current = pending.pop()
            if current.name in seen:
                continue
            seen.add(current.name)
            image = image or current.type == "TEX_IMAGE"
            for entry in current.inputs:
                pending.extend(link.from_node for link in entry.links)
        return None, image
    return tuple(linear_to_srgb255(base.default_value[i]) for i in range(3)), False


def visible_copies(objects):
    """Copias em memoria, ligadas a cena e visiveis, para avaliar objetos sem depender das flags do arquivo."""
    scene = bpy.context.scene
    copies = []
    for obj in objects:
        copy = obj.copy()
        copy.hide_viewport = False
        scene.collection.objects.link(copy)
        copies.append(copy)
    bpy.context.view_layer.update()
    return copies


def read_geometry(objects, mm_per_unit):
    """Geometria avaliada em mundo, em mm: pontos, triangulos, material, UV e normais por canto."""
    geometry = {"points": [], "tris": [], "material": [], "uv": [], "normal": [], "hasUv": True,
                "badPolygons": 0, "vertices": 0}
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        matrix = evaluated.matrix_world
        normal_matrix = matrix.to_3x3().inverted_safe().transposed()
        base = len(geometry["points"])
        total = len(mesh.vertices)
        geometry["vertices"] += total
        for vertex in mesh.vertices:
            p = matrix @ vertex.co
            geometry["points"].append((p.x * mm_per_unit, p.y * mm_per_unit, p.z * mm_per_unit))
        for polygon in mesh.polygons:
            indices = list(polygon.vertices)
            if len(indices) < 3 or len(set(indices)) != len(indices) or any(not 0 <= i < total for i in indices):
                geometry["badPolygons"] += 1
        names = [slot.material.name if slot.material else None for slot in obj.material_slots]
        layer = mesh.uv_layers.active
        if layer is None:
            geometry["hasUv"] = False
        corner_normals = mesh.corner_normals
        mesh.calc_loop_triangles()
        for tri in mesh.loop_triangles:
            geometry["tris"].append((base + tri.vertices[0], base + tri.vertices[1], base + tri.vertices[2]))
            geometry["material"].append(names[tri.material_index] if tri.material_index < len(names) else None)
            geometry["uv"].append(tuple((layer.uv[i].vector.x, layer.uv[i].vector.y) for i in tri.loops)
                                  if layer is not None else None)
            corners = []
            for i in tri.loops:
                n = normal_matrix @ corner_normals[i].vector
                length = n.length
                corners.append((n.x / length, n.y / length, n.z / length) if length > 0 else (0.0, 0.0, 0.0))
            geometry["normal"].append(tuple(corners))
        evaluated.to_mesh_clear()
    return geometry


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def norm(a):
    return math.sqrt(dot(a, a))


def finite_point(p):
    return math.isfinite(p[0]) and math.isfinite(p[1]) and math.isfinite(p[2])


def bounds(points):
    usable = [p for p in points if finite_point(p)]
    if not usable:
        raise RuntimeError("malha sem coordenadas finitas")
    return ([min(p[a] for p in usable) for a in range(3)], [max(p[a] for p in usable) for a in range(3)])


def triangle_area(points, tri):
    return 0.5 * norm(cross(sub(points[tri[1]], points[tri[0]]), sub(points[tri[2]], points[tri[0]])))


def edge_table(tris):
    """Aresta nao orientada -> [usos, soma dos sentidos]. Fechada e coerente quando usos=2 e soma=0."""
    table = {}
    for a, b, c in tris:
        for i, j in ((a, b), (b, c), (c, a)):
            entry = table.setdefault((i, j) if i < j else (j, i), [0, 0])
            entry[0] += 1
            entry[1] += 1 if i < j else -1
    return table


def components_of(count, tris, merge=None):
    """Componentes conexos por vertices compartilhados. merge junta vertices equivalentes antes."""
    parent = list(range(count))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    if merge:
        for i, j in merge:
            parent[find(i)] = find(j)
    for a, b, c in tris:
        ra, rb, rc = find(a), find(b), find(c)
        parent[rb] = ra
        parent[find(rc)] = ra
    groups = {}
    for index, tri in enumerate(tris):
        groups.setdefault(find(tri[0]), []).append(index)
    return list(groups.values())


def welded_pairs(points):
    """Pares de vertices na mesma posicao (dentro de WELD_MM), para contar ilhas apesar de costuras."""
    usable = [(i, p) for i, p in enumerate(points) if finite_point(p)]
    tree = KDTree(len(usable))
    for slot, (_, p) in enumerate(usable):
        tree.insert(p, slot)
    tree.balance()
    pairs = []
    for slot, (i, p) in enumerate(usable):
        for _co, other, _dist in tree.find_range(p, WELD_MM):
            if other > slot:
                pairs.append((i, usable[other][0]))
    return pairs


def slice_loops(points, tris, z):
    """Secao pelo plano horizontal z. Devolve os lacos fechados como listas de (x, y), ou None se abrir."""
    nodes = {}
    links = {}
    for tri in tris:
        above = [points[i][2] >= z for i in tri]
        if above[0] == above[1] == above[2]:
            continue
        hits = []
        for k in range(3):
            i, j = tri[k], tri[(k + 1) % 3]
            if above[k] != above[(k + 1) % 3]:
                key = (i, j) if i < j else (j, i)
                if key not in nodes:
                    p, q = points[key[0]], points[key[1]]
                    t = (z - p[2]) / (q[2] - p[2])
                    nodes[key] = (p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]))
                hits.append(key)
        links.setdefault(hits[0], []).append(hits[1])
        links.setdefault(hits[1], []).append(hits[0])
    if any(len(neighbours) != 2 for neighbours in links.values()):
        return None
    loops = []
    seen = set()
    for start in links:
        if start in seen:
            continue
        loop = [start]
        seen.add(start)
        previous, current = None, start
        while True:
            first, second = links[current]
            following = first if first != previous else second
            if following == start:
                break
            if following in seen:
                return None
            loop.append(following)
            seen.add(following)
            previous, current = current, following
        loops.append([nodes[key] for key in loop])
    return loops


def polygon_centroid(loop):
    """Centroide de area e area absoluta de um poligono fechado no plano."""
    area2 = 0.0
    cx = cy = 0.0
    for index, (x0, y0) in enumerate(loop):
        x1, y1 = loop[(index + 1) % len(loop)]
        w = x0 * y1 - x1 * y0
        area2 += w
        cx += (x0 + x1) * w
        cy += (y0 + y1) * w
    if abs(area2) < 1e-9:
        return None, 0.0
    return (cx / (3.0 * area2), cy / (3.0 * area2)), abs(area2) * 0.5


def render_visible_names(scene):
    """Nomes dos objetos que entram no render: flags do objeto e da cadeia de colecoes."""
    names = set()

    def walk(layer_collection, hidden):
        hidden = hidden or layer_collection.exclude or layer_collection.collection.hide_render
        if not hidden:
            for obj in layer_collection.collection.objects:
                if not obj.hide_render:
                    names.add(obj.name)
        for child in layer_collection.children:
            walk(child, hidden)

    for view_layer in scene.view_layers:
        walk(view_layer.layer_collection, False)
    return names


def is_under(obj, root):
    current = obj.parent
    while current is not None:
        if current == root:
            return True
        current = current.parent
    return False


def number_text(value, digits=3):
    return ("%.*f" % (digits, value)).replace(".", ",")


# ---------------------------------------------------------------- medicao do fonte


def measure_source(manifest):
    bpy.ops.wm.open_mainfile(filepath=manifest["source"], use_scripts=False)
    scene = bpy.context.scene
    if scene.unit_settings.system == "NONE":
        raise Refusal("unit_undeclared", "A cena não declara unidade.")
    mm_per_unit = 1000.0 * scene.unit_settings.scale_length
    if not math.isfinite(mm_per_unit) or mm_per_unit <= 0:
        raise Refusal("unit_undeclared", "Escala de unidade inválida.")
    delivery = bpy.data.objects.get(manifest["deliveryObject"])
    if delivery is None or delivery.type != "MESH":
        raise RuntimeError("objeto de entrega ausente no fonte")

    result = {"mmPerUnit": mm_per_unit}
    visible = render_visible_names(scene)
    root = bpy.data.objects.get(ROOT_NAME)
    parts = [obj for obj in bpy.data.objects
             if root is not None and obj != delivery and obj.type in ("MESH", "CURVE") and obj.library is None
             and obj.data is not None and obj.data.library is None and is_under(obj, root)
             and (len(obj.data.vertices) if obj.type == "MESH" else len(obj.data.splines)) > 0]
    result["parts"] = [{"name": obj.name, "type": obj.type, "modifiers": [m.type for m in obj.modifiers],
                        "renderVisible": obj.name in visible} for obj in parts]
    result["rootFound"] = root is not None
    result["deliveryRenderVisible"] = delivery.name in visible
    slots = [slot.material for slot in delivery.material_slots]
    result["slotNames"] = [m.name if m else None for m in slots]
    result["foreignPartMaterials"] = sorted({slot.material.name if slot.material else "(vazio)"
                                             for obj in parts for slot in obj.material_slots
                                             if slot.material not in slots})
    colors = {}
    images = []
    for material in slots:
        if material is None:
            continue
        color, has_image = shader_color(material)
        colors[material.name] = color
        if has_image:
            images.append(material.name)
    result["colors"] = colors
    result["imageBaseColor"] = images

    copies = visible_copies([delivery] + parts)
    origin = copies[0].matrix_world.translation * mm_per_unit
    result["originMm"] = (origin.x, origin.y, origin.z)
    result["delivery"] = read_geometry(copies[:1], mm_per_unit)
    result["partsGeometry"] = read_geometry(copies[1:], mm_per_unit) if parts else None
    if not result["delivery"]["tris"]:
        raise RuntimeError("objeto de entrega sem faces")
    return result


def measure_glb(path):
    """Reimporta o GLB em cena vazia. Importacao que falha e excecao (falha tecnica)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    scene = bpy.context.scene
    meshes = [obj for obj in scene.objects if obj.type == "MESH"]
    if not meshes:
        raise RuntimeError("GLB reimportado sem malha")
    mm_per_unit = 1000.0 * scene.unit_settings.scale_length
    bpy.context.view_layer.update()
    geometry = read_geometry(meshes, mm_per_unit)
    if not geometry["tris"] or not all(finite_point(p) for p in geometry["points"]):
        raise RuntimeError("GLB reimportado com geometria invalida")
    materials = {}
    for obj in meshes:
        for slot in obj.material_slots:
            if slot.material is not None:
                materials[slot.material.name] = shader_color(slot.material)[0]
    return {"geometry": geometry, "colors": materials, "objects": len(meshes)}


def match_triangles(source, glb, tolerance_mm):
    """Casa cada triangulo do GLB com um do fonte: posicoes por canto (mesmo sentido), UV e normais."""
    points, tris = source["points"], source["tris"]
    tree = KDTree(len(tris))
    for index, tri in enumerate(tris):
        a, b, c = points[tri[0]], points[tri[1]], points[tri[2]]
        if finite_point(a) and finite_point(b) and finite_point(c):
            tree.insert(((a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0, (a[2] + b[2] + c[2]) / 3.0), index)
    tree.balance()
    used = set()
    unmatched = uv_bad = normal_bad = 0
    worst_position = worst_uv = worst_angle = 0.0
    gpoints = glb["points"]
    for gindex, gtri in enumerate(glb["tris"]):
        corners = [gpoints[i] for i in gtri]
        center = tuple(sum(c[a] for c in corners) / 3.0 for a in range(3))
        found = None
        for _co, sindex, distance in tree.find_n(center, 4):
            if distance > tolerance_mm or sindex in used:
                continue
            reference = [points[i] for i in tris[sindex]]
            for shift in range(3):
                gap = max(norm(sub(corners[k], reference[(k + shift) % 3])) for k in range(3))
                if gap <= tolerance_mm:
                    found = (sindex, shift, gap)
                    break
            if found:
                break
        if not found:
            unmatched += 1
            continue
        sindex, shift, gap = found
        used.add(sindex)
        worst_position = max(worst_position, gap)
        suv, guv = source["uv"][sindex], glb["uv"][gindex]
        if (suv is None) != (guv is None):
            uv_bad += 1
        elif suv is not None:
            delta = max(max(abs(guv[k][0] - suv[(k + shift) % 3][0]), abs(guv[k][1] - suv[(k + shift) % 3][1]))
                        for k in range(3))
            worst_uv = max(worst_uv, delta)
            if not delta <= UV_TOLERANCE:
                uv_bad += 1
        snormal, gnormal = source["normal"][sindex], glb["normal"][gindex]
        cosine = min(dot(gnormal[k], snormal[(k + shift) % 3]) for k in range(3))
        angle = math.degrees(math.acos(min(1.0, max(-1.0, cosine)))) if math.isfinite(cosine) else 180.0
        worst_angle = max(worst_angle, angle)
        if not angle <= NORMAL_TOLERANCE_DEG:
            normal_bad += 1
    return {"unmatched": unmatched + (len(tris) - len(used)), "uvMismatch": uv_bad, "normalMismatch": normal_bad,
            "worstPositionMm": worst_position, "worstUv": worst_uv, "worstNormalDeg": worst_angle}


# ---------------------------------------------------------------- regras


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    limits = manifest["limits"]
    sheet = read_sheet(manifest.get("brief"))
    container = read_glb_container(manifest["glb"])
    report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string,
              "error": None, "files": {}}
    try:
        source = measure_source(manifest)
    except Refusal as refusal:
        report["error"] = {"code": refusal.code, "message": refusal.message}
        write_report(out_dir, report)
        return
    glb = None if container["external"] else measure_glb(manifest["glb"])

    checks = []

    def add(rule, comparator, measured, expected, limit, unit, evidence, reasons=()):
        if not math.isfinite(measured):
            measured = 0.0 if comparator == "ge" else UNMEASURED
            reasons = list(reasons) + ["medida não finita"]
        if comparator == "abs_diff_le":
            passed = abs(measured - expected) <= limit + EPS
        elif comparator == "le":
            passed = measured <= limit + EPS
        elif comparator == "ge":
            passed = measured >= limit - EPS
        else:
            passed = measured == 0
        text = evidence if not reasons else evidence + " Reprovado por: " + "; ".join(reasons) + "."
        checks.append({"id": rule, "expected": expected, "measured": measured, "unit": unit, "limit": limit,
                       "verdict": "pass" if passed and not reasons else "fail", "evidence": text})

    geometry = source["delivery"]
    points, tris = geometry["points"], geometry["tris"]
    low, high = bounds(points)
    size = [high[a] - low[a] for a in range(3)]
    origin = source["originMm"]
    mm = sheet["mm"]
    areas = []
    for tri in tris:
        value = triangle_area(points, tri) if len(set(tri)) == 3 else 0.0
        areas.append(value if math.isfinite(value) else 0.0)
    area = sum(areas)

    # create.height: extensao em Z e posicao do apoio em relacao a base e ao topo.
    reasons = []
    bottom_error = (low[2] - origin[2]) - mm["bottom"][1]
    top_error = (high[2] - origin[2]) - mm["top"][1]
    if abs(bottom_error) > limits["heightMm"] + EPS or abs(top_error) > limits["heightMm"] + EPS:
        reasons.append("apoio fora da posição da ficha (base %s mm, topo %s mm)"
                       % (number_text(bottom_error), number_text(top_error)))
    add("create.height", "abs_diff_le", size[2], sheet["heightMm"], limits["heightMm"], "mm",
        "Altura avaliada de %s mm; a base fica %s mm e o topo %s mm da posição marcada em relação ao apoio."
        % (number_text(size[2]), number_text(bottom_error), number_text(top_error)), reasons)

    # create.span: corte da madeira na altura de cada ponta da ficha.
    wood = [tri for tri, name in zip(tris, geometry["material"]) if name == "wood"]
    fork_x = origin[0] + mm["fork"][0]
    centers = {}
    reasons = []
    for key, side in (("leftTip", -1.0), ("rightTip", 1.0)):
        z = origin[2] + mm[key][1]
        loops = slice_loops(points, wood, z) if wood else []
        if loops is None:
            reasons.append("seção aberta da madeira na ponta %s" % ("esquerda" if side < 0 else "direita"))
            continue
        arm = [c for c, loop_area in (polygon_centroid(loop) for loop in loops)
               if c is not None and loop_area > 0.0 and (c[0] - fork_x) * side > 0.0]
        if len(arm) != 1:
            reasons.append("%d seções de braço na ponta %s (esperada 1)" % (len(arm), "esquerda" if side < 0 else "direita"))
            continue
        centers[key] = (arm[0][0], arm[0][1], z)
    if len(centers) == 2:
        span = centers["rightTip"][0] - centers["leftTip"][0]
        worst_offset = max(abs(centers[key][0] - (origin[0] + mm[key][0])) for key in centers)
        if worst_offset > limits["spanMm"] + EPS:
            reasons.append("ponta a %s mm da marcação" % number_text(worst_offset))
        evidence = ("Vão horizontal de %s mm entre os centróides das seções dos braços, cortadas na altura de cada "
                    "ponta da ficha; pior desvio de ponta %s mm." % (number_text(span), number_text(worst_offset)))
    else:
        span = UNMEASURED
        evidence = "Vão não medido: a seção da madeira na altura das pontas não tem um braço de cada lado."
    add("create.span", "abs_diff_le", span, sheet["spanMm"], limits["spanMm"], "mm", evidence, reasons)

    # create.colors: cor base do shader de cada material da ficha.
    worst_color = 0.0
    reasons = []
    measured_colors = {}
    color_errors = {}
    for key in SHEET_MATERIALS:
        color = source["colors"].get(key) if key in source["slotNames"] else None
        if color is None:
            worst_color = max(worst_color, 255.0)
            reasons.append("material '%s' sem cor base legível" % key)
            continue
        error = max(abs(color[i] - sheet["colors"][key][i]) for i in range(3))
        color_errors[key] = error
        measured_colors[key] = "#%02X%02X%02X" % tuple(int(round(c)) for c in color)
        worst_color = max(worst_color, error)
    add("create.colors", "le", worst_color, 0, limits["colorChannel"], "1/255",
        "Pior erro por canal de %s/255 em %d materiais." % (number_text(worst_color), len(color_errors)), reasons)

    # create.budget
    slots = len(source["slotNames"])
    reasons = [] if slots <= sheet["slots"] else ["%d slots, acima do teto de %d" % (slots, sheet["slots"])]
    add("create.budget", "le", len(tris), sheet["triangles"], sheet["triangles"], "triângulos",
        "%d triângulos e %d slots na cópia avaliada." % (len(tris), slots), reasons)

    # Topologia por indice: bordas, orientacao e ilhas.
    edges = edge_table(tris)
    boundary = sum(1 for uses, _ in edges.values() if uses == 1)
    non_manifold = sum(1 for uses, _ in edges.values() if uses > 2)
    flipped = sum(1 for uses, turn in edges.values() if uses == 2 and turn != 0)
    islands = components_of(len(points), tris)
    volumes = []
    open_islands = 0
    for island in islands:
        vertex_ids = {i for t in island for i in tris[t]}
        cx = sum(points[i][0] for i in vertex_ids) / len(vertex_ids)
        cy = sum(points[i][1] for i in vertex_ids) / len(vertex_ids)
        cz = sum(points[i][2] for i in vertex_ids) / len(vertex_ids)
        volume = 0.0
        closed = True
        for t in island:
            a, b, c = (sub(points[i], (cx, cy, cz)) for i in tris[t])
            volume += dot(a, cross(b, c)) / 6.0
            for i, j in ((0, 1), (1, 2), (2, 0)):
                key = (tris[t][i], tris[t][j]) if tris[t][i] < tris[t][j] else (tris[t][j], tris[t][i])
                closed = closed and edges[key][0] == 2 and edges[key][1] == 0
        volumes.append(volume)
        open_islands += 0 if closed else 1
    inverted = sum(1 for v in volumes if not v > 0.0)
    total_volume = sum(v for v in volumes if math.isfinite(v))

    # create.volume
    reasons = []
    if open_islands:
        reasons.append("%d ilhas não fechadas" % open_islands)
    if inverted:
        reasons.append("%d ilhas com volume não positivo" % inverted)
    if source["imageBaseColor"]:
        reasons.append("textura de imagem na cor base de %s" % ", ".join(source["imageBaseColor"]))
    add("create.volume", "ge", size[1], MIN_DEPTH_MM, MIN_DEPTH_MM, "mm",
        "Profundidade de %s mm; %d ilhas fechadas com volume total de %s cm³."
        % (number_text(size[1]), len(islands) - open_islands, number_text(total_volume / 1000.0, 2)), reasons)

    # create.parts: partes editaveis, uma unica copia no render e a mesma geometria na entrega.
    parts = source["parts"]
    live = sum(1 for p in parts if p["modifiers"] or p["type"] == "CURVE")
    parts_visible = [p["name"] for p in parts if p["renderVisible"]]
    reasons = []
    if not source["rootFound"]:
        reasons.append("raiz %s ausente" % ROOT_NAME)
    if source["deliveryRenderVisible"] and parts_visible:
        reasons.append("entrega e partes aparecem juntas no render")
    if not source["deliveryRenderVisible"] and len(parts_visible) != len(parts):
        reasons.append("nem todas as partes aparecem no render e a entrega está oculta")
    if source["foreignPartMaterials"]:
        reasons.append("partes com material fora dos slots da entrega: %s" % ", ".join(source["foreignPartMaterials"]))
    parts_delta = {"bboxMm": None, "areaRelative": None}
    if source["partsGeometry"] and source["partsGeometry"]["tris"]:
        pg = source["partsGeometry"]
        plow, phigh = bounds(pg["points"])
        parts_delta["bboxMm"] = max(max(abs(plow[a] - low[a]), abs(phigh[a] - high[a])) for a in range(3))
        parts_area = sum(triangle_area(pg["points"], tri) for tri in pg["tris"])
        parts_delta["areaRelative"] = abs(parts_area - area) / area if area > 0 else UNMEASURED
        if parts_delta["bboxMm"] > limits["glbMm"] + EPS or parts_delta["areaRelative"] > PARTS_AREA_TOLERANCE:
            reasons.append("as partes avaliadas não coincidem com a entrega (caixa %s mm, área %s%%)"
                           % (number_text(parts_delta["bboxMm"]), number_text(100.0 * parts_delta["areaRelative"])))
        consistency = (" Partes avaliadas contra a entrega: caixa %s mm, área %s%%."
                       % (number_text(parts_delta["bboxMm"]), number_text(100.0 * parts_delta["areaRelative"])))
    else:
        consistency = ""
    add("create.parts", "ge", len(parts), 1, 1, "partes",
        "%d partes nomeadas sob %s, %d com construção viva (modificadores ou curvas). No render: %s.%s"
        % (len(parts), ROOT_NAME, live, "entrega" if source["deliveryRenderVisible"] else "partes editáveis", consistency),
        reasons)

    # mesh.finite
    non_finite = sum(1 for p in points for c in p if not math.isfinite(c))
    add("mesh.finite", "zero", non_finite, 0, 0, "defeitos",
        "%d coordenadas não finitas em %d vértices." % (non_finite, len(points)))

    # mesh.faces
    degenerate = sum(1 for value in areas if not value > DEGENERATE_AREA_MM2)
    add("mesh.faces", "zero", geometry["badPolygons"] + degenerate, 0, 0, "defeitos",
        "%d faces com índices inválidos e %d triângulos degenerados em %d." % (geometry["badPolygons"], degenerate, len(tris)))

    # mesh.duplicates
    seen = set()
    duplicates = 0
    for tri in tris:
        key = tuple(sorted(tuple(round(c, 4) for c in points[i]) if finite_point(points[i]) else (i,) for i in tri))
        if key in seen:
            duplicates += 1
        seen.add(key)
    add("mesh.duplicates", "zero", duplicates, 0, 0, "defeitos",
        "%d faces repetidas sobre os mesmos três pontos." % duplicates)

    # mesh.open_edges
    add("mesh.open_edges", "zero", boundary + non_manifold, 0, 0, "defeitos",
        "%d bordas abertas e %d arestas não-manifold em %d arestas; %d com sentido incoerente."
        % (boundary, non_manifold, len(edges), flipped))

    # uv.valid
    uv_area = 0.0
    collapsed = uv_non_finite = 0
    densities = []
    if geometry["hasUv"]:
        for tri_area, uv in zip(areas, geometry["uv"]):
            if not all(math.isfinite(c) for corner in uv for c in corner):
                uv_non_finite += 1
                continue
            value = 0.5 * abs((uv[1][0] - uv[0][0]) * (uv[2][1] - uv[0][1]) - (uv[2][0] - uv[0][0]) * (uv[1][1] - uv[0][1]))
            uv_area += value
            if not value > COLLAPSED_UV_AREA:
                collapsed += 1
            elif tri_area > DEGENERATE_AREA_MM2:
                densities.append(512.0 * math.sqrt(value / (tri_area * 1e-6)))
        uv_defects = collapsed + uv_non_finite + (1 if not uv_area > 0.0 else 0)
        evidence = ("UV presente; área UV total de %s; %d faces colapsadas e %d com valor não finito."
                    % (number_text(uv_area, 4), collapsed, uv_non_finite))
    else:
        uv_defects = len(tris)
        evidence = "A cópia de entrega não tem camada UV."
    add("uv.valid", "zero", uv_defects, 0, 0, "defeitos", evidence)
    densities.sort()
    density = 512.0 * math.sqrt(uv_area / (area * 1e-6)) if area > 0 and uv_area > 0 else 0.0

    # glb.roundtrip e glb.axes
    source_islands = len(components_of(len(points), tris, welded_pairs(points)))
    glb_measures = {"bytes": container["bytes"], "externalReferences": container["external"]}
    if glb is None:
        add("glb.roundtrip", "le", UNMEASURED, 0, limits["glbMm"], "mm",
            "GLB não reimportado.", ["o GLB referencia arquivo externo"])
        add("glb.axes", "zero", 1, 0, 0, "defeitos", "Eixos não conferidos.", ["o GLB referencia arquivo externo"])
    else:
        gg = glb["geometry"]
        glow, ghigh = bounds(gg["points"])
        gsize = [ghigh[a] - glow[a] for a in range(3)]
        box_error = max(max(abs(glow[a] - low[a]), abs(ghigh[a] - high[a])) for a in range(3))
        match = match_triangles(geometry, gg, limits["glbMm"])
        glb_islands = len(components_of(len(gg["points"]), gg["tris"], welded_pairs(gg["points"])))
        reasons = []
        if len(gg["tris"]) != len(tris):
            reasons.append("%d triângulos no GLB contra %d na cópia avaliada" % (len(gg["tris"]), len(tris)))
        if len(glb["colors"]) != slots:
            reasons.append("%d materiais no GLB contra %d slots" % (len(glb["colors"]), slots))
        worst_glb_color = 0.0
        for name, color in source["colors"].items():
            other = glb["colors"].get(name)
            if color is None or other is None:
                reasons.append("material '%s' sem par no GLB" % name)
                continue
            worst_glb_color = max(worst_glb_color, max(abs(other[i] - color[i]) for i in range(3)))
        if worst_glb_color > limits["colorChannel"] + EPS:
            reasons.append("cor do GLB a %s/255 do shader do fonte" % number_text(worst_glb_color))
        if glb_islands != source_islands:
            reasons.append("%d componentes no GLB contra %d" % (glb_islands, source_islands))
        if match["unmatched"]:
            reasons.append("%d triângulos sem par na cópia avaliada" % match["unmatched"])
        if match["uvMismatch"]:
            reasons.append("%d triângulos com UV diferente" % match["uvMismatch"])
        if match["normalMismatch"]:
            reasons.append("%d triângulos com normal diferente" % match["normalMismatch"])
        add("glb.roundtrip", "le", box_error, 0, limits["glbMm"], "mm",
            "Caixa do GLB reimportado a %s mm da cópia avaliada; %d triângulos, %d materiais, %d componentes; "
            "pior canto %s mm, pior normal %s°; sem referência externa."
            % (number_text(box_error, 4), len(gg["tris"]), len(glb["colors"]), glb_islands,
               number_text(match["worstPositionMm"], 4), number_text(match["worstNormalDeg"], 2)), reasons)

        defects = []
        if max(range(3), key=lambda a: gsize[a]) != max(range(3), key=lambda a: size[a]):
            defects.append("o maior eixo mudou")
        if abs(max(gsize) - max(size)) > limits["glbMm"] + EPS:
            defects.append("a maior dimensão difere em %s mm" % number_text(abs(max(gsize) - max(size)), 4))
        if abs(gsize[2] - size[2]) > limits["glbMm"] + EPS:
            defects.append("a extensão em Z difere em %s mm" % number_text(abs(gsize[2] - size[2]), 4))
        if container["plainNodes"]:
            file_note = "no arquivo a altura está em +Y (%s mm)" % number_text(container["fileExtentMm"][1])
            if abs(container["fileExtentMm"][1] - size[2]) > limits["glbMm"] + EPS:
                defects.append("no arquivo a extensão em Y é %s mm, diferente da altura"
                               % number_text(container["fileExtentMm"][1]))
        else:
            file_note = "eixo do arquivo não conferido: os nós trazem transformação"
        evidence = ("Reimportado com altura em Z de %s mm e maior dimensão de %s mm; %s."
                    % (number_text(gsize[2]), number_text(max(gsize)), file_note))
        if defects:
            evidence += " Defeitos: " + "; ".join(defects) + "."
        add("glb.axes", "zero", len(defects), 0, 0, "defeitos", evidence)
        glb_measures.update({
            "heightMm": gsize[2], "widthMm": gsize[0], "depthMm": gsize[1], "triangles": len(gg["tris"]),
            "vertices": gg["vertices"], "materials": len(glb["colors"]), "components": glb_islands,
            "bboxErrorMm": box_error, "worstCornerMm": match["worstPositionMm"], "worstUv": match["worstUv"],
            "worstNormalDeg": match["worstNormalDeg"], "worstColorChannel": worst_glb_color,
            "fileExtentMm": container["fileExtentMm"], "images": container["images"]})

    # Inspecao da juncao da madeira em torno da bifurcacao da ficha.
    fork = (origin[0] + mm["fork"][0], origin[1], origin[2] + mm["fork"][1])
    reach = 2.5 * sheet["gripRadiusMm"]
    wood_islands = len(components_of(len(points), wood)) if wood else 0
    wood_edges = edge_table(wood)
    near = {}
    normals = {}
    for tri in wood:
        center = tuple(sum(points[i][a] for i in tri) / 3.0 for a in range(3))
        if norm(sub(center, fork)) <= reach:
            n = cross(sub(points[tri[1]], points[tri[0]]), sub(points[tri[2]], points[tri[0]]))
            length = norm(n)
            if length > 0:
                normals[tri] = (n[0] / length, n[1] / length, n[2] / length)
            for i, j in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
                near.setdefault((i, j) if i < j else (j, i), []).append(tri)
    worst_dihedral = 0.0
    junction_open = 0
    for key, owners in near.items():
        if wood_edges[key][0] != 2:
            junction_open += 1
        elif len(owners) == 2 and owners[0] in normals and owners[1] in normals:
            cosine = min(1.0, max(-1.0, dot(normals[owners[0]], normals[owners[1]])))
            worst_dihedral = max(worst_dihedral, math.degrees(math.acos(cosine)))

    notes = [
        "Junção: a madeira forma %d ilha(s); num raio de %s mm em torno da bifurcação há %d triângulos, "
        "%d arestas abertas e diedro máximo de %s° entre faces vizinhas."
        % (wood_islands, number_text(reach, 1), len(normals), junction_open, number_text(worst_dihedral, 1)),
        "Densidade UV estimada para mapa de 512 px: %s px/m no conjunto (mediana por face %s px/m). "
        "Valor relatado, não imposto; sobreposição e margem das ilhas não são conferidas."
        % (number_text(density, 0), number_text(densities[len(densities) // 2], 0) if densities else "0"),
        "Bake dispensado: não há malha de alta resolução e as cores base são uniformes, sem textura de imagem."
        if not source["imageBaseColor"] else
        "Bake não avaliado: há textura de imagem na cor base de %s." % ", ".join(source["imageBaseColor"]),
        "Limitação: a ficha só traz a frente. Verso e profundidade são estimados e só têm limite mínimo de %s mm."
        % number_text(MIN_DEPTH_MM, 0),
        "Limitação: ilhas fechadas distintas podem se interpenetrar; a interpenetração não é medida.",
        "Limitação: a medição não avalia apelo nem leitura do estilo. Isso pede revisão humana dos renders.",
    ]

    verdicts = [check["verdict"] for check in checks]
    report["ok"] = True
    report["verdict"] = "pass" if all(v == "pass" for v in verdicts) else "fail"
    report["checks"] = checks
    report["measurements"] = {
        "heightMm": size[2], "spanMm": span if span != UNMEASURED else None, "depthMm": size[1], "widthMm": size[0],
        "bboxMm": {"min": low, "max": high}, "originMm": list(origin),
        "tipCentersMm": {key: list(value) for key, value in centers.items()},
        "triangles": len(tris), "vertices": geometry["vertices"], "slots": slots, "slotNames": source["slotNames"],
        "components": len(islands), "componentsWelded": source_islands, "volumeMm3": total_volume,
        "surfaceAreaMm2": area, "uvArea": uv_area,
        "uvDensityPxPerM512": density,
        "uvDensityPercentiles": ({"p10": densities[len(densities) // 10], "p50": densities[len(densities) // 2],
                                  "p90": densities[(len(densities) * 9) // 10]} if densities else None),
        "colors": measured_colors, "colorErrors": color_errors,
        "parts": parts, "partsAgainstDelivery": parts_delta,
        "junction": {"woodIslands": wood_islands, "radiusMm": reach, "triangles": len(normals),
                     "openEdges": junction_open, "maxDihedralDeg": worst_dihedral},
        "glb": glb_measures,
    }
    report["notes"] = notes
    write_report(out_dir, report)


main()
