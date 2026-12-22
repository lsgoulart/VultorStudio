"""VultorStudio · worker de render (op render_views).

Contrato em app/docs/BLENDER_WORKERS.md, item 4. Abre uma copia privada da cena,
rende as vistas pedidas e grava PNGs e report.json em outDir. Nada e salvo no .blend.
Uso: blender --background --factory-startup --disable-autoexec --python render.py -- manifest.json
"""
import json
import math
import os
import re
import sys

import bpy
from mathutils import Matrix, Vector

OP = "render_views"
STYLES = ("material", "clay", "silhouette", "flat")


class Refusal(Exception):
    """Recusa de dominio: vira ok=false no laudo, com codigo legivel."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def read_manifest():
    if "--" not in sys.argv:
        raise SystemExit("manifesto ausente")
    path = sys.argv[sys.argv.index("--") + 1]
    with open(path, "r", encoding="utf8") as handle:
        manifest = json.load(handle)
    if manifest.get("schemaVersion") != 1 or manifest.get("op") != OP:
        raise SystemExit("manifesto incompativel")
    out_dir = manifest.get("outDir")
    if not out_dir or not os.path.isdir(out_dir):
        raise SystemExit("outDir invalido")
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(value, fallback=(0.0331, 0.0437, 0.0612)):
    if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return fallback
    return tuple(srgb_to_linear(int(value[i:i + 2], 16) / 255.0) for i in (1, 3, 5))


def finite_vec(values, name):
    if not isinstance(values, (list, tuple)) or len(values) != 3:
        raise Refusal("view_invalid", name + " precisa de 3 numeros")
    out = []
    for v in values:
        if not isinstance(v, (int, float)) or not math.isfinite(v):
            raise Refusal("view_invalid", name + " com valor nao finito")
        out.append(float(v))
    return Vector(out)


def principled(material):
    tree = getattr(material, "node_tree", None)
    if not tree:
        return None
    for node in tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def emission_material(name, color):
    mat = bpy.data.materials.new(name)
    if not mat.node_tree:
        mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    emit = tree.nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = (color[0], color[1], color[2], 1.0)
    emit.inputs["Strength"].default_value = 1.0
    tree.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def clay_material():
    mat = bpy.data.materials.new("VS_tmp_clay")
    if not mat.node_tree:
        mat.use_nodes = True
    node = principled(mat)
    if node:
        node.inputs["Base Color"].default_value = (0.26, 0.26, 0.26, 1.0)
        node.inputs["Metallic"].default_value = 0.0
        node.inputs["Roughness"].default_value = 0.62
    return mat


def temp_world(color):
    world = bpy.data.worlds.new("VS_tmp_world")
    if not world.node_tree:
        world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    out = tree.nodes.new("ShaderNodeOutputWorld")
    bg = tree.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (color[0], color[1], color[2], 1.0)
    bg.inputs["Strength"].default_value = 1.0
    tree.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return world


def look_at_matrix(location, target, up):
    forward = (target - location)
    if forward.length < 1e-12:
        raise Refusal("view_invalid", "direcao nula")
    forward.normalize()
    z_axis = -forward
    x_axis = up.cross(z_axis)
    if x_axis.length < 1e-6:
        alt = Vector((0.0, 1.0, 0.0)) if abs(z_axis.y) < 0.9 else Vector((1.0, 0.0, 0.0))
        x_axis = alt.cross(z_axis)
    x_axis.normalize()
    y_axis = z_axis.cross(x_axis)
    y_axis.normalize()
    rot = Matrix((x_axis, y_axis, z_axis)).transposed()
    return Matrix.Translation(location) @ rot.to_4x4()


def add_studio_lights(scene, center, extent):
    """Tres luzes de area fixas em relacao ao centro. Energia escala com o quadrado do tamanho."""
    s = max(extent / 0.207, 1e-6)
    created = []
    spec = [
        ("VS_tmp_key", (-0.18, -0.23, 0.30), (1.0, 0.86, 0.73), 2.5),
        ("VS_tmp_rim", (0.22, 0.14, 0.23), (0.65, 0.78, 1.0), 3.8),
        ("VS_tmp_fill", (0.22, -0.19, 0.01), (1.0, 0.92, 0.77), 0.95),
    ]
    for name, offset, color, power in spec:
        data = bpy.data.lights.new(name, type="AREA")
        data.energy = power * s * s
        data.size = 0.2 * s
        data.color = color
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        loc = center + Vector(offset) * s
        obj.matrix_world = look_at_matrix(loc, center, Vector((0.0, 0.0, 1.0)))
        created.append(obj)
    return created


def configure_cycles(scene, samples):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.seed = 0
    if hasattr(scene.cycles, "use_animated_seed"):
        scene.cycles.use_animated_seed = False
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.use_border = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    scene.render.use_file_extension = True
    no_file_metadata(scene)


def set_standard_view(scene):
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0


def no_file_metadata(scene):
    """Sem isto o PNG leva o caminho local do .blend, a data e a camera em blocos de texto."""
    for prop in scene.render.bl_rna.properties:
        if prop.identifier.startswith("use_stamp"):
            setattr(scene.render, prop.identifier, False)


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string,
              "error": None, "files": {}, "views": []}
    try:
        scene_path = manifest.get("scene")
        if not isinstance(scene_path, str) or not os.path.isfile(scene_path):
            raise Refusal("scene_missing", "Cena nao encontrada")
        samples = manifest.get("samples", 24)
        if not isinstance(samples, int) or not 1 <= samples <= 512:
            raise Refusal("view_invalid", "samples fora de 1..512")
        views = manifest.get("views")
        if not isinstance(views, list) or not views or len(views) > 16:
            raise Refusal("view_invalid", "views precisa ter de 1 a 16 itens")

        bpy.ops.wm.open_mainfile(filepath=scene_path, use_scripts=False)
        scene = bpy.context.scene
        if scene.unit_settings.system == "NONE":
            raise Refusal("unit_undeclared", "A cena nao declara unidade")
        mm_per_unit = 1000.0 * scene.unit_settings.scale_length
        if not math.isfinite(mm_per_unit) or mm_per_unit <= 0:
            raise Refusal("unit_undeclared", "Escala de unidade invalida")

        original_camera = scene.camera
        original_world = scene.world
        original_view = (scene.view_settings.view_transform, scene.view_settings.look,
                         scene.view_settings.exposure, scene.view_settings.gamma)
        has_lights = any(o.type == "LIGHT" and not o.hide_render for o in scene.objects)
        configure_cycles(scene, samples)
        view_layer = bpy.context.view_layer
        clay = None
        black = None
        seen = set()

        for index, view in enumerate(views):
            if not isinstance(view, dict):
                raise Refusal("view_invalid", "vista invalida")
            name = str(view.get("name", ""))
            if not re.fullmatch(r"[a-z0-9_]{1,32}", name) or name in seen:
                raise Refusal("view_invalid", "nome de vista invalido ou repetido")
            seen.add(name)
            width, height = view.get("width", 512), view.get("height", 512)
            if not all(isinstance(v, int) and 16 <= v <= 4096 for v in (width, height)):
                raise Refusal("view_invalid", "dimensoes fora de 16..4096")
            kind = view.get("kind")
            scene.render.resolution_x = width
            scene.render.resolution_y = height
            temp_objects = []
            swapped = []
            view_layer.material_override = None
            scene.world = original_world
            (scene.view_settings.view_transform, scene.view_settings.look,
             scene.view_settings.exposure, scene.view_settings.gamma) = original_view

            if kind == "scene_camera":
                if original_camera is None:
                    raise Refusal("no_camera", "A cena nao tem camera")
                scene.camera = original_camera
            elif kind == "ortho":
                style = view.get("style", "material")
                if style not in STYLES:
                    raise Refusal("view_invalid", "estilo desconhecido")
                center = finite_vec(view.get("centerMm"), "centerMm") / mm_per_unit
                direction = finite_vec(view.get("direction"), "direction")
                up = finite_vec(view.get("up", [0, 0, 1]), "up")
                if direction.length < 1e-9 or up.length < 1e-9:
                    raise Refusal("view_invalid", "direcao ou up nulos")
                ortho_mm = view.get("orthoScaleMm")
                dist_mm = view.get("distanceMm", 1000.0)
                for value in (ortho_mm, dist_mm):
                    if not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
                        raise Refusal("view_invalid", "escala ou distancia invalida")
                extent = ortho_mm / mm_per_unit
                distance = dist_mm / mm_per_unit
                cam_data = bpy.data.cameras.new("VS_tmp_cam_%d" % index)
                cam_data.type = "ORTHO"
                cam_data.ortho_scale = extent
                cam_data.clip_start = max(distance * 0.001, 1e-5)
                cam_data.clip_end = distance * 2.0 + extent * 4.0
                cam = bpy.data.objects.new("VS_tmp_cam_%d" % index, cam_data)
                scene.collection.objects.link(cam)
                cam.matrix_world = look_at_matrix(center + direction.normalized() * distance, center, up.normalized())
                temp_objects.append(cam)
                scene.camera = cam
                scene.world = temp_world(hex_to_linear(view.get("background")))
                if view.get("viewTransform", "Standard") == "Standard" or style in ("silhouette", "flat"):
                    set_standard_view(scene)
                if style in ("material", "clay") and not has_lights:
                    temp_objects.extend(add_studio_lights(scene, center, extent))
                if style == "clay":
                    clay = clay or clay_material()
                    view_layer.material_override = clay
                elif style == "silhouette":
                    black = black or emission_material("VS_tmp_black", (0.0, 0.0, 0.0))
                    view_layer.material_override = black
                elif style == "flat":
                    cache = {}
                    for obj in scene.objects:
                        if obj.type not in ("MESH", "CURVE", "SURFACE", "META", "FONT"):
                            continue
                        for slot in obj.material_slots:
                            mat = slot.material
                            if mat is None:
                                continue
                            if mat.name not in cache:
                                node = principled(mat)
                                color = tuple(node.inputs["Base Color"].default_value)[:3] if node else tuple(mat.diffuse_color)[:3]
                                cache[mat.name] = emission_material("VS_tmp_flat_" + mat.name, color)
                            swapped.append((slot, mat))
                            slot.material = cache[mat.name]
            else:
                raise Refusal("view_invalid", "kind desconhecido")

            view_layer.update()
            file_name = "view_%s.png" % name
            scene.render.filepath = os.path.join(out_dir, file_name)
            bpy.ops.render.render(write_still=True)
            if not os.path.isfile(os.path.join(out_dir, file_name)):
                raise RuntimeError("render nao gravou " + file_name)
            report["files"]["view:" + name] = file_name
            report["views"].append({"name": name, "kind": kind, "width": width, "height": height,
                                    "engine": "CYCLES", "samples": samples,
                                    "style": view.get("style", "scene") if kind == "ortho" else "scene",
                                    "studioLights": bool(kind == "ortho" and not has_lights and view.get("style", "material") in ("material", "clay"))})
            for slot, mat in swapped:
                slot.material = mat
            for obj in temp_objects:
                bpy.data.objects.remove(obj, do_unlink=True)

        report["ok"] = True
        report["mmPerUnit"] = mm_per_unit
    except Refusal as refusal:
        report["ok"] = False
        report["error"] = {"code": refusal.code, "message": refusal.message}
        report["files"] = {}
    write_report(out_dir, report)


main()
