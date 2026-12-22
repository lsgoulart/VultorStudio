"""VultorStudio · gerador de cenas de teste (op make_fixture).

Somente para testes e para gerar o exemplo empacotado. Nunca e chamado pelo aplicativo.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python make_fixture.py -- manifest.json
Manifesto: {schemaVersion:1, op:"make_fixture", outDir, variant, fileName}
Variantes: sling_calibration, lantern_offset, two_candidates, fused, deformed, animated, impediments, textured.
Duas gravam um arquivo a mais ao lado da cena e o referenciam por caminho relativo:
impediments grava <fileName sem extensao>_lib.blend (biblioteca externa) e
textured grava <fileName sem extensao>_tex/madeira.png (textura de imagem).
"""
import json
import math
import os
import re
import sys

import bpy
from mathutils import Euler, Matrix, Vector

OP = "make_fixture"


def read_manifest():
    if "--" not in sys.argv:
        raise RuntimeError("manifesto ausente")
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 1:
        raise RuntimeError("esperado um unico argumento: manifest.json")
    with open(args[0], "r", encoding="utf8") as handle:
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


# ---------------------------------------------------------------- geometria


class Builder:
    """Acumula tubos varridos. Cada tubo e uma ilha fechada com UV propria em uma celula do atlas."""

    GRID = 12

    def __init__(self, unit_per_mm):
        self.k = unit_per_mm
        self.verts = []
        self.faces = []
        self.mats = []
        self.smooth = []
        self.uvs = []
        self.cell = 0

    def _cell(self):
        g = self.GRID
        index = self.cell
        self.cell += 1
        if index >= g * g:
            raise RuntimeError("atlas de UV cheio")
        pad = 0.06 / g
        return (index % g) / g + pad, (index // g) / g + pad, 1.0 / g - 2 * pad

    def tube(self, points, radii, mat, segments=16):
        """Varre aneis ao longo de `points` (mm) com raio por ponto e fecha as pontas com tampas."""
        pts = [Vector(p) for p in points]
        n = len(pts)
        tangents = []
        for j in range(n):
            t = pts[min(j + 1, n - 1)] - pts[max(j - 1, 0)]
            t.normalize()
            tangents.append(t)
        helper = Vector((0.0, 1.0, 0.0)) if abs(tangents[0].y) < 0.9 else Vector((1.0, 0.0, 0.0))
        u = helper.cross(tangents[0])
        base = len(self.verts)
        x0, y0, size = self._cell()
        for j in range(n):
            if j:
                axis = tangents[j - 1].cross(tangents[j])
                if axis.length > 1e-9:
                    u = Matrix.Rotation(tangents[j - 1].angle(tangents[j]), 3, axis.normalized()) @ u
            u = u - tangents[j] * u.dot(tangents[j])
            u.normalize()
            v = tangents[j].cross(u)
            for k in range(segments):
                theta = 2.0 * math.pi * k / segments
                p = pts[j] + radii[j] * (u * math.cos(theta) + v * math.sin(theta))
                self.verts.append(tuple(p * self.k))
        for j in range(n - 1):
            ja = base + j * segments
            jb = ja + segments
            for k in range(segments):
                k2 = (k + 1) % segments
                self.faces.append((ja + k, ja + k2, jb + k2, jb + k))
                self.mats.append(mat)
                self.smooth.append(True)
                ua, ub = x0 + 0.68 * size * k / segments, x0 + 0.68 * size * (k + 1) / segments
                va, vb = y0 + size * j / (n - 1), y0 + size * (j + 1) / (n - 1)
                self.uvs.append(((ua, va), (ub, va), (ub, vb), (ua, vb)))
        first = list(range(base, base + segments))
        last = list(range(base + (n - 1) * segments, base + n * segments))
        for ring, cy, order in ((first[::-1], 0.25, -1), (last, 0.75, 1)):
            self.faces.append(tuple(ring))
            self.mats.append(mat)
            self.smooth.append(False)
            disc = []
            for i in range(segments):
                ang = 2.0 * math.pi * i / segments * order
                disc.append((x0 + size * (0.85 + 0.12 * math.cos(ang)), y0 + size * (cy + 0.12 * math.sin(ang))))
            self.uvs.append(tuple(disc))

    def band(self, center, axis, radius, height, mat, segments=16):
        c = Vector(center)
        a = Vector(axis).normalized()
        offs = (-height / 2, -height * 0.3, height * 0.3, height / 2)
        self.tube([c + a * o for o in offs], [radius * 0.92, radius, radius, radius * 0.92], mat, segments)

    def to_object(self, name, materials, scene):
        mesh = bpy.data.meshes.new(name + "_Mesh")
        mesh.from_pydata(self.verts, [], self.faces)
        for mat in materials:
            mesh.materials.append(mat)
        uv = mesh.uv_layers.new(name="UVMap")
        for poly, mat, smooth, coords in zip(mesh.polygons, self.mats, self.smooth, self.uvs):
            poly.material_index = mat
            poly.use_smooth = smooth
            for corner, loop_index in enumerate(poly.loop_indices):
                uv.data[loop_index].uv = coords[corner]
        mesh.update()
        if mesh.validate(verbose=False):
            raise RuntimeError("fixture gerou malha invalida: " + name)
        obj = bpy.data.objects.new(name, mesh)
        scene.collection.objects.link(obj)
        return obj


def interp(xs, ys, x):
    for i in range(1, len(xs)):
        if x <= xs[i]:
            f = (x - xs[i - 1]) / (xs[i] - xs[i - 1])
            return ys[i - 1] + f * (ys[i] - ys[i - 1])
    return ys[-1]


def sling_parts(b):
    """Estilingue de 160 mm (Z de -40 a 120), com a pega centrada na origem. Materiais 0..4."""
    wood, leather, brass, rubber, gem = 0, 1, 2, 3, 4
    hz = [-40, -38, -34, -28, -10, 8, 22, 30, 34]
    hr = [7.2, 9.6, 10.6, 10.0, 8.8, 8.6, 9.4, 11.2, 11.6]
    b.tube([(0, 0, z) for z in hz], hr, wood, 20)
    for i in range(7):
        z = -25.0 + i * 5.6
        b.band((0, 0, z), (0, 0, 1), interp(hz, hr, z) + 1.3 + 0.35 * math.cos(i * 0.9), 5.4, leather)
    for z in (-31.0, 16.5):
        b.band((0, 0, z), (0, 0, 1), interp(hz, hr, z) + 1.5, 3.8, brass)
    arm = [(0, 30), (8, 39), (21, 49), (35, 60), (45, 74), (50, 90), (51, 104), (51, 114), (51, 120)]
    ar = [9.0, 10.0, 9.2, 8.4, 8.1, 8.1, 8.5, 8.9, 7.0]
    for sign in (-1, 1):
        b.tube([(x * sign, 0, z) for x, z in arm], ar, wood, 16)
        b.band((51 * sign, 0, 96.0), (0, 0, 1), 9.6, 3.2, brass)
        for z in (102.0, 106.0, 110.0):
            b.band((51 * sign, 0, z), (0, 0, 1), 9.9, 3.2, rubber)
        b.tube([(51 * sign, -7.5, 106), (44 * sign, -7.5, 103), (18 * sign, -7.5, 92.5), (10 * sign, -7.5, 91)],
               [2.6, 2.3, 2.1, 2.0], rubber, 10)
    b.tube([(-16, -7.5, 91.5), (-12, -7.5, 90), (0, -7.5, 88), (12, -7.5, 90), (16, -7.5, 91.5)],
           [3.0, 5.4, 6.8, 5.4, 3.0], leather, 12)
    b.tube([(0, -9.5, 33), (0, -11.5, 33), (0, -12.6, 33)], [7.2, 7.2, 5.6], brass, 16)
    b.tube([(0, -12.2, 33), (0, -13.6, 33), (0, -14.6, 33)], [5.2, 4.4, 2.2], gem, 16)


LANTERN_GRIP_MM = (0.0, 0.0, 290.0)


def lantern_parts(b):
    """Lanterna: origem no centro da base; a pega fica na alca, a 290 mm da origem. Materiais 0..3."""
    iron, glass, brass, wood = 0, 1, 2, 3
    b.tube([(0, 0, z) for z in (0, 3, 9, 12)], [52, 56, 56, 50], iron, 24)
    b.tube([(0, 0, z) for z in (12, 30, 132, 150)], [40, 46, 46, 40], glass, 24)
    for i in range(4):
        ang = math.radians(45 + 90 * i)
        x, y = 50 * math.cos(ang), 50 * math.sin(ang)
        b.tube([(x, y, 12), (x, y, 150)], [3, 3], iron, 8)
    b.tube([(0, 0, z) for z in (150, 156, 176, 190)], [54, 50, 30, 12], brass, 24)
    b.tube([(0, 0, z) for z in (190, 198, 205)], [12, 14, 8], brass, 16)
    bail = [(-54, 0, 140), (-54, 0, 250), (-40, 0, 280), (-20, 0, 290), (20, 0, 290), (40, 0, 280), (54, 0, 250), (54, 0, 140)]
    b.tube(bail, [3.5] * len(bail), iron, 10)
    b.tube([(-20, 0, 290), (-17, 0, 290), (17, 0, 290), (20, 0, 290)], [6.5, 8, 8, 6.5], wood, 16)


def hand_parts(b, radius, tube_radius):
    """Gabarito de mao esquematico em torno do eixo Z: quatro dedos em arco abertos para -Y e a palma em +Y."""
    for dz in (-13.5, -4.5, 4.5, 13.5):
        pts = []
        for i in range(13):
            ang = math.radians(-30.0 + 240.0 * i / 12)
            pts.append((radius * math.cos(ang), radius * math.sin(ang), dz))
        b.tube(pts, [tube_radius] * len(pts), 0, 10)
    b.tube([(0, radius + 5.5, -19), (0, radius + 5.5, 19)], [5.5, 5.5], 0, 12)


def standin_parts(b, mat, origin):
    """Volume substituto de corpo, claramente um manequim de teste: tronco e cabeca."""
    ox, oy, oz = origin
    b.tube([(ox, oy, oz + z) for z in (-250, -240, -160, -60, 10, 40)], [40, 80, 88, 85, 70, 45], mat, 24)
    head, head_radii = [], []
    for i in range(9):
        phi = math.pi * (0.06 + 0.88 * i / 8)
        head.append((ox, oy, oz + 95 - 62 * math.cos(phi)))
        head_radii.append(62 * math.sin(phi))
    b.tube(head, head_radii, mat, 24)


STANDIN_ORIGIN_MM = (260.0, 90.0, 0.0)  # ao lado do prop, fora do quadro da camera

# ---------------------------------------------------------------- cena


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def make_material(name, hex_color, metallic, roughness):
    mat = bpy.data.materials.new(name)
    if not mat.node_tree:
        mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    bsdf = tree.nodes.new("ShaderNodeBsdfPrincipled")
    color = [srgb_to_linear(int(hex_color[i:i + 2], 16) / 255.0) for i in (1, 3, 5)] + [1.0]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    tree.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    mat.diffuse_color = color
    return mat


def sling_materials():
    return [make_material("Nogueira", "#96512C", 0.0, 0.55), make_material("Couro", "#4A2617", 0.0, 0.62),
            make_material("Latao", "#D9A45A", 0.85, 0.3), make_material("Elastico", "#DDBE8A", 0.0, 0.5),
            make_material("Jade", "#1F8F63", 0.2, 0.22)]


def lantern_materials():
    return [make_material("Ferro", "#3B3F46", 0.9, 0.45), make_material("Vidro_Ambar", "#F2B24A", 0.0, 0.15),
            make_material("Latao_Velho", "#C9993F", 0.85, 0.35), make_material("Cabo_Madeira", "#7A4A2B", 0.0, 0.6)]


def look_at(obj, location, target):
    loc = Vector(location)
    direction = Vector(target) - loc
    obj.matrix_world = Matrix.Translation(loc) @ direction.to_track_quat("-Z", "Y").to_matrix().to_4x4()


def new_scene(scale_length):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = scale_length
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 48
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("Estudio")
    if not world.node_tree:
        world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    out = tree.nodes.new("ShaderNodeOutputWorld")
    background = tree.nodes.new("ShaderNodeBackground")
    background.inputs["Color"].default_value = (0.033, 0.044, 0.061, 1.0)
    tree.links.new(background.outputs["Background"], out.inputs["Surface"])
    scene.world = world
    return scene


def add_camera(scene, location, target, ortho_scale):
    data = bpy.data.cameras.new("VS_Camera_Data")
    data.type = "ORTHO"
    data.ortho_scale = ortho_scale
    data.clip_start = ortho_scale * 0.01
    data.clip_end = ortho_scale * 40.0
    cam = bpy.data.objects.new("VS_Camera", data)
    scene.collection.objects.link(cam)
    look_at(cam, location, target)
    scene.camera = cam


def add_lights(scene, center, extent):
    """Tres luzes de area. A energia escala com o quadrado do tamanho da cena, em unidades Blender."""
    s = extent / 0.207
    c = Vector(center)
    for name, offset, color, power in (("VS_Key", (-0.18, -0.23, 0.30), (1.0, 0.86, 0.73), 2.5),
                                       ("VS_Rim", (0.22, 0.14, 0.23), (0.65, 0.78, 1.0), 3.8),
                                       ("VS_Fill", (0.22, -0.19, 0.01), (1.0, 0.92, 0.77), 0.95)):
        data = bpy.data.lights.new(name + "_Data", type="AREA")
        data.energy = power * s * s
        data.size = 0.2 * s
        data.color = color
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        look_at(obj, c + Vector(offset) * s, c)


def add_empty(scene, name, matrix, size):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = size
    scene.collection.objects.link(obj)
    obj.matrix_world = matrix
    return obj


def add_prop(scene, name, k, parts, materials):
    b = Builder(k)
    parts(b)
    return b.to_object(name, materials, scene)


def add_hand(scene, k, radius, tube_radius, matrix):
    b = Builder(k)
    hand_parts(b, radius, tube_radius)
    obj = b.to_object("VS_Hand_Template", [make_material("Gabarito_Mao", "#7C8AA5", 0.0, 0.8)], scene)
    obj.matrix_world = matrix
    return obj


def add_standin(scene, k):
    b = Builder(k)
    standin_parts(b, 0, STANDIN_ORIGIN_MM)
    return b.to_object("VS_Bram_Standin", [make_material("Manequim", "#5B6170", 0.0, 0.85)], scene)


def sling_stage(scene):
    add_camera(scene, (0.15, -0.53, 0.15), (0.0, 0.0, 0.04), 0.24)
    add_lights(scene, (0.0, 0.0, 0.04), 0.207)


def variant_sling_calibration(scene):
    k = 0.001
    add_prop(scene, "VS_Prop", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    add_hand(scene, k, 16.2, 4.1, Matrix.Identity(4))
    add_standin(scene, k)
    sling_stage(scene)
    return {"target": "VS_Prop", "anchor": "VS_Grip", "heightMm": 160.0}


def variant_hidden_copy(scene):
    """Cena de calibracao com uma copia da peca guardada numa colecao desligada na cena."""
    expect = variant_sling_calibration(scene)
    spare = add_prop(scene, "VS_Prop_Guardado", 0.001, sling_parts, sling_materials())
    stored = bpy.data.collections.new("Guardado")
    scene.collection.children.link(stored)
    scene.collection.objects.unlink(spare)
    stored.objects.link(spare)
    stored.hide_viewport = True
    stored.hide_render = True
    return dict(expect, hidden="VS_Prop_Guardado")


def variant_lantern_offset(scene):
    """Outro prop rigido, em centimetros: pai com escala, rotacao em tres eixos e pega longe da origem."""
    k = 0.1  # 1 unidade Blender = 1 cm
    scene.unit_settings.length_unit = "CENTIMETERS"
    rig = add_empty(scene, "VS_Lantern_Rig", Matrix.Identity(4), 3.0)
    rig.location = (14.0, -6.0, 9.0)
    rig.rotation_euler = Euler((0.0, 0.0, math.radians(20.0)), "XYZ")
    rig.scale = (0.8, 0.8, 0.8)
    lantern = add_prop(scene, "VS_Lantern", k, lantern_parts, lantern_materials())
    lantern.parent = rig
    lantern.location = (3.0, 2.0, 12.0)
    lantern.rotation_euler = Euler((math.radians(28.0), math.radians(-37.0), math.radians(15.0)), "XYZ")
    bpy.context.view_layer.update()
    world = lantern.matrix_world.copy()
    grip_local = Vector(LANTERN_GRIP_MM) * k
    grip_world = world @ grip_local
    add_empty(scene, "VS_Lantern_Grip", Matrix.Translation(grip_world), 2.0)
    # Mao em torno da manga da alca: eixo da mao (Z) ao longo do X da lanterna, palma para cima.
    hand_axes = Matrix(((0.0, 0.0, 1.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0))).to_4x4()
    add_hand(scene, k, 13.5, 4.0, world @ Matrix.Translation(grip_local) @ hand_axes)
    center = world @ (Vector((0.0, 0.0, 150.0)) * k)
    add_camera(scene, center + Vector((0.25, -0.9, 0.35)).normalized() * 150.0, center, 38.0)
    add_lights(scene, center, 38.0)
    return {"target": "VS_Lantern", "anchor": "VS_Lantern_Grip", "mmPerUnit": 10.0,
            "anchorWorldMm": [c * 10.0 for c in grip_world]}


def variant_two_candidates(scene):
    k = 0.001
    add_prop(scene, "VS_Prop_A", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip_A", Matrix.Identity(4), 0.009)
    lantern = add_prop(scene, "VS_Prop_B", k, lantern_parts, lantern_materials())
    lantern.location = (0.26, 0.04, -0.14)
    lantern.rotation_euler = Euler((0.0, math.radians(12.0), math.radians(-20.0)), "XYZ")
    bpy.context.view_layer.update()
    grip_world = lantern.matrix_world @ (Vector(LANTERN_GRIP_MM) * k)
    add_empty(scene, "VS_Grip_B", Matrix.Translation(grip_world), 0.009)
    add_camera(scene, (0.30, -1.2, 0.30), (0.13, 0.0, 0.02), 0.56)
    add_lights(scene, (0.13, 0.0, 0.02), 0.56)
    return {"targets": ["VS_Prop_A", "VS_Prop_B"], "anchors": ["VS_Grip_A", "VS_Grip_B"]}


def variant_fused(scene):
    """O prop foi unido a malha do corpo substituto: nao existe objeto separado para editar."""
    k = 0.001
    b = Builder(k)
    sling_parts(b)
    standin_parts(b, 5, STANDIN_ORIGIN_MM)
    b.to_object("VS_Bram_Standin", sling_materials() + [make_material("Manequim", "#5B6170", 0.0, 0.85)], scene)
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    add_hand(scene, k, 16.2, 4.1, Matrix.Identity(4))
    sling_stage(scene)
    return {"missingTarget": "VS_Prop", "fusedInto": "VS_Bram_Standin", "anchor": "VS_Grip"}


def variant_deformed(scene):
    """O prop tem modificador de armature e grupos de vertices: fora do escopo da edicao rigida."""
    k = 0.001
    prop = add_prop(scene, "VS_Prop", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    arm_data = bpy.data.armatures.new("VS_Rig_Data")
    rig = bpy.data.objects.new("VS_Rig", arm_data)
    scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    bone = arm_data.edit_bones.new("Cabo")
    bone.head = (0.0, 0.0, -0.04)
    bone.tail = (0.0, 0.0, 0.12)
    bpy.ops.object.mode_set(mode="OBJECT")
    group = prop.vertex_groups.new(name="Cabo")
    group.add(list(range(len(prop.data.vertices))), 1.0, "REPLACE")
    modifier = prop.modifiers.new("Armature", "ARMATURE")
    modifier.object = rig
    sling_stage(scene)
    return {"target": "VS_Prop", "anchor": "VS_Grip", "reasons": ["has_armature", "deform_modifier"]}


def variant_animated(scene):
    """O transform do prop e animado: a animacao desfaz qualquer ajuste ao reabrir o arquivo."""
    k = 0.001
    prop = add_prop(scene, "VS_Prop", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    prop.keyframe_insert("location", frame=1)
    prop.location = (0.0, 0.0, 0.02)
    prop.keyframe_insert("location", frame=24)
    scene.frame_set(1)
    sling_stage(scene)
    return {"target": "VS_Prop", "anchor": "VS_Grip", "reasons": ["has_constraints"]}


def variant_impediments(scene):
    """Cena sem unidade declarada, com imagem ausente, driver em Python e texto registrado.

    A biblioteca externa entra depois, em link_external_prop, porque precisa da pasta de saida.
    """
    k = 0.001
    add_prop(scene, "VS_Prop", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    sling_stage(scene)
    scene.unit_settings.system = "NONE"
    image = bpy.data.images.new("Textura_Ausente", 4, 4)
    image.source = "FILE"
    image.filepath = "//texturas/ausente.png"
    image.use_fake_user = True
    curve = bpy.data.objects["VS_Fill"].data.driver_add("energy")
    curve.driver.type = "SCRIPTED"
    curve.driver.expression = "0.95 + 0 * frame"
    text = bpy.data.texts.new("vs_registrado.py")
    text.write("# Texto marcado para registro automatico. Existe so para o teste de impedimentos.\n")
    text.use_module = True
    text.use_fake_user = True
    return {"target": "VS_Prop", "anchor": "VS_Grip", "linked": "VS_Linked_Prop",
            "impediments": ["external_library", "missing_image", "python_driver", "registered_script", "unit_undeclared"]}


def variant_textured(scene):
    """Estilingue com textura de imagem na madeira. O arquivo de imagem entra depois, em add_texture_file."""
    k = 0.001
    add_prop(scene, "VS_Prop", k, sling_parts, sling_materials())
    add_empty(scene, "VS_Grip", Matrix.Identity(4), 0.009)
    sling_stage(scene)
    return {"target": "VS_Prop", "anchor": "VS_Grip", "texturedMaterial": "Nogueira"}


def add_texture_file(_scene, image_path):
    """Grava um PNG pequeno de veios de madeira e o liga a cor base do material Nogueira."""
    size = 64
    image = bpy.data.images.new("Madeira_Veios", size, size)
    pixels = []
    for y in range(size):
        for x in range(size):
            vein = 0.5 + 0.5 * math.sin(x * 0.55 + 2.0 * math.sin(y * 0.2))
            pixels += [0.30 + 0.25 * vein, 0.15 + 0.12 * vein, 0.06 + 0.05 * vein, 1.0]
    image.pixels = pixels
    os.makedirs(os.path.dirname(image_path), exist_ok=True)
    image.filepath_raw = image_path
    image.file_format = "PNG"
    image.save()
    tree = bpy.data.materials["Nogueira"].node_tree
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    tree.links.new(node.outputs["Color"], tree.nodes["Principled BSDF"].inputs["Base Color"])


def link_external_prop(scene, lib_path):
    """Grava um objeto em outro .blend e o liga de volta: a cena passa a depender de biblioteca externa."""
    b = Builder(0.001)
    b.band((0, 0, 0), (0, 0, 1), 12.0, 30.0, 0)
    material = make_material("Biblioteca", "#8A6FB0", 0.0, 0.6)
    source = b.to_object("VS_Linked_Prop", [material], scene)
    source.location = (0.12, 0.0, 0.0)
    bpy.data.libraries.write(lib_path, {source}, fake_user=True)
    mesh = source.data
    bpy.data.objects.remove(source, do_unlink=True)
    bpy.data.meshes.remove(mesh)
    bpy.data.materials.remove(material)
    with bpy.data.libraries.load(lib_path, link=True) as (_available, wanted):
        wanted.objects = ["VS_Linked_Prop"]
    scene.collection.objects.link(wanted.objects[0])


VARIANTS = {"sling_calibration": variant_sling_calibration, "lantern_offset": variant_lantern_offset,
            "two_candidates": variant_two_candidates, "fused": variant_fused, "deformed": variant_deformed,
            "animated": variant_animated, "impediments": variant_impediments, "textured": variant_textured,
            "hidden_copy": variant_hidden_copy}
# Arquivo a mais de cada variante: chave no laudo, sufixo do nome e quem o grava.
EXTRA_FILES = {"impediments": ("library", "_lib.blend", link_external_prop),
               "textured": ("texture", "_tex/madeira.png", add_texture_file)}


def scrub_ui_paths():
    """A interface salva junto com o arquivo guarda a pasta Documentos de quem gerou a cena no seletor
    de arquivos. Troca por um caminho neutro: o exemplo empacotado nao carrega caminho local."""
    for screen in bpy.data.screens:
        for area in screen.areas:
            for space in area.spaces:
                if space.type == "FILE_BROWSER" and space.params is not None:
                    space.params.directory = b"/" * 1000  # cobre o texto antigo inteiro no buffer
                    space.params.directory = b"//"


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    variant = manifest.get("variant")
    file_name = manifest.get("fileName")
    if variant not in VARIANTS:
        raise RuntimeError("variant desconhecida")
    if not isinstance(file_name, str) or not re.fullmatch(r"[A-Za-z0-9_\-]{1,64}\.blend", file_name):
        raise RuntimeError("fileName invalido")
    target = os.path.join(out_dir, file_name)
    if os.path.exists(target):
        raise RuntimeError("arquivo ja existe")
    scene = new_scene(0.01 if variant == "lantern_offset" else 1.0)
    expect = VARIANTS[variant](scene)
    files = {"scene": file_name}
    extra = EXTRA_FILES.get(variant)
    if extra:
        key, suffix, build = extra
        files[key] = file_name[:-len(".blend")] + suffix
        build(scene, os.path.join(out_dir, *files[key].split("/")))
    bpy.context.view_layer.update()
    scrub_ui_paths()
    bpy.ops.wm.save_as_mainfile(filepath=target, check_existing=False)
    if extra:  # agora que a cena tem endereco, o arquivo a mais passa a ser referenciado por caminho relativo
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.file.make_paths_relative()
        scrub_ui_paths()
        bpy.ops.wm.save_mainfile()
    write_report(out_dir, {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None,
                           "files": files, "variant": variant, "expect": expect,
                           "objects": sorted(o.name for o in scene.objects)})


if __name__ == "__main__":
    main()
