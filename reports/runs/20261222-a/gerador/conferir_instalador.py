# Lê o instalador NSIS sem executá-lo e confere o que ele carrega contra a build:
# o executável e cada arquivo de resources têm de estar dentro dele, byte a byte.
# Uso: python -I conferir_instalador.py <instalador.exe> <executável da build> <pasta resources> <saída.json>
#
# O instalador do Tauri usa `SetCompressor /SOLID lzma`: depois do cabeçalho "NullsoftInst" vem um único
# fluxo LZMA com o cabeçalho do instalador e, em seguida, cada arquivo como [tamanho em 4 bytes][conteúdo].
import hashlib
import io
import json
import lzma
import os
import struct
import sys
import time

setup_path, exe_path, resources, out_path = sys.argv[1:5]


def sha(data):
    return hashlib.sha256(data).hexdigest()


setup = open(setup_path, "rb").read()
mark = setup.find(b"\xef\xbe\xad\xdeNullsoftInst")
if mark < 4:
    raise SystemExit("cabeçalho NullsoftInst não encontrado")
flags, _sig, _name, header_len, following = struct.unpack("<II12sII", setup[mark - 4:mark + 24])
stream_at = mark + 24
if setup[stream_at] != 0x5D:
    raise SystemExit("o fluxo depois do cabeçalho não começa com propriedades LZMA (0x5D): %#x" % setup[stream_at])
props = setup[stream_at]
dict_size = struct.unpack("<I", setup[stream_at + 1:stream_at + 5])[0]
lc, rest = props % 9, props // 9
lp, pb = rest % 5, rest // 5
decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[{"id": lzma.FILTER_LZMA1, "dict_size": dict_size, "lc": lc, "lp": lp, "pb": pb}])
# O fluxo do NSIS não traz tamanho nem marca de fim: o que sobra no arquivo depois dele é o CRC.
packed = setup[stream_at + 5:mark - 4 + following]
chunks = []
try:
    chunks.append(decoder.decompress(packed))
except lzma.LZMAError as error:
    raise SystemExit("falha ao ler o fluxo LZMA: %s" % error)
data = b"".join(chunks)
if struct.unpack("<I", data[:4])[0] != header_len:
    raise SystemExit("o primeiro bloco não tem o tamanho de cabeçalho anunciado")


def find_block(content):
    """Posição do conteúdo dentro do fluxo quando ele aparece como bloco [tamanho][conteúdo], ou -1."""
    at = data.find(struct.pack("<I", len(content)) + content)
    return at + 4 if at >= 0 else -1


report = {"installer": os.path.basename(setup_path), "installerBytes": len(setup), "installerSha256": sha(setup), "compression": "lzma sólido",
          "dictBytes": dict_size, "unpackedBytes": len(data), "headerBytes": header_len, "files": [], "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
problems = []

for folder, _dirs, names in sorted(os.walk(resources)):
    for name in sorted(names):
        full = os.path.join(folder, name)
        content = open(full, "rb").read()
        found = find_block(content) >= 0
        report["files"].append({"path": "resources/" + os.path.relpath(full, resources).replace(os.sep, "/"), "bytes": len(content), "sha256": sha(content), "identical": found})
        if not found:
            problems.append("recurso ausente ou diferente dentro do instalador: " + name)

exe = open(exe_path, "rb").read()
prefix = struct.pack("<I", len(exe)) + exe[:4096]
at = data.find(prefix)
if at < 0:
    raise SystemExit("o executável não foi achado dentro do instalador pelo tamanho e pelo início")
inside = data[at + 4:at + 4 + len(exe)]
if len(inside) != len(exe):
    raise SystemExit("o bloco do executável termina antes do tamanho anunciado")
different = [i for i in range(len(exe)) if exe[i] != inside[i]]
spans = []
for i in different:
    if spans and i == spans[-1][1] + 1:
        spans[-1][1] = i
    else:
        spans.append([i, i])
context = []
for first, last in spans:
    lo, hi = max(0, first - 24), min(len(exe), last + 1)
    context.append({"offset": first, "bytes": last - first + 1, "build": exe[lo:hi].decode("latin-1"), "installer": inside[lo:hi].decode("latin-1")})
report["executable"] = {"bytes": len(exe), "buildSha256": sha(exe), "insideInstallerSha256": sha(inside), "differingBytes": len(different), "differences": context}
expected = len(different) == 3 and len(spans) == 1 and context[0]["build"].endswith("__TAURI_BUNDLE_TYPE_VAR_UNK") and context[0]["installer"].endswith("__TAURI_BUNDLE_TYPE_VAR_NSS")
if different and not expected:
    problems.append("o executável dentro do instalador difere da build além da marca do tipo de pacote: %d byte(s)" % len(different))
report["problems"] = problems
report["result"] = "CONFERE" if not problems else "DIVERGE"
with io.open(out_path, "w", encoding="utf8", newline="\n") as handle:
    json.dump(report, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
print(report["result"], "| recursos idênticos:", sum(1 for f in report["files"] if f["identical"]), "de", len(report["files"]),
      "| executável: %d byte(s) diferentes" % len(different), "| sha de dentro:", report["executable"]["insideInstallerSha256"][:16])
sys.exit(1 if problems else 0)
