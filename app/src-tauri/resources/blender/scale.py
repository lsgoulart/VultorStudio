"""VultorStudio · worker de ajuste de escala (op scale_about_anchor).

Contrato em app/docs/BLENDER_WORKERS.md, item 3. Abre uma copia privada da base, escala somente o
transform do alvo em torno do apoio (M' = T(A)·S(f)·T(-A)·M), grava candidate.blend e candidate.glb.
O GLB sai em metros, como pede o glTF, qualquer que seja a unidade da cena.
`appliedMatrix` vem em unidades da cena; as demais distancias em mm.
Uso: blender --background --factory-startup --disable-autoexec --python scale.py -- manifest.json
"""
import array
import json
import math
import os
import sys

import bpy
from mathutils import Matrix

OP = "scale_about_anchor"
FACTOR_MIN, FACTOR_MAX = 0.5, 1.5
DEFORM_MODIFIERS = {"ARMATURE", "LATTICE", "CLOTH", "SOFT_BODY", "MESH_DEFORM", "SURFACE_DEFORM", "HOOK",
                    "SHRINKWRAP", "SIMPLE_DEFORM", "CURVE", "WARP", "WAVE", "LAPLACIANDEFORM", "CORRECTIVE_SMOOTH"}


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


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


# ---------------------------------------------------------------- elegibilidade (mesmas regras do inspect)


def scale_facts(matrix):
    cols = [[matrix[r][c] for r in range(3)] for c in range(3)]
    norms = [math.sqrt(sum(v * v for v in col)) for col in cols]
    singular = not all(math.isfinite(n) for n in norms) or min(norms) <= 1e-8
    shear = False
    if not singular:
        for a, b in ((0, 1), (0, 2), (1, 2)):
            cosine = sum(x * y for x, y in zip(cols[a], cols[b])) / (norms[a] * norms[b])
            shear = shear or abs(cosine) > 1e-4
    return singular, shear


def has_armature(obj):
    bone_parent = obj.parent is not None and obj.parent.type == "ARMATURE" and obj.parent_type in ("ARMATURE", "BONE")
    return bone_parent or any(m.type == "ARMATURE" for m in obj.modifiers)


def transform_driven(obj):
    data = obj.animation_data
    return bool(data and (data.action or len(data.drivers) or len(data.nla_tracks)))


def edit_reasons(obj, triangles):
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
    singular, shear = scale_facts(obj.matrix_world)
    if singular:
        reasons.append("singular_scale")
    elif shear:
        reasons.append("shear")
    if not triangles:
        reasons.append("no_geometry")
    # Mesmo criterio da inspecao: alvo desligado na cena nao e avaliado nem aparece nas vistas.
    if not obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).is_evaluated:
        reasons.append("hidden")
    return reasons


# ---------------------------------------------------------------- medidas


