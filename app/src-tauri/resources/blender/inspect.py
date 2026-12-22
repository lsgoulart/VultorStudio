"""VultorStudio · worker de inspecao (op inspect).

Contrato em app/docs/BLENDER_WORKERS.md, item 2. Abre uma copia privada da cena, lista objetos da
camada ativa, apoios e impedimentos e, se pedido, rende uma miniatura por malha editavel.
Nada e salvo no .blend. `matrixWorld` vem em unidades da cena; as demais distancias em mm.
Uso: blender --background --factory-startup --disable-autoexec --python inspect.py -- manifest.json
"""
import array
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

OP = "inspect"
DEFORM_MODIFIERS = {"ARMATURE", "LATTICE", "CLOTH", "SOFT_BODY", "MESH_DEFORM", "SURFACE_DEFORM", "HOOK",
                    "SHRINKWRAP", "SIMPLE_DEFORM", "CURVE", "WARP", "WAVE", "LAPLACIANDEFORM", "CORRECTIVE_SMOOTH"}
THUMB_DIRECTION = (0.42, -0.82, 0.38)
THUMB_BACKGROUND = (0.0331, 0.0437, 0.0612)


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
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def is_int(value, low, high):
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


# ---------------------------------------------------------------- elegibilidade


def scale_facts(matrix):
    """Escala singular, shear, espelhamento e uniformidade da parte linear da matriz mundial."""
    cols = [[matrix[r][c] for r in range(3)] for c in range(3)]
    norms = [math.sqrt(sum(v * v for v in col)) for col in cols]
    singular = not all(math.isfinite(n) for n in norms) or min(norms) <= 1e-8
    shear = False
    if not singular:
        for a, b in ((0, 1), (0, 2), (1, 2)):
            cosine = sum(x * y for x, y in zip(cols[a], cols[b])) / (norms[a] * norms[b])
            shear = shear or abs(cosine) > 1e-4
    return {"singular": singular, "shear": shear, "negative": matrix.to_3x3().determinant() < 0.0,
            "uniform": not singular and max(norms) - min(norms) <= 1e-4 * max(norms)}


def has_armature(obj):
    bone_parent = obj.parent is not None and obj.parent.type == "ARMATURE" and obj.parent_type in ("ARMATURE", "BONE")
    return bone_parent or any(m.type == "ARMATURE" for m in obj.modifiers)


def transform_driven(obj):
    """Animacao ou driver no objeto refaz o transform ao reabrir o arquivo."""
    data = obj.animation_data
    return bool(data and (data.action or len(data.drivers) or len(data.nla_tracks)))


def edit_reasons(obj, facts, triangles, evaluated):
    if obj.type != "MESH":
        return ["not_mesh"]
    reasons = []
    mesh = obj.data
    if obj.library or obj.override_library or mesh.library or mesh.override_library:
        reasons.append("linked_library")
    if has_armature(obj):
        reasons.append("has_armature")
    if mesh.shape_keys and len(mesh.shape_keys.key_blocks):
        reasons.append("has_shape_keys")
    if any(m.type in DEFORM_MODIFIERS for m in obj.modifiers) or (obj.parent and obj.parent_type == "LATTICE"):
        reasons.append("deform_modifier")
    if len(obj.constraints) or (obj.parent and obj.parent_type in ("VERTEX", "VERTEX_3")) or transform_driven(obj):
        reasons.append("has_constraints")
    if facts["singular"]:
        reasons.append("singular_scale")
    elif facts["shear"]:
        reasons.append("shear")
    if not triangles:
        reasons.append("no_geometry")
    if not evaluated:
        reasons.append("hidden")
    return reasons


# ---------------------------------------------------------------- medidas


def mesh_measure(obj, depsgraph):
    """Contagens e caixa em mundo da malha avaliada, em unidades da cena."""
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        count = len(mesh.vertices)
        co = array.array("f", bytes(12 * count))
        mesh.vertices.foreach_get("co", co)
        mesh.calc_loop_triangles()
        triangles = len(mesh.loop_triangles)
    finally:
        evaluated.to_mesh_clear()
    world = obj.matrix_world
    rows = [[world[r][c] for c in range(4)] for r in range(3)]
    low, high = [math.inf] * 3, [-math.inf] * 3
    for i in range(0, 3 * count, 3):
        x, y, z = co[i], co[i + 1], co[i + 2]
        for r in range(3):
            value = rows[r][0] * x + rows[r][1] * y + rows[r][2] * z + rows[r][3]
            if value < low[r]:
                low[r] = value
            if value > high[r]:
                high[r] = value
    if not all(math.isfinite(v) for v in low + high):
        return count, 0, None, None
    return count, triangles, low, high


