"""VultorStudio · estimulo de teste do caminho de criacao (op create_mutate). Nao faz parte do produto.

Abre uma copia do source.blend gerado pelo construtor, aplica UM defeito proposital na copia de
entrega e grava source.blend e prop.glb novos em outDir. O arquivo de entrada nunca e gravado.
Serve para provar que o QA de criacao reprova cada defeito.
Uso: blender --background --factory-startup --disable-autoexec --python create_mutate.py -- manifest.json
"""
import json
import os
import sys

import bmesh
import bpy
from mathutils import Matrix

OP = "create_mutate"
MUTATIONS = ("open_edge", "duplicate_face", "collapse_uv", "degenerate", "scale", "flat_plane", "both_visible",
             "non_finite", "glb_zup")


def main():
    manifest_path = sys.argv[sys.argv.index("--") + 1]
    with open(manifest_path, "r", encoding="utf8") as handle:
        manifest = json.load(handle)
    if manifest.get("schemaVersion") != 1 or manifest.get("op") != OP:
        raise RuntimeError("manifesto incompativel")
    out_dir = manifest["outDir"]
    mutation = manifest["mutation"]
    if not os.path.isdir(out_dir) or mutation not in MUTATIONS:
        raise RuntimeError("manifesto invalido")

    bpy.ops.wm.open_mainfile(filepath=manifest["source"], use_scripts=False)
    delivery = bpy.data.objects[manifest["deliveryObject"]]
    mesh = delivery.data
    detail = {}

    if mutation == "scale":
        factor = float(manifest["factor"])
        mesh.transform(Matrix.Scale(factor, 4))
        root = bpy.data.objects["VS_Sling_Root"]
        root.scale = (factor, factor, factor)
        detail["factor"] = factor
    elif mutation == "non_finite":
        mesh.vertices[0].co.x = float("nan")
    elif mutation == "glb_zup":
        pass  # a geometria fica igual; so o eixo do arquivo exportado muda
    elif mutation == "both_visible":
        delivery.hide_render = False
        for collection in delivery.users_collection:
            collection.hide_render = False
    elif mutation == "flat_plane":
        image = bpy.data.images.new("VS_test_concept", 64, 64)
        material = mesh.materials[0]
        tree = material.node_tree
        shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
        texture = tree.nodes.new("ShaderNodeTexImage")
        texture.image = image
        tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
        mesh.clear_geometry()
        mesh.from_pydata([(-0.05, 0.0, -0.04), (0.05, 0.0, -0.04), (0.05, 0.0, 0.12), (-0.05, 0.0, 0.12)], [],
                         [(0, 1, 2), (0, 2, 3)])
        layer = mesh.uv_layers.new(name="UVMap")
        for loop, uv in zip(layer.uv, ((0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1))):
            loop.vector = uv
        mesh.update()
    else:
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.faces.ensure_lookup_table()
        face = max(bm.faces, key=lambda f: f.calc_area())
        if mutation == "open_edge":
            bm.faces.remove(face)
        elif mutation == "duplicate_face":
            bmesh.ops.duplicate(bm, geom=[face])
        elif mutation == "collapse_uv":
            layer = bm.loops.layers.uv.active
            for other in list(bm.faces)[:12]:
                for loop in other.loops:
                    loop[layer].uv = (0.5, 0.5)
        elif mutation == "degenerate":
            face.verts[0].co = face.verts[1].co.copy()
        detail["faceArea"] = face.calc_area() if face.is_valid else None
        bm.to_mesh(mesh)
        bm.free()
        mesh.update()

    # Exporta o GLB da copia alterada com as mesmas opcoes do produto (MD-09) e salva o fonte alterado.
    # Com coordenada nao finita nao ha GLB: o teste usa o GLB original.
    files = {"source": "source.blend"}
    if mutation != "non_finite":
        flags = [(c, c.hide_viewport) for c in delivery.users_collection]
        for collection, _ in flags:
            collection.hide_viewport = False
        view_layer = bpy.context.view_layer
        view_layer.update()
        for other in view_layer.objects:
            other.select_set(False)
        delivery.select_set(True)
        view_layer.objects.active = delivery
        bpy.ops.export_scene.gltf(
            filepath=os.path.join(out_dir, "prop.glb"), export_format="GLB", use_selection=True,
            export_yup=mutation != "glb_zup", export_apply=True, export_animations=False, export_cameras=False,
            export_lights=False, export_extras=False, export_materials="EXPORT", export_texcoords=True,
            export_normals=True, export_tangents=False, export_skins=False, export_morph=False,
            export_draco_mesh_compression_enable=False, export_meshopt_compression_enable=False)
        delivery.select_set(False)
        for collection, hidden in flags:
            collection.hide_viewport = hidden
        files["glb"] = "prop.glb"
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir, "source.blend"), check_existing=False)

    report = {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None,
              "files": files, "mutation": mutation, "detail": detail}
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
    os.replace(tmp, os.path.join(out_dir, "report.json"))


main()
