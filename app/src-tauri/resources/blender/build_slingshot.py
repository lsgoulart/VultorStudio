"""VultorStudio · Atlas · construtor da familia estilingue (op build_slingshot).

Contrato em app/docs/BLENDER_WORKERS.md, item 6. Le a ficha aprovada, constroi as partes
editaveis sob VS_Sling_Root, gera a copia de entrega VS_Sling_LOD0 e grava source.blend,
prop.glb e report.json em outDir. Nada fora de outDir e tocado.
Uso: blender --background --factory-startup --disable-autoexec --python build_slingshot.py -- manifest.json
"""
import json
import math
import os
import re
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

OP = "build_slingshot"
RECIPE = "slingshot.v1"
SLOTS = ("wood", "leather", "metal", "gem", "band")
POINTS = ("top", "bottom", "leftTip", "rightTip", "fork", "grip")
SHADING = {  # metallic, roughness
    "wood": (0.0, 0.62),
    "leather": (0.0, 0.74),
    "metal": (1.0, 0.34),
    "gem": (0.0, 0.14),
    "band": (0.0, 0.52),
}
MM = 0.001  # a cena e metrica com scale_length 1: uma unidade Blender = 1 m
ROOT = "VS_Sling_Root"
DELIVERY = "VS_Sling_LOD0"
PARTS_COLLECTION = "VS_Sling_Partes"
DELIVERY_COLLECTION = "Entrega"
HEIGHT_TOL_MM = 1.0
SPAN_TOL_MM = 2.0
MAX_TRIANGLES = 5000  # teto da copia de entrega nesta receita, mesmo que a ficha permita mais
SEGMENT_FILL = 0.85  # trecho mais longo do esqueleto, em relacao a soma dos raios das suas pontas
HANDLE_RADII = ((0.0, 1.10), (0.30, 1.0), (0.66, 0.98), (1.0, 1.20))  # fracao do cabo, fator do raio da pega


