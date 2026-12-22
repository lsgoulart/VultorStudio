"""VultorStudio · estimulos de teste (op mutate).

Somente para testes. Nunca e chamado pelo aplicativo. Abre uma candidata, aplica UM estimulo e
salva um novo .blend em outDir. O arquivo de entrada nunca e alterado.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python mutate.py -- manifest.json
Manifesto: {schemaVersion:1, op:"mutate", outDir, scene, target, fileName, mutation, valueMm?,
            object?, snap?, base?, anchor?, factor?, exportGlb?}

Mutacoes:
  translate_target    desloca o alvo em X do mundo por valueMm (padrao 8)
  material_color      troca a cor base do primeiro material do alvo
  move_protected      desloca um objeto protegido em X do mundo por valueMm (padrao 5)
  camera              desloca a camera ativa em X do mundo por valueMm (padrao 5)
  light               multiplica por 1,25 a energia da primeira luz
  uv                  desloca todas as UVs do alvo em +0,05 U
  vertices_same_bbox  desloca em Z local, por valueMm (padrao 6), os vertices do terco central do alvo;
                      a caixa do alvo fica identica
  add_object          acrescenta um objeto de malha novo a cena
  rename_swap         troca a malha de um objeto protegido por outra geometria com a mesma caixa,
                      mantendo o nome do objeto e o nome da malha
O objeto protegido e `object`, ou VS_Bram_Standin, ou a primeira malha que nao e o alvo.

Limite exato (so em translate_target). O .blend guarda transforms em float32, entao um "2,00 mm"
pedido as cegas cai alguns centesimos de micrometro acima ou abaixo do limite. Com `snap` mais
`base`, `anchor` e `factor` (os mesmos do manifesto do QA), a posicao em X local do alvo e
procurada passo a passo de float32:
  snap "at_limit"     ultima posicao em que o erro de apoio e o erro maximo de vertice ficam <= valueMm
  snap "above_limit"  a posicao float32 seguinte, a primeira que estoura valueMm
`exportGlb: true` grava tambem <fileName sem extensao>.glb com o alvo ja alterado, em metros,
para que o GLB acompanhe a candidata nos testes de limite.
"""
import array
import json
import math
import os
import re
import struct
import sys

import bpy
from mathutils import Matrix

OP = "mutate"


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


def open_scene(path):
    bpy.ops.wm.open_mainfile(filepath=path, use_scripts=False)
    bpy.context.view_layer.update()
    return bpy.context.scene, bpy.context.view_layer, 1000.0 * bpy.context.scene.unit_settings.scale_length


def shift_world_x(obj, value_mm, mm):
    obj.matrix_world = Matrix.Translation((value_mm / mm, 0.0, 0.0)) @ obj.matrix_world


def protected_object(manifest, view_layer, target):
    name = manifest.get("object")
    if name is None and view_layer.objects.get("VS_Bram_Standin") is not None:
        name = "VS_Bram_Standin"
    if name is not None:
        return view_layer.objects[name]
    return sorted((o for o in view_layer.objects if o.type == "MESH" and o != target), key=lambda o: o.name)[0]


# ---------------------------------------------------------------- limite exato em float32


def rows_of(matrix):
    return [[float(matrix[r][c]) for c in range(4)] for r in range(4)]


def transform(rows, p):
    return [rows[r][0] * p[0] + rows[r][1] * p[1] + rows[r][2] * p[2] + rows[r][3] for r in range(3)]


def affine_inverse(m):
    a, b, c = m[0][0], m[0][1], m[0][2]
    d, e, f = m[1][0], m[1][1], m[1][2]
    g, h, i = m[2][0], m[2][1], m[2][2]
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    inv = [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
           [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
           [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]]
    t = [m[0][3], m[1][3], m[2][3]]
    return [row + [-(row[0] * t[0] + row[1] * t[1] + row[2] * t[2])] for row in inv]


def distance(p, q):
    return math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2)


def evaluated_points(obj):
    """Vertices da malha avaliada, em coordenadas locais."""
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = evaluated.to_mesh()
    try:
        co = array.array("f", bytes(12 * len(mesh.vertices)))
        mesh.vertices.foreach_get("co", co)
    finally:
        evaluated.to_mesh_clear()
    values = co.tolist()
    return [values[i:i + 3] for i in range(0, len(values), 3)]


