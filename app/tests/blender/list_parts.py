"""VultorStudio · leitura de partes, materiais e GLB de uma entrega (op list_parts).

Somente para testes (src-tauri/tests/create.rs). Nunca e chamado pelo aplicativo. Abre o .blend como
faria quem recebe a pasta exportada e, se pedido, importa o .glb numa cena vazia. Mede com codigo
proprio: nao usa nenhum worker do aplicativo nem le laudo algum. Os arquivos de entrada so sao lidos.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python list_parts.py -- manifest.json
Manifesto: {schemaVersion:1, op:"list_parts", outDir, blend, glb?}
Laudo: {blend: {mmPerUnit, libraries, images, materials: [{name, users, nodeTypes, imageNodes,
                baseColorLinked, baseColor}],
                objects: [{name, type, parent, collections, hideRender, inViewLayer, modifiers,
                materials, vertices?, faces?, triangles?, bboxMm?}]},
        glb: {meshes, triangles, images, materials: [...], bboxMm, dimensionsMm}}
`baseColor` e a cor base do Principled em sRGB 0..255. Caixas em mm no mundo do Blender (Z para cima).
Em `objects`, a caixa vem da malha avaliada quando o objeto esta na camada de visualizacao e da malha
guardada (com a matriz gravada no arquivo) quando esta oculto, como a copia de entrega.
"""
import json
import os
import sys

import bpy

OP = "list_parts"
IMAGE_NODES = ("ShaderNodeTexImage", "ShaderNodeTexEnvironment")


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
    if not isinstance(manifest.get("blend"), str) or not os.path.isfile(manifest["blend"]):
        raise RuntimeError("arquivo ausente: blend")
    glb = manifest.get("glb")
    if glb is not None and (not isinstance(glb, str) or not os.path.isfile(glb)):
        raise RuntimeError("arquivo ausente: glb")
    return manifest


def srgb(value):
    value = min(1.0, max(0.0, value))
    encoded = 12.92 * value if value <= 0.0031308 else 1.055 * value ** (1.0 / 2.4) - 0.055
    return 255.0 * encoded


def box(points, mm):
    if not points:
        return None
    return {"min": [min(p[axis] for p in points) * mm for axis in range(3)],
            "max": [max(p[axis] for p in points) * mm for axis in range(3)]}


def describe_materials():
    out = []
    for material in sorted(bpy.data.materials, key=lambda m: m.name):
        nodes = list(material.node_tree.nodes) if material.node_tree else []
        item = {"name": material.name, "users": material.users, "nodeTypes": sorted(n.bl_idname for n in nodes),
                "imageNodes": sum(1 for n in nodes if n.bl_idname in IMAGE_NODES),
                "baseColorLinked": False, "baseColor": None}
        for node in nodes:
            if node.bl_idname == "ShaderNodeBsdfPrincipled":
                socket = node.inputs["Base Color"]
                item["baseColorLinked"] = bool(socket.is_linked)
                item["baseColor"] = [srgb(socket.default_value[i]) for i in range(3)]
        out.append(item)
    return out


def describe_images():
    return [{"name": image.name, "source": image.source, "filepath": image.filepath, "packed": image.packed_file is not None}
            for image in bpy.data.images if image.type not in {"RENDER_RESULT", "COMPOSITING"}]


def describe_objects(mm):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    visible = {obj.name for obj in bpy.context.view_layer.objects}
    out = []
    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        item = {"name": obj.name, "type": obj.type, "parent": obj.parent.name if obj.parent else None,
                "collections": sorted(c.name for c in obj.users_collection), "hideRender": bool(obj.hide_render),
                "inViewLayer": obj.name in visible, "modifiers": [m.type for m in obj.modifiers],
                "materials": [slot.material.name for slot in obj.material_slots if slot.material]}
        if obj.type in {"MESH", "CURVE"} and obj.name in visible:
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            try:
                mesh.calc_loop_triangles()
                item["vertices"] = len(mesh.vertices)
                item["triangles"] = len(mesh.loop_triangles)
                item["bboxMm"] = box([evaluated.matrix_world @ v.co for v in mesh.vertices], mm)
            finally:
                evaluated.to_mesh_clear()
        elif obj.type == "MESH":
            mesh = obj.data
            item["vertices"] = len(mesh.vertices)
            item["faces"] = len(mesh.polygons)
            item["triangles"] = sum(len(p.vertices) - 2 for p in mesh.polygons)
            item["bboxMm"] = box([obj.matrix_world @ v.co for v in mesh.vertices], mm)
        out.append(item)
    return out


def main():
    manifest = read_manifest()
    report = {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None, "files": {}}

    bpy.ops.wm.open_mainfile(filepath=manifest["blend"], use_scripts=False)
    bpy.context.view_layer.update()
    mm = 1000.0 * bpy.context.scene.unit_settings.scale_length
    report["blend"] = {"mmPerUnit": mm, "libraries": len(bpy.data.libraries), "images": describe_images(),
                       "materials": describe_materials(), "objects": describe_objects(mm)}

    if manifest.get("glb"):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=manifest["glb"]):
            raise RuntimeError("o GLB nao foi importado")
        bpy.context.view_layer.update()
        # O GLB esta em metros e a cena vazia usa 1 unidade = 1 m.
        objects = describe_objects(1000.0 * bpy.context.scene.unit_settings.scale_length)
        meshes = [o for o in objects if o["type"] == "MESH" and o.get("bboxMm")]
        if not meshes:
            raise RuntimeError("o GLB nao tem malha")
        low = [min(o["bboxMm"]["min"][axis] for o in meshes) for axis in range(3)]
        high = [max(o["bboxMm"]["max"][axis] for o in meshes) for axis in range(3)]
        report["glb"] = {"meshes": len(meshes), "triangles": sum(o["triangles"] for o in meshes),
                         "images": describe_images(), "materials": describe_materials(),
                         "bboxMm": {"min": low, "max": high}, "dimensionsMm": [high[axis] - low[axis] for axis in range(3)]}

    tmp = os.path.join(manifest["outDir"], "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(manifest["outDir"], "report.json"))


if __name__ == "__main__":
    main()