class Refusal(Exception):
    """Recusa de dominio: vira ok=false no laudo, com codigo legivel."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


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
    if "brief" not in manifest:
        raise RuntimeError("manifesto sem brief")
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(value):
    return tuple(srgb_to_linear(int(value[i:i + 2], 16) / 255.0) for i in (1, 3, 5))


def decimal(value):
    """Numero com uma casa e virgula decimal, para mensagens ao diretor."""
    return ("%.1f" % value).replace(".", ",")


# ---------------------------------------------------------------- ficha


def read_brief(brief):
    """Valida a ficha e devolve as medidas em mm no referencial do apoio (X horizontal, Z para cima)."""
    if not isinstance(brief, dict):
        raise Refusal("brief_malformed", "Ficha ausente ou ilegível.")
    if brief.get("recipe") != RECIPE:
        raise Refusal("recipe_unsupported", "Receita não suportada. Esta versão só constrói a família slingshot.v1.")

    materials = brief.get("materials")
    colors = {}
    for key in SLOTS:
        value = materials.get(key) if isinstance(materials, dict) else None
        if not isinstance(value, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
            raise Refusal("brief_color_invalid", "Cor inválida para o material '%s'. Use #RRGGBB." % key)
        colors[key] = value.upper()

    height = brief.get("heightMm")
    if not is_number(height) or not 40.0 <= height <= 400.0:
        raise Refusal("brief_height_out_of_range", "Altura fora da faixa de 40 a 400 mm.")
    height = float(height)

    frame = brief.get("annotationFrame")
    if not isinstance(frame, dict) or not all(is_number(frame.get(k)) and frame.get(k) > 0 for k in ("width", "height")):
        raise Refusal("brief_malformed", "Quadro de anotação sem largura e altura válidas.")
    frame_w, frame_h = float(frame["width"]), float(frame["height"])
    points = brief.get("points")
    px = {}
    for key in POINTS:
        value = points.get(key) if isinstance(points, dict) else None
        if (not isinstance(value, (list, tuple)) or len(value) != 2
                or not all(is_number(c) and 0.0 <= c <= 1.0 for c in value)):
            raise Refusal("brief_malformed", "Marcação '%s' ausente ou fora do quadro." % key)
        px[key] = (float(value[0]) * frame_w, float(value[1]) * frame_h)

    if not px["top"][1] < px["fork"][1] < px["grip"][1] < px["bottom"][1]:
        raise Refusal("brief_invalid_order", "A ordem vertical precisa ser topo, bifurcação, pega e base.")
    if not px["leftTip"][0] < px["rightTip"][0]:
        raise Refusal("brief_invalid_order", "A ponta esquerda precisa ficar à esquerda da ponta direita.")
    if not px["leftTip"][0] < px["fork"][0] < px["rightTip"][0]:
        raise Refusal("brief_invalid_order", "A bifurcação precisa ficar entre as duas pontas.")
    for key in ("leftTip", "rightTip"):
        if not px["top"][1] <= px[key][1] < px["fork"][1]:
            raise Refusal("brief_invalid_order", "As pontas precisam ficar entre o topo e a bifurcação.")

    inferred = brief.get("inferred")
    if (not isinstance(inferred, dict) or not is_number(inferred.get("gripRadiusMm"))
            or not is_number(inferred.get("pouchDepthMm"))):
        raise Refusal("brief_malformed", "Estimativas de profundidade ausentes (raio da pega e bolsa).")
    grip_radius = float(inferred["gripRadiusMm"])
    pouch_depth = float(inferred["pouchDepthMm"])
    budget = brief.get("budget")
    if (not isinstance(budget, dict)
            or not all(isinstance(budget.get(k), int) and not isinstance(budget.get(k), bool) and budget.get(k) > 0
                       for k in ("triangles", "slots"))):
        raise Refusal("brief_malformed", "Orçamento de triângulos e slots ausente.")

    mm_per_px = height / (px["bottom"][1] - px["top"][1])
    gx, gy = px["grip"]
    mm = {key: Vector(((x - gx) * mm_per_px, 0.0, (gy - y) * mm_per_px)) for key, (x, y) in px.items()}

    arm_radius = 0.92 * grip_radius
    if not 0.02 * height <= grip_radius <= 0.11 * height:
        raise Refusal("brief_inferred_impractical",
                      "Raio da pega estimado em %s mm, fora da faixa praticável de %s a %s mm para esta altura."
                      % (decimal(grip_radius), decimal(0.02 * height), decimal(0.11 * height)))
    if not 0.0 <= pouch_depth <= 4.0 * grip_radius:
        raise Refusal("brief_inferred_impractical",
                      "Profundidade da bolsa estimada em %s mm, fora da faixa praticável de 0 a %s mm."
                      % (decimal(pouch_depth), decimal(4.0 * grip_radius)))
    if mm["top"].z - max(mm["leftTip"].z, mm["rightTip"].z) < 0.5 * arm_radius:
        raise Refusal("brief_invalid_order",
                      "O topo precisa ficar pelo menos %s mm acima dos centros das pontas (meia espessura do braço)."
                      % decimal(0.5 * arm_radius))
    # Vao da ficha: abertura horizontal entre os centros das pontas.
    span = mm["rightTip"].x - mm["leftTip"].x
    rise = min(mm["leftTip"].z, mm["rightTip"].z) - mm["fork"].z
    if span < 4.2 * arm_radius:
        raise Refusal("brief_span_impractical",
                      "Vão de %s mm estreito demais para dois braços com a espessura estimada (mínimo %s mm)."
                      % (decimal(span), decimal(4.2 * arm_radius)))
    if span > 2.0 * height:
        raise Refusal("brief_span_impractical", "Vão largo demais: passa de duas vezes a altura da peça.")
    if rise < 3.0 * arm_radius:
        raise Refusal("brief_span_impractical",
                      "Pontas baixas demais: precisam ficar pelo menos %s mm acima da bifurcação para abrir os braços."
                      % decimal(3.0 * arm_radius))
    handle = (mm["fork"] - mm["grip"]).length + (mm["grip"] - mm["bottom"]).length
    if handle < 4.5 * grip_radius:
        raise Refusal("brief_inferred_impractical",
                      "Cabo de %s mm curto demais para o raio da pega estimado (mínimo %s mm)."
                      % (decimal(handle), decimal(4.5 * grip_radius)))

    return {
        "height": height, "mmPerPx": mm_per_px, "mm": mm, "colors": colors,
        "gripRadius": grip_radius, "armRadius": arm_radius, "pouchDepth": pouch_depth,
        "budget": {"triangles": budget["triangles"], "slots": budget["slots"]},
        "span": span, "rise": rise, "handle": handle,
        "frame": {"centerMm": [(frame_w / 2.0 - gx) * mm_per_px, 0.0, (gy - frame_h / 2.0) * mm_per_px],
                  "widthMm": frame_w * mm_per_px, "heightMm": frame_h * mm_per_px},
    }


# ---------------------------------------------------------------- utilidades de cena


def make_material(name, hex_color):
    metallic, roughness = SHADING[name]
    color = hex_to_linear(hex_color)
    mat = bpy.data.materials.new(name)
    if not mat.node_tree:
        mat.use_nodes = True
    tree = mat.node_tree
    node = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if node is None:
        tree.nodes.clear()
        output = tree.nodes.new("ShaderNodeOutputMaterial")
        node = tree.nodes.new("ShaderNodeBsdfPrincipled")
        tree.links.new(node.outputs["BSDF"], output.inputs["Surface"])
    node.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    node.inputs["Metallic"].default_value = metallic
    node.inputs["Roughness"].default_value = roughness
    mat.diffuse_color = (color[0], color[1], color[2], 1.0)
    mat.metallic = metallic
    mat.roughness = roughness
    mat.use_backface_culling = True
    return mat


def evaluated_bmesh(obj):
    """Malha avaliada do objeto, em coordenadas de mundo e em mm."""
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    evaluated.to_mesh_clear()
    bm.transform(Matrix.Scale(1.0 / MM, 4) @ obj.matrix_world)
    return bm


def cut_segments(bm, co, no):
    """Arestas da secao da malha pelo plano (co, no), em mm."""
    work = bm.copy()
    result = bmesh.ops.bisect_plane(work, geom=work.verts[:] + work.edges[:] + work.faces[:], dist=1e-7,
                                    plane_co=co, plane_no=no, clear_inner=False, clear_outer=False)
    segments = [(e.verts[0].co.copy(), e.verts[1].co.copy())
                for e in result["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
    work.free()
    return segments


def section_center(segments, keep):
    """Centroide do contorno da secao, ponderado pelo comprimento das arestas."""
    total = 0.0
    acc = Vector((0.0, 0.0, 0.0))
    for a, b in segments:
        mid = (a + b) * 0.5
        if keep(mid):
            length = (b - a).length
            acc += mid * length
            total += length
    if total <= 0.0:
        raise RuntimeError("secao vazia na medicao da madeira")
    return acc / total


def section_radius(bm, center, axis, reach):
    """Raio medio dos vertices da secao perpendicular ao eixo, perto do centro dado."""
    distances = [(p - center).length for seg in cut_segments(bm, center, axis) for p in seg
                 if (p - center).length <= reach]
    if not distances:
        raise RuntimeError("secao vazia na medicao do raio")
    return sum(distances) / len(distances)


def polyline_at(points, fraction):
    """Ponto e tangente unitaria na fracao dada do comprimento da polilinha."""
    lengths = [(b - a).length for a, b in zip(points, points[1:])]
    target = max(0.0, min(1.0, fraction)) * sum(lengths)
    for index, length in enumerate(lengths):
        if target <= length or index == len(lengths) - 1:
            a, b = points[index], points[index + 1]
            return a.lerp(b, target / length), (b - a).normalized()
        target -= length
    raise RuntimeError("polilinha vazia")


def bezier(p0, p1, p2, p3, t):
    u = 1.0 - t
    return p0 * (u * u * u) + p1 * (3.0 * u * u * t) + p2 * (3.0 * u * t * t) + p3 * (t * t * t)


def new_object(name, mesh, collection, root, material, matrix=None):
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    if matrix is not None:
        obj.matrix_world = matrix
    obj.parent = root
    mesh.materials.append(material)
    return obj


def frame_matrix(location_mm, z_axis, y_hint, tilt=0.0):
    """Matriz com o Z local no eixo dado e o Y local o mais perto possivel de y_hint.

    A inclinacao opcional gira em torno do Y local.
    """
    z = z_axis.normalized()
    y = (y_hint - z * y_hint.dot(z)).normalized()
    x = y.cross(z)
    rotation = Matrix((x, y, z)).transposed().to_4x4()
    return Matrix.Translation(location_mm * MM) @ rotation @ Matrix.Rotation(tilt, 4, "Y")


# ---------------------------------------------------------------- partes


def interpolate(knots, at):
    """Valor linear por trechos em uma lista crescente de pares (posicao, valor)."""
    for (a, value_a), (b, value_b) in zip(knots, knots[1:]):
        if at <= b:
            return value_a + (value_b - value_a) * (at - a) / (b - a)
    return knots[-1][1]


def segment_count(path, radius_at):
    """Menor numero de trechos iguais sem nenhum acima de SEGMENT_FILL x a soma dos raios das pontas."""
    count = 1
    while True:
        stops = [polyline_at(path, i / count)[0] for i in range(count + 1)]
        if all((b - a).length <= SEGMENT_FILL * (radius_at(i / count) + radius_at((i + 1) / count))
               for i, (a, b) in enumerate(zip(stops, stops[1:]))):
            return count
        count += 1


def wood_skeleton(sheet, tune, counts=None):
    """Esqueleto do corpo em Y. Devolve vertices (mm), raios (mm), arestas, eixos das pontas e trechos.

    O Skin acrescenta um quadro em toda aresta mais longa que a soma dos raios das suas pontas. Para a
    topologia nao saltar durante a calibracao, cada trecho fica abaixo desse limite com folga e a
    contagem de trechos, calculada na primeira chamada, e reaproveitada nas seguintes.
    """
    mm = sheet["mm"]
    r = sheet["gripRadius"] * tune["radius"]
    ra = sheet["armRadius"] * tune["radius"]
    up_axis = (mm["grip"] - mm["bottom"]).normalized()
    lower = (mm["grip"] - mm["bottom"]).length / sheet["handle"]
    verts = [mm["bottom"] - up_axis * tune["bottom"]]
    radii = [r * HANDLE_RADII[0][1]]
    edges = []
    used = {}

    def add_leg(key, first, path, radius_at):
        """Acrescenta um trecho do esqueleto a partir do vertice 'first' e devolve o indice do ultimo."""
        count = counts[key] if counts else segment_count(path, radius_at)
        used[key] = count
        for i in range(1, count + 1):
            verts.append(polyline_at(path, i / count)[0])
            radii.append(radius_at(i / count))
            edges.append((first if i == 1 else len(verts) - 2, len(verts) - 1))
        return len(verts) - 1

    grip_index = add_leg("lower", 0, [verts[0], mm["grip"]], lambda s: r * interpolate(HANDLE_RADII, s * lower))
    fork_index = add_leg("upper", grip_index, [mm["grip"], mm["fork"]],
                         lambda s: r * interpolate(HANDLE_RADII, lower + s * (1.0 - lower)))
    extension = mm["top"].z - max(mm["leftTip"].z, mm["rightTip"].z)
    arms = {}
    for side, key in ((-1, "leftTip"), (1, "rightTip")):
        tip = mm[key] + Vector((tune["dx"][side], 0.0, 0.0))
        chord = mm[key] - mm["fork"]
        lean = min(0.35 * math.atan2(abs(chord.x), chord.z), math.radians(20.0))
        end_axis = Vector((math.sin(lean) * side, 0.0, math.cos(lean)))
        start = tip - end_axis * (1.4 * sheet["armRadius"])
        reach = start - mm["fork"]
        start_angle = min(math.atan2(abs(reach.x), reach.z) + math.radians(24.0), math.radians(66.0))
        start_axis = Vector((math.sin(start_angle) * side, 0.0, math.cos(start_angle)))
        p1 = mm["fork"] + start_axis * (0.40 * reach.length)
        p2 = start - end_axis * (0.40 * reach.length)
        curve = [bezier(mm["fork"], p1, p2, start, i / 16.0) for i in range(17)]
        start_index = add_leg((side, "curve"), fork_index, curve,
                              lambda s: interpolate(((0.0, 1.20 * r), (0.46, ra), (1.0, 0.97 * ra)), s))
        end = tip + end_axis * (extension / end_axis.z + tune["top"][side])
        add_leg((side, "end"), start_index, [start, end], lambda s: ra * (0.97 + 0.08 * s))
        arms[side] = {"axis": end_axis, "target_top": mm[key].z + extension}
    return verts, radii, edges, arms, used


def build_wood(sheet, collection, root, material, levels):
    """Corpo em Y: esqueleto + Skin + Subdivision, calibrado pela malha avaliada."""
    mm = sheet["mm"]
    tune = {"radius": 1.0 / 0.912, "bottom": 1.5, "top": {-1: 0.8, 1: 0.8}, "dx": {-1: 0.0, 1: 0.0}}
    verts, radii, edges, arms, counts = wood_skeleton(sheet, tune)
    mesh = bpy.data.meshes.new("VS_Sling_Wood")
    mesh.from_pydata([tuple(v * MM) for v in verts], edges, [])
    obj = new_object("VS_Sling_Wood", mesh, collection, root, material)
    skin = obj.modifiers.new("Skin", "SKIN")
    skin.use_smooth_shade = True
    skin.use_x_symmetry = False
    skin.use_y_symmetry = False
    skin.use_z_symmetry = False
    skin.branch_smoothing = 0.0
    subdivision = obj.modifiers.new("Subdivision", "SUBSURF")
    subdivision.levels = levels
    subdivision.render_levels = levels

    up_axis = polyline_at([mm["bottom"], mm["grip"], mm["fork"]], 0.0)[1]
    grip_axis = (mm["fork"] - mm["bottom"]).normalized()
    middle_x = 0.5 * (mm["leftTip"].x + mm["rightTip"].x)
    tips = {-1: mm["leftTip"], 1: mm["rightTip"]}
    bm = None
    centers = {}
    sizes = []
    tune_radius = True
    for _ in range(12):
        verts, radii, edges, arms, counts = wood_skeleton(sheet, tune, counts)
        layer = mesh.skin_vertices[0].data
        for index, (point, radius) in enumerate(zip(verts, radii)):
            mesh.vertices[index].co = point * MM
            layer[index].radius = (radius * MM, radius * MM)
            layer[index].use_root = index == 0
        mesh.update()
        obj.update_tag()
        if bm is not None:
            bm.free()
        bm = evaluated_bmesh(obj)
        # Junto da bifurcacao o Skin funde cantos de quadros vizinhos a menos de um raio um do outro. Se o
        # ajuste do raio faz a malha alternar entre os dois estados, nao existe ponto fixo: o raio fica como esta.
        sizes.append(len(bm.verts))
        if len(sizes) >= 3 and sizes[-1] == sizes[-3] != sizes[-2]:
            tune_radius = False

        error = min(v.co.z for v in bm.verts) - mm["bottom"].z
        tune["bottom"] += error / up_axis.z
        worst = abs(error)
        grip_radius = section_radius(bm, mm["grip"], grip_axis, 2.5 * sheet["gripRadius"])
        if tune_radius:
            tune["radius"] *= sheet["gripRadius"] / grip_radius
            worst = max(worst, abs(grip_radius - sheet["gripRadius"]))
        for side in (-1, 1):
            tip = tips[side]
            limit = mm["fork"].x + 0.25 * (tip.x - mm["fork"].x)
            top = max(v.co.z for v in bm.verts if (v.co.x - limit) * side > 0.0)
            error = arms[side]["target_top"] - top
            tune["top"][side] += error / arms[side]["axis"].z
            worst = max(worst, abs(error))
            segments = cut_segments(bm, Vector((0.0, 0.0, tip.z)), Vector((0.0, 0.0, 1.0)))
            centers[side] = section_center(segments, lambda p, s=side: (p.x - middle_x) * s > 0.0)
            error = tip.x - centers[side].x
            tune["dx"][side] += error
            worst = max(worst, abs(error))
        if worst < 0.004:
            break
    return obj, bm, arms, centers, grip_radius


def build_ring(name, profile, steps, collection, root, material, matrix):
    """Anel fechado: perfil no plano XZ local + modificador Screw em torno do Z local."""
    mesh = bpy.data.meshes.new(name)
    count = len(profile)
    mesh.from_pydata([(radius * MM, 0.0, z * MM) for radius, z in profile],
                     [(i, (i + 1) % count) for i in range(count)], [])
    obj = new_object(name, mesh, collection, root, material, matrix)
    screw = obj.modifiers.new("Screw", "SCREW")
    screw.axis = "Z"
    screw.angle = 2.0 * math.pi
    screw.screw_offset = 0.0
    screw.iterations = 1
    screw.steps = steps
    screw.render_steps = steps
    screw.use_merge_vertices = True
    screw.merge_threshold = 1e-6
    screw.use_smooth_shade = True
    screw.use_normal_calculate = True
    return obj


def build_band(name, points, radii, half_width, half_thickness, collection, root, material):
    """Tira elastica chata: curva Bezier com extrusao e bevel, a face larga voltada para a frente."""
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.twist_mode = "Z_UP"
    curve.resolution_u = 4
    curve.render_resolution_u = 4
    curve.bevel_mode = "ROUND"
    curve.extrude = (half_width - half_thickness) * MM
    curve.bevel_depth = half_thickness * MM
    curve.bevel_resolution = 0
    curve.use_fill_caps = True
    curve.fill_mode = "FULL"
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for bezier_point, point, radius in zip(spline.bezier_points, points, radii):
        bezier_point.co = point * MM
        bezier_point.handle_left_type = "AUTO"
        bezier_point.handle_right_type = "AUTO"
        bezier_point.radius = radius
    return new_object(name, curve, collection, root, material)


def pouch_point(width, height, droop, bulge, u, v):
    """Ponto da folha da bolsa em mm, no referencial local da bolsa. u e v em [-1, 1]."""
    half = 0.5 * height * (1.0 - 0.16 * u * u)
    return Vector((0.5 * width * u,
                   -bulge * (1.0 - u * u) * (1.0 - 0.5 * v * v),
                   v * half - droop * (1.0 - u * u)))


def build_pouch(name, center, width, height, droop, bulge, thickness, collection, root, material):
    """Bolsa: folha curva + Solidify + Subdivision nivel 1."""
    columns, rows = 4, 2
    verts = []
    for j in range(rows + 1):
        for i in range(columns + 1):
            verts.append(tuple(pouch_point(width, height, droop, bulge,
                                           2.0 * i / columns - 1.0, 2.0 * j / rows - 1.0) * MM))
    faces = []
    for j in range(rows):
        for i in range(columns):
            a = j * (columns + 1) + i
            faces.append((a, a + 1, a + columns + 2, a + columns + 1))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj = new_object(name, mesh, collection, root, material, Matrix.Translation(center * MM))
    solidify = obj.modifiers.new("Solidify", "SOLIDIFY")
    solidify.thickness = thickness * MM
    solidify.offset = 0.0
    solidify.use_rim = True
    solidify.use_even_offset = True
    subdivision = obj.modifiers.new("Subdivision", "SUBSURF")
    subdivision.levels = 1
    subdivision.render_levels = 1
    return obj


def build_gem(name, radius, back, girdle, table, collection, root, material, matrix):
    """Gema facetada: malha fechada de oito lados, com o Z local apontando para a frente."""
    sides = 8
    rings = ((0.55 * radius, back), (radius, girdle), (0.52 * radius, table))
    verts = []
    for ring_radius, z in rings:
        for k in range(sides):
            angle = 2.0 * math.pi * (k + 0.5) / sides
            verts.append((ring_radius * math.cos(angle) * MM, ring_radius * math.sin(angle) * MM, z * MM))
    faces = [tuple(reversed(range(sides)))]
    for ring in range(2):
        for k in range(sides):
            a = ring * sides + k
            b = ring * sides + (k + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    faces.append(tuple(range(2 * sides, 3 * sides)))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    return new_object(name, mesh, collection, root, material, matrix)


def build_parts(sheet, collection, root, materials, levels):
    """Cria todas as partes editaveis. Devolve as partes, os centros medidos das pontas e o raio da pega."""
    mm = sheet["mm"]
    r = sheet["gripRadius"]
    ra = sheet["armRadius"]
    k = r / 9.0  # escala dos ornamentos em relacao a pega nominal
    parts = []

    wood, wood_bm, arms, centers, grip_radius = build_wood(sheet, collection, root, materials["wood"], levels)
    parts.append((wood, "rigid", "wood", "Esqueleto + Skin + Subdivision"))

    handle = [mm["bottom"], mm["grip"], mm["fork"]]
    world_y = Vector((0.0, 1.0, 0.0))
    world_z = Vector((0.0, 0.0, 1.0))
    front = Vector((0.0, -1.0, 0.0))

    def station(fraction):
        point, axis = polyline_at(handle, fraction)
        return point, axis, section_radius(wood_bm, point, axis, 2.6 * r)

    # Medidas da gema e do engaste: o colar encosta por baixo do engaste.
    gem_radius = 0.56 * r
    seat_outer = 1.47 * gem_radius
    lip = 1.8 * k
    collar_half = 2.4 * k
    ring_half = 1.9 * k
    collar_at = 1.0 - (1.25 * seat_outer + collar_half - 0.4 * k) / sheet["handle"]
    ring_at = 0.15

    # Anel metalico inferior e colar superior.
    for name, fraction, half in (("VS_Sling_Ring_Lower", ring_at, ring_half),
                                 ("VS_Sling_Ring_Upper", collar_at, collar_half)):
        point, axis, radius = station(fraction)
        inner, outer = radius - 0.9 * k, radius + 1.8 * k
        profile = [(inner, -half), (outer - 0.8 * k, -half), (outer, 0.0), (outer - 0.8 * k, half), (inner, half)]
        obj = build_ring(name, profile, 16, collection, root, materials["metal"], frame_matrix(point, axis, world_y))
        parts.append((obj, "rigid", "metal", "Perfil + Screw"))

    # Faixas de couro na pega: aneis inclinados e sobrepostos, lidos como uma tira enrolada em espiral.
    low = ring_at + (ring_half + 0.3 * k) / sheet["handle"]
    high = collar_at - (collar_half + 0.3 * k) / sheet["handle"]
    zone = (high - low) * sheet["handle"]
    count = max(2, min(6, round(zone / (0.95 * r))))
    pitch = zone / count
    tilt = math.radians(9.0)
    for index in range(count):
        point, axis, radius = station(low + (index + 0.5) * (high - low) / count)
        half = 0.5 * pitch / math.cos(tilt) + 0.45 * k
        inner = radius - 1.0 * k
        chamfer = min(0.8 * k, 0.3 * half)
        profile = [(inner, -half), (radius + 2.0 * k, -half + chamfer), (radius + 1.15 * k, half - chamfer), (inner, half)]
        obj = build_ring("VS_Sling_Leather_%02d" % (index + 1), profile, 14, collection, root,
                         materials["leather"], frame_matrix(point, axis, world_y, tilt))
        parts.append((obj, "flexible", "leather", "Perfil + Screw"))

    # Amarracao do elastico em cada ponta, com tres voltas.
    coil = 3.0 * k
    tips = {}
    for side, name in ((-1, "VS_Sling_Tip_L"), (1, "VS_Sling_Tip_R")):
        axis = arms[side]["axis"]
        center = centers[side].copy()
        limit = mm["fork"].x + 0.5 * (center.x - mm["fork"].x)
        top = max(v.co.z for v in wood_bm.verts if (v.co.x - limit) * side > 0.0)
        room = (top - center.z) / axis.z
        # A amarracao abraca o trecho cilindrico: desce quando o braco termina logo acima do centro da ponta.
        center -= axis * max(0.0, 1.5 * coil + 0.6 * ra - room)
        radius = section_radius(wood_bm, center, axis, 2.2 * ra)
        inner, valley, outer = radius - 0.9 * k, radius + 1.1 * k, radius + 2.2 * k
        profile = [(inner, -1.5 * coil), (outer, -coil), (valley, -0.5 * coil), (outer, 0.0),
                   (valley, 0.5 * coil), (outer, coil), (inner, 1.5 * coil)]
        obj = build_ring(name, profile, 12, collection, root, materials["band"], frame_matrix(center, axis, world_y))
        parts.append((obj, "flexible", "band", "Perfil + Screw"))
        tips[side] = (center, axis, radius)

    # Bolsa de couro entre as pontas e as duas tiras elasticas.
    span = sheet["span"]
    middle = (centers[-1] + centers[1]) * 0.5
    room = span - 2.1 * ra  # folga entre os bracos na altura das pontas
    smallest = 1.2 * r
    width = max(min(max(0.38 * span, 2.6 * r), 5.2 * r, room - 0.6 * r), smallest)
    bulge, thickness = 2.2 * k, 2.8 * k
    # A bolsa cabe entre a madeira e a linha das pontas: raios descem sobre a largura dela ate a madeira,
    # e ela encolhe enquanto nao couber. A linha das pontas vence: a bolsa nunca passa do topo da peca.
    tree = BVHTree.FromBMesh(wood_bm)
    sky = mm["top"].z + 10.0 * r
    while True:
        height, droop = 0.46 * width, 0.09 * width
        hits = [tree.ray_cast(Vector((middle.x + at * width, 0.0, sky)), Vector((0.0, 0.0, -1.0)))[0]
                for at in (-0.5, -0.25, 0.0, 0.25, 0.5)]
        base = max((hit.z for hit in hits if hit is not None), default=mm["fork"].z) + 0.4 * r
        if base + height + droop <= middle.z or width <= smallest:
            break
        width = max(smallest, min(0.9 * width, (middle.z - base) / 0.55))
    lowest = base + 0.5 * height + droop
    pouch_center = Vector((middle.x, -sheet["pouchDepth"],
                           min(max(middle.z - 0.13 * span, lowest), middle.z - 0.5 * height)))
    pouch = build_pouch("VS_Sling_Pouch", pouch_center, width, height, droop, bulge, thickness,
                        collection, root, materials["leather"])
    parts.append((pouch, "flexible", "leather", "Folha + Solidify + Subdivision"))
    for side, name in ((-1, "VS_Sling_Band_L"), (1, "VS_Sling_Band_R")):
        center, axis, radius = tips[side]
        out = (Vector((-side, 0.0, 0.0)) * 0.72 + front * 0.69).normalized()
        start = center + out * (0.85 * radius) - axis * (0.35 * coil)
        end = pouch_center + pouch_point(width, height, droop, bulge, 0.82 * side, 0.0)
        sag = start.lerp(end, 0.5) + Vector((0.0, -0.8 * k, -0.045 * span))
        obj = build_band(name, [start, sag, end], [1.0, 1.0, 0.5], 2.7 * k, 1.1 * k,
                         collection, root, materials["band"])
        parts.append((obj, "flexible", "band", "Curva Bezier + extrusão e bevel"))

    # Gema na bifurcacao, voltada para a frente, com engaste metalico.
    hit = tree.ray_cast(Vector((mm["fork"].x, -1000.0, mm["fork"].z)), Vector((0.0, 1.0, 0.0)))
    if hit[0] is None:
        raise RuntimeError("a frente da bifurcacao nao foi encontrada")
    seat_matrix = frame_matrix(hit[0], front, world_z) @ Matrix.Diagonal((1.0, 1.25, 1.0, 1.0))
    seat_profile = [(0.72 * gem_radius, -3.4 * k), (seat_outer, -3.4 * k),
                    (seat_outer - 0.16 * gem_radius, lip), (0.84 * gem_radius, lip)]
    seat = build_ring("VS_Sling_Gem_Seat", seat_profile, 16, collection, root, materials["metal"], seat_matrix)
    parts.append((seat, "rigid", "metal", "Perfil + Screw"))
    gem = build_gem("VS_Sling_Gem", gem_radius, -2.2 * k, 0.55 * lip, lip + 2.4 * k,
                    collection, root, materials["gem"], seat_matrix)
    parts.append((gem, "rigid", "gem", "Malha facetada"))

    wood_bm.free()
    return parts, centers, grip_radius


def orient_parts(parts):
    """Garante normais para fora em cada parte, pelo volume com sinal da malha avaliada."""
    for obj, _kind, _material, _editable in parts:
        for attempt in range(2):
            bm = evaluated_bmesh(obj)
            volume = bm.calc_volume(signed=True)
            bm.free()
            if volume > 0.0:
                break
            screw = next((m for m in obj.modifiers if m.type == "SCREW"), None)
            solidify = next((m for m in obj.modifiers if m.type == "SOLIDIFY"), None)
            if attempt == 0 and screw is not None:
                screw.use_normal_flip = not screw.use_normal_flip
            elif attempt == 0 and solidify is not None:
                solidify.use_flip_normals = not solidify.use_flip_normals
            else:
                raise RuntimeError("parte com volume nao positivo: " + obj.name)


# ---------------------------------------------------------------- entrega


def build_delivery(parts, collection, materials):
    """Copia de entrega: partes avaliadas, unidas em um objeto, trianguladas e com UV."""
    slot_index = {name: index for index, name in enumerate(SLOTS)}
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    joined = bmesh.new()
    for obj, _kind, _material, _editable in parts:
        mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
        mesh.transform(obj.matrix_world)
        local = [slot_index[m.name] for m in mesh.materials]
        part = bmesh.new()
        part.from_mesh(mesh)
        if obj.type == "CURVE":
            # A malha de uma curva traz as tampas com vertices proprios: soldar os coincidentes desta parte.
            bmesh.ops.remove_doubles(part, verts=part.verts[:], dist=1e-7)
        for face in part.faces:
            face.material_index = local[face.material_index]
        part.to_mesh(mesh)
        part.free()
        joined.from_mesh(mesh)
        bpy.data.meshes.remove(mesh)
    bmesh.ops.triangulate(joined, faces=joined.faces[:], quad_method="BEAUTY", ngon_method="BEAUTY")
    mesh = bpy.data.meshes.new(DELIVERY)
    joined.to_mesh(mesh)
    joined.free()
    for name in SLOTS:
        mesh.materials.append(materials[name])
    obj = bpy.data.objects.new(DELIVERY, mesh)
    collection.objects.link(obj)

    view_layer = bpy.context.view_layer
    for other in view_layer.objects:
        other.select_set(False)
    obj.select_set(True)
    view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh.update()
    return obj


def export_glb(obj, path):
    view_layer = bpy.context.view_layer
    for other in view_layer.objects:
        other.select_set(False)
    obj.select_set(True)
    view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=True,
        export_animations=False, export_cameras=False, export_lights=False, export_extras=False,
        export_materials="EXPORT", export_texcoords=True, export_normals=True, export_tangents=False,
        export_skins=False, export_morph=False,
        export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False)


def rounded(vector, digits=4):
    return [round(float(c), digits) for c in vector]


def build_scene(sheet, levels):
    """Monta a cena do zero, com o nivel de subdivisao dado para o corpo."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    parts_collection = bpy.data.collections.new(PARTS_COLLECTION)
    delivery_collection = bpy.data.collections.new(DELIVERY_COLLECTION)
    scene.collection.children.link(parts_collection)
    scene.collection.children.link(delivery_collection)
    root = bpy.data.objects.new(ROOT, None)
    root.empty_display_type = "PLAIN_AXES"
    root.empty_display_size = 1.2 * sheet["gripRadius"] * MM
    parts_collection.objects.link(root)
    materials = {name: make_material(name, sheet["colors"][name]) for name in SLOTS}
    parts, centers, grip_radius = build_parts(sheet, parts_collection, root, materials, levels)
    orient_parts(parts)
    delivery = build_delivery(parts, delivery_collection, materials)
    delivery.data.calc_loop_triangles()
    return parts, centers, grip_radius, delivery, delivery_collection