def read_base(manifest):
    """Da base: ponto fisico do apoio no alvo e a posicao prevista (mm) de cada vertice depois da escala."""
    _scene, view_layer, mm = open_scene(manifest["base"])
    target = view_layer.objects[manifest["target"]]
    anchor = manifest["anchor"]
    if anchor["kind"] == "object":
        a = [rows_of(view_layer.objects[anchor["name"]].matrix_world)[r][3] for r in range(3)]
    else:
        a = [v / mm for v in anchor["pointMm"]]
    rows = rows_of(target.matrix_world)
    a_mm = [v * mm for v in a]
    factor = manifest["factor"]
    predicted = []
    for point in evaluated_points(target):
        p = [v * mm for v in transform(rows, point)]
        predicted.append([a_mm[axis] + factor * (p[axis] - a_mm[axis]) for axis in range(3)])
    return {"physical": transform(affine_inverse(rows), a), "a_mm": a_mm, "predicted": predicted}


def ordinal(value):
    """Posicao do float32 na reta: floats vizinhos tem ordinais vizinhos."""
    bits = struct.unpack("<i", struct.pack("<f", value))[0]
    return bits if bits >= 0 else -(bits & 0x7FFFFFFF)


def from_ordinal(number):
    return struct.unpack("<f", struct.pack("<I", number if number >= 0 else ((-number) | 0x80000000)))[0]


def snap_translation(target, view_layer, mm, value_mm, base, mode):
    local = evaluated_points(target)

    def errors(number):
        target.location.x = from_ordinal(number)
        view_layer.update()
        rows = rows_of(target.matrix_world)
        anchor_error = distance([v * mm for v in transform(rows, base["physical"])], base["a_mm"])
        vertex_error = max(distance(expected, [v * mm for v in transform(rows, point)])
                           for expected, point in zip(base["predicted"], local))
        return anchor_error, vertex_error

    def passes(number):
        return max(errors(number)) <= value_mm + 1e-9

    start = target.location.x
    before = rows_of(target.matrix_world)
    target.location.x = start + 1.0
    view_layer.update()
    per_unit = distance([rows_of(target.matrix_world)[r][3] for r in range(3)], [before[r][3] for r in range(3)]) * mm
    low, high = ordinal(start), ordinal(start + 2.0 * value_mm / per_unit)
    if not passes(low) or passes(high):
        raise RuntimeError("intervalo de busca invalido para o limite pedido")
    while high - low > 1:
        middle = (low + high) // 2
        if passes(middle):
            low = middle
        else:
            high = middle
    chosen = low if mode == "at_limit" else high
    anchor_error, vertex_error = errors(chosen)
    return {"snap": mode, "anchorErrorMm": anchor_error, "vertexErrorMaxMm": vertex_error,
            "locationX": target.location.x}


def export_glb(view_layer, target, scale_length, path):
    """Mesmo formato do GLB do editor: so o alvo, sem pai, em metros."""
    world = target.matrix_world.copy()
    target.parent = None
    target.matrix_world = Matrix.Scale(scale_length, 4) @ world
    for obj in view_layer.objects:
        obj.select_set(obj == target)
    view_layer.objects.active = target
    view_layer.update()
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=True,
        export_animations=False, export_cameras=False, export_lights=False, export_extras=False,
        export_materials="EXPORT", export_texcoords=True, export_normals=True, export_tangents=False,
        export_skins=False, export_morph=False,
        export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False)


# ---------------------------------------------------------------- mutacoes


def box_mesh(name, low, high):
    xs, ys, zs = (low[0], high[0]), (low[1], high[1]), (low[2], high[2])
    verts = [(x, y, z) for x in xs for y in ys for z in zs]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    return mesh


def local_box(mesh):
    coords = [v.co for v in mesh.vertices]
    return ([min(c[axis] for c in coords) for axis in range(3)], [max(c[axis] for c in coords) for axis in range(3)])