def object_entry(obj, depsgraph, mm):
    world = obj.matrix_world
    facts = scale_facts(world)
    vertices, triangles = 0, 0
    low = high = [world[r][3] for r in range(3)]
    if obj.type == "MESH":
        vertices, triangles, mesh_low, mesh_high = mesh_measure(obj, depsgraph)
        if mesh_low is not None:
            low, high = mesh_low, mesh_high
    # Objeto ou colecao desligados na cena: a malha existe no arquivo, mas a cena nao a avalia
    # nem a mostra nas vistas (caso da copia de entrega de uma peca construida aqui).
    evaluated = obj.type != "MESH" or obj.evaluated_get(depsgraph).is_evaluated
    reasons = edit_reasons(obj, facts, triangles, evaluated)
    data = obj.data
    library = obj.library or (data.library if data else None)
    return {
        "name": obj.name, "type": obj.type,
        "parent": obj.parent.name if obj.parent else None,
        "library": library.name if library else None,
        "modifiers": [{"name": m.name, "type": m.type} for m in obj.modifiers],
        "constraints": [c.type for c in obj.constraints],
        "hasShapeKeys": bool(obj.type == "MESH" and data.shape_keys and len(data.shape_keys.key_blocks)),
        "hasArmature": has_armature(obj),
        "vertexGroups": len(obj.vertex_groups),
        "materials": [slot.material.name for slot in obj.material_slots if slot.material],
        "triangles": triangles, "vertices": vertices,
        "bboxMm": {"min": [v * mm for v in low], "max": [v * mm for v in high]},
        "dimensionsMm": [(b - a) * mm for a, b in zip(low, high)],
        "matrixWorld": [world[r][c] for r in range(4) for c in range(4)],
        "uniformScale": facts["uniform"], "shear": facts["shear"], "negativeScale": facts["negative"],
        "editable": not reasons, "reasons": reasons,
    }


def nearest_mesh(point, meshes, depsgraph, mm):
    """Malha mais proxima do ponto. Distancia zero quando o ponto esta dentro do volume."""
    best = None
    for obj in meshes:
        evaluated = obj.evaluated_get(depsgraph)
        world = evaluated.matrix_world
        local = world.inverted() @ point
        found, location, normal, _index = evaluated.closest_point_on_mesh(local)
        if not found:
            continue
        inside = (location - local).dot(normal) > 0.0
        distance = 0.0 if inside else ((world @ location) - point).length * mm
        if best is None or (distance, obj.name) < best:
            best = (distance, obj.name)
    return best


def all_ids():
    for prop in bpy.data.bl_rna.properties:
        if prop.type == "COLLECTION":
            yield from getattr(bpy.data, prop.identifier)


def scene_impediments(scene):
    found = []

    def add(code, names):
        if names:
            found.append({"code": code, "detail": ", ".join(sorted(set(names)))[:240]})

    add("external_library", [lib.name for lib in bpy.data.libraries])
    add("missing_image", [img.name for img in bpy.data.images
                          if img.source in ("FILE", "SEQUENCE", "MOVIE") and img.filepath and not img.packed_file
                          and not os.path.isfile(bpy.path.abspath(img.filepath, library=img.library))])
    scripted = []
    for block in all_ids():
        for owner in (block, getattr(block, "node_tree", None)):
            data = getattr(owner, "animation_data", None)
            if data and any(curve.driver.type == "SCRIPTED" for curve in data.drivers):
                scripted.append(block.name)
    add("python_driver", scripted)
    add("registered_script", [text.name for text in bpy.data.texts if text.use_module])
    if scene.unit_settings.system == "NONE":
        found.append({"code": "unit_undeclared", "detail": "A cena não declara sistema de unidades"})
    return found


# ---------------------------------------------------------------- miniaturas


def look_at_matrix(location, target, up):
    z_axis = (location - target).normalized()
    x_axis = up.cross(z_axis)
    x_axis.normalize()
    y_axis = z_axis.cross(x_axis)
    return Matrix.Translation(location) @ Matrix((x_axis, y_axis, z_axis)).transposed().to_4x4()


def add_studio_lights(scene, center, extent):
    """Tres luzes de area fixas em relacao ao centro. A energia escala com o quadrado do tamanho."""
    s = max(extent / 0.207, 1e-6)
    created = []
    for name, offset, color, power in (("VS_tmp_key", (-0.18, -0.23, 0.30), (1.0, 0.86, 0.73), 2.5),
                                       ("VS_tmp_rim", (0.22, 0.14, 0.23), (0.65, 0.78, 1.0), 3.8),
                                       ("VS_tmp_fill", (0.22, -0.19, 0.01), (1.0, 0.92, 0.77), 0.95)):
        data = bpy.data.lights.new(name, type="AREA")
        data.energy = power * s * s
        data.size = 0.2 * s
        data.color = color
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.matrix_world = look_at_matrix(center + Vector(offset) * s, center, Vector((0.0, 0.0, 1.0)))
        created.append(obj)
    return created


