"""VultorStudio · worker de sondagem (op probe).

Contrato em app/docs/BLENDER_WORKERS.md, item 1. Informa versao e recursos do Blender instalado.
Uso: blender --background --factory-startup --disable-autoexec --python probe.py -- manifest.json
"""
import json
import os
import platform
import sys

import bpy

OP = "probe"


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


def has_cycles():
    try:
        bpy.context.scene.render.engine = "CYCLES"
    except TypeError:
        return False
    return bpy.context.scene.render.engine == "CYCLES"


def main():
    manifest = read_manifest()
    write_report(manifest["outDir"], {
        "schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string, "error": None, "files": {},
        "versionString": bpy.app.version_string,
        "version": list(bpy.app.version),
        "python": platform.python_version(),
        "cycles": has_cycles(),
        "gltfExport": "gltf" in dir(bpy.ops.export_scene),
        "gltfImport": "gltf" in dir(bpy.ops.import_scene),
    })


if __name__ == "__main__":
    main()