def mutate(manifest, scene, view_layer, mm, base):
    mutation = manifest.get("mutation")
    value = manifest.get("valueMm")
    target = view_layer.objects[manifest["target"]]

    if mutation == "translate_target":
        value = 8.0 if value is None else value
        if manifest.get("snap") is None:
            shift_world_x(target, value, mm)
            return {"worldXMm": value}
        return snap_translation(target, view_layer, mm, value, base, manifest["snap"])

    if mutation == "material_color":
        material = next(slot.material for slot in target.material_slots if slot.material)
        socket = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"]
        before = list(socket.default_value)
        socket.default_value = (0.9, 0.05, 0.6, 1.0) if before[0] < 0.5 else (0.05, 0.6, 0.9, 1.0)
        return {"material": material.name, "before": before, "after": list(socket.default_value)}

    if mutation == "move_protected":
        obj = protected_object(manifest, view_layer, target)
        shift_world_x(obj, 5.0 if value is None else value, mm)
        return {"object": obj.name, "worldXMm": 5.0 if value is None else value}

    if mutation == "camera":
        shift_world_x(scene.camera, 5.0 if value is None else value, mm)
        return {"object": scene.camera.name, "worldXMm": 5.0 if value is None else value}

    if mutation == "light":
        light = sorted((o for o in view_layer.objects if o.type == "LIGHT"), key=lambda o: o.name)[0]
        before = light.data.energy
        light.data.energy = before * 1.25
        return {"object": light.name, "before": before, "after": light.data.energy}

    if mutation == "uv":
        layer = target.data.uv_layers[0]
        values = array.array("f", bytes(8 * len(layer.data)))
        layer.data.foreach_get("uv", values)
        for i in range(0, len(values), 2):
            values[i] += 0.05
        layer.data.foreach_set("uv", values)
        target.data.update()
        return {"layer": layer.name, "corners": len(values) // 2, "shiftU": 0.05}

    if mutation == "vertices_same_bbox":
        value = 6.0 if value is None else value
        mesh = target.data
        box_before = local_box(mesh)
        low, high = box_before[0][2], box_before[1][2]
        world = target.matrix_world
        delta = value / mm / math.sqrt(sum(world[r][2] ** 2 for r in range(3)))
        third = (high - low) / 3.0
        if not 0.0 < delta < third:
            raise RuntimeError("alvo baixo demais para este estimulo")
        moved = 0
        for vertex in mesh.vertices:
            if low + third < vertex.co.z < high - third:
                vertex.co.z += delta
                moved += 1
        mesh.update()
        if not moved or local_box(mesh) != box_before:
            raise RuntimeError("o estimulo nao preservou a caixa")
        return {"movedVertices": moved, "worldShiftMm": value, "bboxUnchanged": True}

    if mutation == "add_object":
        size = 5.0 / mm
        obj = bpy.data.objects.new("VS_Extra", box_mesh("VS_Extra_Mesh", (-size,) * 3, (size,) * 3))
        scene.collection.objects.link(obj)
        obj.location = (60.0 / mm, 0.0, 0.0)
        return {"object": obj.name}

    if mutation == "rename_swap":
        obj = protected_object(manifest, view_layer, target)
        old = obj.data
        name = old.name
        low, high = local_box(old)
        replacement = box_mesh("VS_tmp_swap", low, high)
        for material in old.materials:
            replacement.materials.append(material)
        counts = [len(old.vertices), len(replacement.vertices)]
        obj.data = replacement
        bpy.data.meshes.remove(old)
        replacement.name = name
        if obj.data.name != name:
            raise RuntimeError("a malha trocada nao ficou com o nome original")
        return {"object": obj.name, "mesh": name, "vertices": counts}

    raise RuntimeError("mutacao desconhecida")


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    file_name = manifest.get("fileName")
    if not isinstance(file_name, str) or not re.fullmatch(r"[A-Za-z0-9_\-]{1,64}\.blend", file_name):
        raise RuntimeError("fileName invalido")
    if manifest.get("snap") not in (None, "at_limit", "above_limit"):
        raise RuntimeError("snap invalido")
    base = read_base(manifest) if manifest.get("snap") else None
    scene, view_layer, mm = open_scene(manifest["scene"])
    detail = mutate(manifest, scene, view_layer, mm, base)
    view_layer.update()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, file_name), check_existing=False, copy=True)
    files = {"scene": file_name}
    if manifest.get("exportGlb"):
        files["glb"] = file_name[:-len(".blend")] + ".glb"
        export_glb(view_layer, view_layer.objects[manifest["target"]], scene.unit_settings.scale_length,
                   os.path.join(out_dir, files["glb"]))
    write_report(out_dir, {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None,
                           "files": files, "mutation": manifest["mutation"], "detail": detail})


if __name__ == "__main__":
    main()