def scrub_ui_paths():
    """A interface que o Blender salva junto com o arquivo guarda a pasta Documentos do usuario no
    seletor de arquivos. Troca por um caminho neutro: o fonte entregue nao carrega caminho local."""
    for screen in bpy.data.screens:
        for area in screen.areas:
            for space in area.spaces:
                if space.type == "FILE_BROWSER" and space.params is not None:
                    space.params.directory = b"/" * 1000  # cobre o texto antigo inteiro no buffer
                    space.params.directory = b"//"


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string,
              "error": None, "files": {}}
    try:
        sheet = read_brief(manifest["brief"])

        # O corpo sai com dois niveis de subdivisao; se estourar o orcamento da ficha, tenta com um.
        ceiling = min(sheet["budget"]["triangles"], MAX_TRIANGLES)
        for levels in (2, 1):
            parts, centers, grip_radius, delivery, delivery_collection = build_scene(sheet, levels)
            mesh = delivery.data
            triangles = len(mesh.loop_triangles)
            slots = len(delivery.material_slots)
            if triangles <= ceiling and slots <= sheet["budget"]["slots"]:
                break
        else:
            raise Refusal("brief_budget_unreachable",
                          "A receita precisa de %d triângulos e %d slots, acima do orçamento de %d e %d."
                          % (triangles, slots, ceiling, sheet["budget"]["slots"]))
        low = [min(v.co[axis] for v in mesh.vertices) / MM for axis in range(3)]
        high = [max(v.co[axis] for v in mesh.vertices) / MM for axis in range(3)]
        height = high[2] - low[2]
        span = centers[1].x - centers[-1].x
        if abs(height - sheet["height"]) > 0.5 * HEIGHT_TOL_MM or abs(span - sheet["span"]) > 0.5 * SPAN_TOL_MM:
            raise RuntimeError("a construcao nao convergiu: altura %.3f mm, vao %.3f mm" % (height, span))

        # O GLB sai da copia de entrega. No fonte ela fica guardada e fora do render:
        # cada superficie e renderizada uma unica vez, a partir das partes editaveis.
        export_glb(delivery, os.path.join(out_dir, "prop.glb"))
        delivery.select_set(False)
        delivery.hide_render = True
        delivery_collection.hide_render = True
        delivery_collection.hide_viewport = True
        scrub_ui_paths()
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, "source.blend"), check_existing=False)
        for name in ("source.blend", "prop.glb"):
            if not os.path.isfile(os.path.join(out_dir, name)):
                raise RuntimeError("arquivo nao gravado: " + name)

        mm = sheet["mm"]
        report["ok"] = True
        report["files"] = {"source": "source.blend", "glb": "prop.glb"}
        report["measured"] = {"heightMm": height, "spanMm": span, "depthMm": high[1] - low[1],
                              "widthMm": high[0] - low[0], "triangles": triangles, "slots": slots,
                              "bboxMm": {"min": rounded(low), "max": rounded(high)}}
        report["derived"] = {"mmPerPx": sheet["mmPerPx"], "spanMm": sheet["span"],
                             "pointsMm": {key: [round(mm[key].x, 6), round(mm[key].z, 6)] for key in POINTS}}
        report["provenance"] = (
            [{"param": "heightMm", "value": sheet["height"], "source": "ficha"},
             {"param": "points", "value": "seis marcações da vista frontal", "source": "ficha"}]
            + [{"param": "materials." + name, "value": sheet["colors"][name], "source": "ficha"} for name in SLOTS]
            + [{"param": "gripRadiusMm", "value": sheet["gripRadius"], "source": "estimado"},
               {"param": "pouchDepthMm", "value": sheet["pouchDepth"], "source": "estimado"},
               {"param": "armRadiusMm", "value": round(sheet["armRadius"], 4), "source": "receita"},
               {"param": "subdivisão do corpo", "value": levels, "source": "receita"},
               {"param": "ornamentos", "value": "anéis, faixas, amarração, gema e bolsa proporcionais ao raio da pega",
                "source": "receita"},
               {"param": "metallic/roughness",
                "value": ", ".join("%s %g/%g" % ((name,) + SHADING[name]) for name in SLOTS), "source": "receita"}])
        report["parts"] = [{"name": obj.name, "kind": kind, "material": material, "editable": editable}
                           for obj, kind, material, editable in parts]
        report["tipCentersMm"] = {"left": rounded(centers[-1]), "right": rounded(centers[1])}
        report["frame"] = sheet["frame"]
        report["layout"] = {"root": ROOT, "partsCollection": PARTS_COLLECTION,
                            "deliveryCollection": DELIVERY_COLLECTION, "deliveryObject": DELIVERY,
                            "renderVisible": "parts"}
        report["limitations"] = [
            "Verso e profundidade são estimados: a ficha só traz a vista frontal.",
            "Seções do corpo são circulares, com o raio estimado da pega.",
            "Cores sólidas, sem textura e sem bake: não há malha de alta resolução.",
            "UV automática, válida para texturização futura, sem otimização de costuras.",
            "No source.blend o render mostra as partes editáveis; a coleção Entrega fica oculta e fora do render.",
            "A cópia de entrega não acompanha edições das partes: é preciso construir de novo.",
        ]
        if levels < 2:
            report["limitations"].append(
                "Corpo com um nível de subdivisão a menos, para caber no orçamento de triângulos da ficha.")
        drift = grip_radius / sheet["gripRadius"] - 1.0
        if abs(drift) > 0.01:
            report["limitations"].append(
                "Raio da pega %s%% %s dos %s mm estimados: com a bifurcação tão perto da pega a junção muda de "
                "forma e o raio não fecha no valor exato. Altura e vão não mudam."
                % (decimal(abs(drift) * 100.0), "acima" if drift > 0.0 else "abaixo", decimal(sheet["gripRadius"])))
    except Refusal as refusal:
        report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string,
                  "error": {"code": refusal.code, "message": refusal.message}, "files": {}}
    write_report(out_dir, report)


main()
