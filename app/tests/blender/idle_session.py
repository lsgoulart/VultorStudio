"""VultorStudio · sessao ociosa do Blender (op idle_session).

Somente para testes. Nunca e chamado pelo aplicativo. Fica parado pelo tempo pedido, como um Blender
que o usuario deixou aberto ao lado do estudio. Serve para provar que cancelar um trabalho do estudio
encerra so o processo que o estudio iniciou.
Uso: blender --background --factory-startup --disable-autoexec --python-exit-code 41
     --python idle_session.py -- manifest.json
Manifesto: {schemaVersion:1, op:"idle_session", outDir, seconds}
Grava started.json ao comecar e report.json ao terminar.
"""
import json
import os
import sys
import time

import bpy

OP = "idle_session"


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
    seconds = manifest.get("seconds")
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not 1 <= seconds <= 600:
        raise RuntimeError("seconds invalido")
    return manifest


def write_json(out_dir, name, value):
    tmp = os.path.join(out_dir, name + ".tmp")
    with open(tmp, "w", encoding="utf8") as handle:
        json.dump(value, handle, indent=1, allow_nan=False, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, os.path.join(out_dir, name))


def main():
    manifest = read_manifest()
    out_dir = manifest["outDir"]
    write_json(out_dir, "started.json", {"pid": os.getpid(), "blender": bpy.app.version_string})
    time.sleep(float(manifest["seconds"]))
    write_json(out_dir, "report.json", {"schemaVersion": 1, "op": OP, "ok": True, "blender": bpy.app.version_string,
                                        "error": None, "files": {}})


if __name__ == "__main__":
    main()