def render_thumbnails(scene, targets, size, samples, out_dir):
    """Uma miniatura por malha editavel, isolada, com camera ortografica e luz de estudio temporarias."""
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.seed = 0
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.use_border = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"
    no_file_metadata(scene)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0
    world = bpy.data.worlds.new("VS_tmp_world")
    if not world.node_tree:
        world.use_nodes = True
    world.node_tree.nodes.clear()
    out = world.node_tree.nodes.new("ShaderNodeOutputWorld")
    background = world.node_tree.nodes.new("ShaderNodeBackground")
    background.inputs["Color"].default_value = THUMB_BACKGROUND + (1.0,)
    world.node_tree.links.new(background.outputs["Background"], out.inputs["Surface"])
    scene.world = world
    for obj in scene.objects:
        obj.hide_render = True

    files = {}
    direction = Vector(THUMB_DIRECTION).normalized()
    for index, (obj, low, high) in enumerate(targets):
        low, high = Vector(low), Vector(high)
        center = (low + high) / 2.0
        diagonal = max((high - low).length, 1e-6)
        matrix = look_at_matrix(center + direction * diagonal * 2.0, center, Vector((0.0, 0.0, 1.0)))
        half = 0.0
        for corner in ((x, y, z) for x in (low.x, high.x) for y in (low.y, high.y) for z in (low.z, high.z)):
            offset = Vector(corner) - center
            half = max(half, abs(offset.dot(matrix.col[0].xyz)), abs(offset.dot(matrix.col[1].xyz)))
        cam_data = bpy.data.cameras.new("VS_tmp_cam")
        cam_data.type = "ORTHO"
        cam_data.ortho_scale = max(half * 2.0 * 1.12, 1e-6)
        cam_data.clip_start = diagonal * 0.05
        cam_data.clip_end = diagonal * 6.0
        camera = bpy.data.objects.new("VS_tmp_cam", cam_data)
        scene.collection.objects.link(camera)
        camera.matrix_world = matrix
        scene.camera = camera
        temporary = [camera] + add_studio_lights(scene, center, cam_data.ortho_scale)
        obj.hide_render = False
        file_name = "thumb_%d.png" % index
        scene.render.filepath = os.path.join(out_dir, file_name)
        bpy.ops.render.render(write_still=True)
        if not os.path.isfile(os.path.join(out_dir, file_name)):
            raise RuntimeError("render nao gravou " + file_name)
        files["thumb:" + obj.name] = file_name
        obj.hide_render = True
        for item in temporary:
            bpy.data.objects.remove(item, do_unlink=True)
    return files


# ---------------------------------------------------------------- principal


def inspect_scene(manifest, out_dir, report):
    scene_path = manifest.get("scene")
    thumbnails = manifest.get("thumbnails", False)
    size = manifest.get("thumbSize", 256)
    samples = manifest.get("samples", 16)
    if not isinstance(thumbnails, bool) or not is_int(size, 64, 1024) or not is_int(samples, 1, 512):
        raise Refusal("manifest_invalid", "thumbnails, thumbSize (64 a 1024) ou samples (1 a 512) inválidos")
    if not isinstance(scene_path, str) or not os.path.isfile(scene_path):
        raise Refusal("scene_missing", "Cena não encontrada")

    bpy.ops.wm.open_mainfile(filepath=scene_path, use_scripts=False)
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    unit = scene.unit_settings
    mm = 1000.0 * unit.scale_length

    objects = sorted(view_layer.objects, key=lambda o: o.name)
    entries = [object_entry(obj, depsgraph, mm) for obj in objects]
    solid = [obj for obj, entry in zip(objects, entries)
             if obj.type == "MESH" and entry["triangles"] and not {"singular_scale", "hidden"} & set(entry["reasons"])]
    anchors = []
    for obj in objects:
        if obj.type != "EMPTY":
            continue
        point = obj.matrix_world.translation.copy()
        nearest = nearest_mesh(point, solid, depsgraph, mm)
        anchors.append({"name": obj.name, "type": "EMPTY", "worldMm": [v * mm for v in point],
                        "nearestMesh": nearest[1] if nearest else None,
                        "distanceMm": nearest[0] if nearest else 0.0})

    report["unit"] = {"system": unit.system, "scaleLength": unit.scale_length, "mmPerUnit": mm}
    report["frame"] = scene.frame_current
    report["camera"] = scene.camera.name if scene.camera else None
    report["objects"] = entries
    report["anchors"] = anchors
    report["impediments"] = scene_impediments(scene)
    if thumbnails:
        targets = [(obj, [v / mm for v in entry["bboxMm"]["min"]], [v / mm for v in entry["bboxMm"]["max"]])
                   for obj, entry in zip(objects, entries) if entry["editable"]]
        report["files"] = render_thumbnails(scene, targets, size, samples, out_dir)


def no_file_metadata(scene):
    """Sem isto o PNG leva o caminho local do .blend, a data e a camera em blocos de texto."""
    for prop in scene.render.bl_rna.properties:
        if prop.identifier.startswith("use_stamp"):
            setattr(scene.render, prop.identifier, False)


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string, "error": None, "files": {}}
    try:
        inspect_scene(manifest, out_dir, report)
        report["ok"] = True
    except Refusal as refusal:
        report["error"] = {"code": refusal.code, "message": refusal.message}
        report["files"] = {}
    write_report(out_dir, report)


if __name__ == "__main__":
    main()