def measure(obj, mm):
    """Triangulos e caixa em mundo (mm) da malha avaliada. Informativo: o QA mede de novo, sozinho."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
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
    if not triangles or not all(math.isfinite(v) for v in low + high):
        return 0, None
    return triangles, {"bboxMm": {"min": [v * mm for v in low], "max": [v * mm for v in high]},
                       "dimensionsMm": [(b - a) * mm for a, b in zip(low, high)]}


def anchor_point(spec, view_layer, mm):
    """Apoio em mundo, em unidades da cena."""
    kind = spec.get("kind")
    if kind == "object":
        obj = view_layer.objects.get(spec.get("name")) if isinstance(spec.get("name"), str) else None
        if obj is None:
            raise Refusal("anchor_missing", "O apoio indicado não existe na cena")
        world = obj.matrix_world
        return [world[r][3] for r in range(3)]
    if kind == "world":
        point = spec.get("pointMm")
        if not isinstance(point, list) or len(point) != 3 or not all(is_number(v) for v in point):
            raise Refusal("anchor_invalid", "O ponto de apoio precisa de três números finitos em mm")
        return [v / mm for v in point]
    raise Refusal("anchor_invalid", "Tipo de apoio desconhecido")


def export_glb(view_layer, target, scale_length, path):
    """Exporta so o alvo, em metros e sem pai. Mexe apenas na sessao em memoria, depois da candidata salva."""
    world = target.matrix_world.copy()
    target.parent = None
    target.matrix_world = Matrix.Scale(scale_length, 4) @ world
    target.hide_viewport = False
    target.hide_set(False)
    for obj in view_layer.objects:
        obj.select_set(obj == target)
    view_layer.objects.active = target
    view_layer.update()
    result = bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=True,
        export_animations=False, export_cameras=False, export_lights=False, export_extras=False,
        export_materials="EXPORT", export_texcoords=True, export_normals=True, export_tangents=False,
        export_skins=False, export_morph=False,
        export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False)
    if "FINISHED" not in result or not os.path.isfile(path):
        raise RuntimeError("exportacao GLB falhou")


# ---------------------------------------------------------------- principal


def scale_target(manifest, out_dir, report):
    scene_path = manifest.get("scene")
    target_name = manifest.get("target")
    anchor = manifest.get("anchor")
    factor = manifest.get("factor")
    if not isinstance(target_name, str) or not target_name or not isinstance(anchor, dict):
        raise Refusal("manifest_invalid", "Faltam o alvo ou o apoio")
    if not is_number(factor):
        raise Refusal("factor_invalid", "O fator precisa ser um número finito")
    if not FACTOR_MIN <= factor <= FACTOR_MAX:
        raise Refusal("factor_out_of_range", "O fator precisa ficar entre 0,5 e 1,5")
    if not isinstance(scene_path, str) or not os.path.isfile(scene_path):
        raise Refusal("scene_missing", "Cena não encontrada")

    bpy.ops.wm.open_mainfile(filepath=scene_path, use_scripts=False)
    scene = bpy.context.scene
    view_layer = bpy.context.view_layer
    view_layer.update()
    if scene.unit_settings.system == "NONE":
        raise Refusal("unit_undeclared", "A cena não declara unidade")
    scale_length = scene.unit_settings.scale_length
    mm = 1000.0 * scale_length

    target = view_layer.objects.get(target_name)
    if target is None:
        raise Refusal("target_missing", "O alvo indicado não existe na cena")
    triangles, before = measure(target, mm) if target.type == "MESH" else (0, None)
    reasons = edit_reasons(target, triangles)
    if reasons:
        raise Refusal("target_not_editable", "O alvo não pode ser editado: " + ", ".join(reasons))
    if target.children:
        raise Refusal("target_has_children", "O alvo tem objetos filhos, que se moveriam junto com ele")
    a = anchor_point(anchor, view_layer, mm)

    base = target.matrix_world
    rows = [[factor * base[r][c] for c in range(3)] + [a[r] + factor * (base[r][3] - a[r])] for r in range(3)]
    target.matrix_world = Matrix(rows + [[0.0, 0.0, 0.0, 1.0]])
    view_layer.update()
    _triangles, after = measure(target, mm)

    scrub_ui_paths()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, "candidate.blend"), check_existing=False, copy=True)
    export_glb(view_layer, target, scale_length, os.path.join(out_dir, "candidate.glb"))

    report["files"] = {"candidate": "candidate.blend", "glb": "candidate.glb"}
    report["target"] = target_name
    report["factor"] = factor
    report["mmPerUnit"] = mm
    report["anchorWorldMm"] = [v * mm for v in a]
    report["appliedMatrix"] = [factor, 0.0, 0.0, a[0] * (1.0 - factor), 0.0, factor, 0.0, a[1] * (1.0 - factor),
                               0.0, 0.0, factor, a[2] * (1.0 - factor), 0.0, 0.0, 0.0, 1.0]
    report["before"] = before
    report["after"] = after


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
    report = {"schemaVersion": 1, "op": OP, "ok": False, "blender": bpy.app.version_string, "error": None, "files": {}}
    try:
        scale_target(manifest, out_dir, report)
        report["ok"] = True
    except Refusal as refusal:
        report["error"] = {"code": refusal.code, "message": refusal.message}
        report["files"] = {}
    write_report(out_dir, report)


if __name__ == "__main__":
    main()
