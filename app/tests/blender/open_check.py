"""VultorStudio · leitura externa de arquivos entregues (op open_check).

Somente para testes. Nunca e chamado pelo aplicativo. Abre um .blend e, se pedido, importa um .glb
numa cena vazia, como faria quem recebe a pasta exportada. Mede com codigo proprio: nao usa nenhum
worker do aplicativo nem le laudo algum. Os arquivos de entrada so sao lidos.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python open_check.py -- manifest.json
Manifesto: {schemaVersion:1, op:"open_check", outDir, blend?, glb?}
Laudo: {blend: {mmPerUnit, unitSystem, frame, camera, objects: [{name, type, parent, matrixWorld,
        dimensionsMm, bboxMm, vertices, triangles, materials}]},
        glb: {meshes, vertices, triangles, materials, dimensionsMm, bboxMm, objects: [...]}}
`matrixWorld` vem por linhas, em unidades da cena. Medidas em mm no mundo do Blender (Z para cima).
"""
import json
import os
import sys

import bpy

OP = "open_check"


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
    for key in ("blend", "glb"):
        value = manifest.get(key)
        if value is not None and (not isinstance(value, str) or not os.path.isfile(value)):
            raise RuntimeError("arquivo ausente: " + key)
    return manifest


def write_report(out_dir, report):
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


def measure(obj, depsgraph, mm):
    """Malha avaliada no mundo: caixa em mm, vertices e triangulos."""
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        world = evaluated.matrix_world
        points = [world @ vertex.co for vertex in mesh.vertices]
        mesh.calc_loop_triangles()
        triangles = len(mesh.loop_triangles)
    finally:
        evaluated.to_mesh_clear()
    if not points:
        return None
    low = [min(p[axis] for p in points) * mm for axis in range(3)]
    high = [max(p[axis] for p in points) * mm for axis in range(3)]
    return {"vertices": len(points), "triangles": triangles, "bboxMm": {"min": low, "max": high},
            "dimensionsMm": [high[axis] - low[axis] for axis in range(3)]}


def describe(view_layer, mm):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    objects = []
    for obj in sorted(view_layer.objects, key=lambda o: o.name):
        item = {"name": obj.name, "type": obj.type, "parent": obj.parent.name if obj.parent else None,
                "matrixWorld": [float(obj.matrix_world[r][c]) for r in range(4) for c in range(4)]}
        if obj.type == "MESH":
            item["materials"] = [slot.material.name for slot in obj.material_slots if slot.material]
            measured = measure(obj, depsgraph, mm)
            if measured:
                item.update(measured)
        objects.append(item)
    return objects


def union(objects):
    boxes = [o["bboxMm"] for o in objects if "bboxMm" in o]
    if not boxes:
        return None
    low = [min(b["min"][axis] for b in boxes) for axis in range(3)]
    high = [max(b["max"][axis] for b in boxes) for axis in range(3)]
    return {"bboxMm": {"min": low, "max": high}, "dimensionsMm": [high[axis] - low[axis] for axis in range(3)]}


def main():
    manifest = read_manifest()
    report = {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None, "files": {}}

    if manifest.get("blend"):
        bpy.ops.wm.open_mainfile(filepath=manifest["blend"], use_scripts=False)
        bpy.context.view_layer.update()
        scene = bpy.context.scene
        mm = 1000.0 * scene.unit_settings.scale_length
        report["blend"] = {"mmPerUnit": mm, "unitSystem": scene.unit_settings.system, "frame": scene.frame_current,
                           "camera": scene.camera.name if scene.camera else None,
                           "objects": describe(bpy.context.view_layer, mm)}

    if manifest.get("glb"):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        result = bpy.ops.import_scene.gltf(filepath=manifest["glb"])
        if "FINISHED" not in result:
            raise RuntimeError("o GLB nao foi importado")
        bpy.context.view_layer.update()
        # O GLB esta em metros: a cena vazia usa 1 unidade = 1 m.
        objects = describe(bpy.context.view_layer, 1000.0 * bpy.context.scene.unit_settings.scale_length)
        meshes = [o for o in objects if o["type"] == "MESH" and "bboxMm" in o]
        if not meshes:
            raise RuntimeError("o GLB nao tem malha")
        summary = {"meshes": len(meshes), "vertices": sum(o["vertices"] for o in meshes),
                   "triangles": sum(o["triangles"] for o in meshes),
                   "materials": sorted({name for o in meshes for name in o.get("materials", [])}),
                   "objects": objects}
        summary.update(union(meshes))
        report["glb"] = summary

    write_report(manifest["outDir"], report)


if __name__ == "__main__":
    main()
