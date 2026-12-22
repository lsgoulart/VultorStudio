"""VultorStudio · estimulo de teste (op rename_object).

Somente para testes. Nunca e chamado pelo aplicativo. Abre uma cena, troca o nome de UM objeto e
salva um novo .blend em outDir. O arquivo de entrada nunca e alterado.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python rename_object.py -- manifest.json
Manifesto: {schemaVersion:1, op:"rename_object", outDir, scene, object, newName, fileName}
"""
import json
import os
import re
import sys

import bpy

OP = "rename_object"


def main():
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
    scene = manifest.get("scene")
    file_name = manifest.get("fileName")
    new_name = manifest.get("newName")
    if not isinstance(out_dir, str) or not os.path.isdir(out_dir):
        raise RuntimeError("outDir invalido")
    if not isinstance(scene, str) or not os.path.isfile(scene):
        raise RuntimeError("scene invalida")
    if not isinstance(file_name, str) or not re.fullmatch(r"[A-Za-z0-9_\-]{1,64}\.blend", file_name):
        raise RuntimeError("fileName invalido")
    if not isinstance(new_name, str) or not new_name:
        raise RuntimeError("newName invalido")
    target = os.path.join(out_dir, file_name)
    if os.path.exists(target):
        raise RuntimeError("arquivo ja existe")
    bpy.ops.wm.open_mainfile(filepath=scene, load_ui=False, use_scripts=False)
    obj = bpy.data.objects.get(manifest.get("object"))
    if obj is None:
        raise RuntimeError("objeto ausente")
    obj.name = new_name
    bpy.ops.wm.save_as_mainfile(filepath=target, check_existing=False, copy=True)
    report = {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None,
              "files": {"scene": file_name}, "name": obj.name}
    tmp = os.path.join(out_dir, "report.json.tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(report, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, "report.json"))


if __name__ == "__main__":
    main()
