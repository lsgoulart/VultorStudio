# Preenche reports/MORNING.md e reports/runs/20261222-a/RUN.md com os números lidos da evidência final.
# Uso: python -I gerar_relatorios.py <raiz do kit> <ensaio> <build log> <auditoria> <blender-create> <blender-edit> <conteúdo do instalador>
import datetime
import hashlib
import io
import json
import os
import re
import sys
import time

root, smoke, buildlog, audit, bcreate, bedit, packed = sys.argv[1:8]
here = os.path.dirname(os.path.abspath(__file__))
run = os.path.join(root, "reports", "runs", "20261222-a")
gates = os.path.join(run, "gates")
native = os.path.join(run, "native")
app = os.path.join(root, "app")


def read(path):
    with io.open(path, encoding="utf8", errors="replace") as handle:
        return handle.read()


def sha(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def exits(log):
    """Todos os `exit=N` do registro. Um registro sem nenhum é erro de quem gerou."""
    found = [int(v) for v in re.findall(r"^exit=(\d+)\s*$", read(log), flags=re.M)]
    if not found:
        raise SystemExit("registro sem exit=: " + log)
    return found


def ok(log):
    codes = exits(log)
    if any(codes):
        raise SystemExit("registro com falha: %s %s" % (log, codes))
    return True


def stamp(path):
    """Hora local em que o registro foi fechado."""
    return time.strftime("%H:%M", time.localtime(os.path.getmtime(path)))


def dots(n):
    return "{:,}".format(n).replace(",", ".")


SKIP = {"node_modules", "dist", "target", "test-results", "__pycache__", "gen"}


def newest(parts):
    """(mtime, caminho) do arquivo mais novo entre as fontes dadas, relativas a app/."""
    best = (0.0, "")
    for part in parts:
        full = os.path.join(app, *part.split("/"))
        if os.path.isfile(full):
            best = max(best, (os.path.getmtime(full), part))
            continue
        if not os.path.isdir(full):
            raise SystemExit("fonte ausente: " + part)
        for folder, dirs, names in os.walk(full):
            dirs[:] = [d for d in dirs if d not in SKIP]
            for name in names:
                path = os.path.join(folder, name)
                best = max(best, (os.path.getmtime(path), os.path.relpath(path, app).replace(os.sep, "/")))
    return best


def started(log):
    """Início do registro, lido do cabeçalho `# <data ISO> <comando>` que cada portão grava antes de rodar."""
    with io.open(log, encoding="utf8", errors="replace") as handle:
        first = handle.readline()
    found = re.match(r"# (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d) ", first)
    if not found:
        raise SystemExit("registro sem cabeçalho de início: " + log)
    return datetime.datetime.fromisoformat(found.group(1)).timestamp()


def fresh(log, parts):
    """Recusa o registro que começou antes da última mudança numa fonte que ele cobre."""
    when, path = newest(parts)
    if started(log) <= when:
        raise SystemExit("registro anterior à fonte: %s começou às %s, %s mudou às %s" % (
            os.path.basename(log), time.strftime("%H:%M:%S", time.localtime(started(log))), path, time.strftime("%H:%M:%S", time.localtime(when))))


exe = os.path.join(app, "src-tauri", "target", "release", "vultorstudio.exe")
setup = os.path.join(app, "src-tauri", "target", "release", "bundle", "nsis", "VultorStudio_0.1.0_x64-setup.exe")
exe_sha, setup_sha = sha(exe), sha(setup)

summary = json.loads(read(os.path.join(native, smoke, "native-smoke.json")))
if summary["result"] != "PASSOU" or summary["exeSha256"] != exe_sha:
    raise SystemExit("o ensaio %s não passou ou não é desta build (%s)" % (smoke, summary["exeSha256"]))
if "cópia" not in summary["ranFrom"]:
    raise SystemExit("o ensaio não rodou da cópia fora do projeto")
if summary.get("logErrors") or summary.get("consoleErrors"):
    raise SystemExit("ensaio com erro no diário ou no console")
steps = summary["steps"]
if not all(s["ok"] for s in steps):
    raise SystemExit("passo reprovado no ensaio")


def step(prefix):
    for s in steps:
        if s["name"].startswith(prefix):
            return s
    raise SystemExit("passo não encontrado: " + prefix)


audit_data = json.loads(read(os.path.join(native, audit)))
if audit_data["findings"]:
    raise SystemExit("auditoria com achados")
if audit_data["exeBytes"] != os.path.getsize(exe):
    raise SystemExit("a auditoria não é desta build")
log_note = [n["detail"] for n in audit_data["notes"] if n["area"] == "diário"]
if not log_note:
    raise SystemExit("a auditoria não leu o diário")

integ = json.loads(read(os.path.join(run, "app", "integration-summary.json")))
totals = integ["totals"]
if totals["failed"] or totals["ignored"] or any(t["exitCode"] for t in integ["targets"]):
    raise SystemExit("integração com falha ou teste ignorado")
ok(os.path.join(gates, "final-03-integration.log"))

cargo_log = os.path.join(gates, "final-04-cargo-test.log")
ok(cargo_log)
results = re.findall(r"test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored", read(cargo_log))
if not results or any(r[0] != "ok" for r in results):
    raise SystemExit("cargo test com resultado diferente de ok")
cargo_passed = sum(int(r[1]) for r in results)
cargo_failed = sum(int(r[2]) for r in results)
cargo_ignored = sum(int(r[3]) for r in results)
if cargo_failed or cargo_ignored != 1:
    raise SystemExit("cargo test: %d falhas, %d ignorados" % (cargo_failed, cargo_ignored))
if "test d04_app_process ... ignored" not in read(cargo_log):
    raise SystemExit("o ignorado do cargo test não é o processo auxiliar")

unit = re.search(r"Tests\s+(\d+) passed \((\d+)\)", read(os.path.join(gates, "final-07-unit.log")))
e2e = re.search(r"^\s*(\d+) passed \(([^)]+)\)", read(os.path.join(gates, "final-08-e2e.log")), flags=re.M)
e2e_text = read(os.path.join(gates, "final-08-e2e.log"))
if re.search(r"^\s*\d+ (failed|flaky|skipped|did not run)", e2e_text, flags=re.M):
    raise SystemExit("E2E com falha, instável ou pulado")
e2e_time = re.sub(r"(\d)([a-z])", r"\1 \2", e2e.group(2).replace(".", ",")).replace(" m", " min")
dist = re.search(r"verify-dist: OK\. (\d+) arquivo", read(os.path.join(gates, "final-09-build.log")))
create_self = re.search(r"(\d+)/(\d+) cenários passaram", read(os.path.join(gates, "final-11-blender-selftest-create.log")))
edit_text = read(os.path.join(gates, "final-12-blender-selftest-edit.log"))
edit_pass = len(re.findall(r"^PASS ", edit_text, flags=re.M))
edit_fail = len(re.findall(r"^FAIL ", edit_text, flags=re.M))
if create_self.group(1) != create_self.group(2) or edit_fail:
    raise SystemExit("autoteste do Blender com falha")
for name in ("final-01-fmt.log", "final-02-clippy.log", "final-05-lint.log", "final-06-typecheck.log", "final-07-unit.log", "final-08-e2e.log",
             "final-09-build.log", "final-10-clean-install.log", "final-11-blender-selftest-create.log", "final-12-blender-selftest-edit.log",
             "final-13-contracts.log"):
    ok(os.path.join(gates, name))
ok(os.path.join(native, buildlog))
ok(os.path.join(native, smoke + ".log"))

contracts_log = read(os.path.join(gates, "final-13-contracts.log"))
contracts_seen = re.search(r"(\d+) trocas reais em \d+ arquivos; (\d+) formas distintas conferidas em (\d+) de (\d+) comandos", contracts_log)
if not contracts_seen or "Contrato: nenhuma divergência." not in contracts_log or contracts_seen.group(3) != contracts_seen.group(4) or "Sem amostra de resposta" in contracts_log:
    raise SystemExit("contratos: divergência ou comando sem amostra")
contracts_text = "nenhuma divergência; %s trocas, %s formas, %s de %s comandos" % contracts_seen.groups()

u04 = summary["facts"]["u04"]
if u04["findings"]:
    raise SystemExit("U04 com achados")

# Primeira abertura com a pasta de dados padrão, no mesmo executável.
first_dir = os.path.join(native, "primeira-abertura-pasta-padrao")
first = json.loads(read(os.path.join(first_dir, "primeira-abertura.json")))
if first["result"] != "PASSOU" or first["exeSha256"] != exe_sha or first["checks"]["projects"] != 0 or not first["restored"]:
    raise SystemExit("a primeira abertura na pasta padrão não passou ou não é desta build")
ok(os.path.join(native, "primeira-abertura-pasta-padrao.log"))

# Cada registro tem de ter começado depois da última mudança nas fontes que ele cobre.
RUST = ["src-tauri/src", "src-tauri/tests", "src-tauri/resources", "src-tauri/capabilities", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
        "src-tauri/build.rs", "src-tauri/tauri.conf.json", "tests/blender"]
WEB = ["src", "tests/e2e", "tests/unit", "public", "index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
       "vitest.config.ts", "eslint.config.js"]
WORKERS = ["src-tauri/resources/blender", "tests/blender"]
gate = lambda name: os.path.join(gates, name)
fresh(gate("final-01-fmt.log"), RUST)
fresh(gate("final-02-clippy.log"), RUST)
fresh(gate("final-03-integration.log"), RUST + ["scripts/integration.mjs"])
fresh(gate("final-04-cargo-test.log"), RUST)
fresh(gate("final-05-lint.log"), WEB + ["scripts", "tests"])
for name in ("final-06-typecheck.log", "final-07-unit.log", "final-08-e2e.log"):
    fresh(gate(name), WEB)
fresh(gate("final-09-build.log"), WEB + ["scripts/verify-dist.mjs"])
fresh(gate("final-10-clean-install.log"), WEB + ["scripts", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"])
fresh(gate("final-11-blender-selftest-create.log"), WORKERS + ["scripts/blender-selftest-create.mjs"])
fresh(gate("final-12-blender-selftest-edit.log"), WORKERS + ["scripts/blender-selftest-edit.mjs"])
fresh(gate("final-13-contracts.log"), RUST + ["src/bridge/types.ts", "scripts/check-contracts.mjs"])
fresh(os.path.join(native, buildlog), RUST + WEB + ["scripts/build-release.mjs", "scripts/audit-bundle.mjs", "scripts/verify-dist.mjs"])
fresh(os.path.join(native, smoke + ".log"), ["scripts/native-smoke.mjs", "scripts/lib"])
if started(gate("final-13-contracts.log")) <= os.path.getmtime(gate("final-03-integration.log")):
    raise SystemExit("a conferência de contratos é anterior à integração que gravou as amostras")
if os.path.getmtime(exe) <= newest(RUST + WEB)[0]:
    raise SystemExit("o executável é anterior à última mudança de fonte: " + newest(RUST + WEB)[1])
# O empacotador do Tauri grava a marca do tipo de pacote no executável, empacota e desfaz a marca: o executável ao lado
# fica alguns milissegundos mais novo que o instalador. O que liga os dois é a leitura do conteúdo do instalador.
content = json.loads(read(os.path.join(native, packed)))
inner = content["executable"]
if content["result"] != "CONFERE" or content["installerSha256"] != setup_sha or inner["buildSha256"] != exe_sha:
    raise SystemExit("a conferência do conteúdo do instalador não passou ou não é desta build")
if len(content["files"]) != 12 or not all(f["identical"] for f in content["files"]) or inner["differingBytes"] not in (0, 3):
    raise SystemExit("o instalador não carrega os 12 recursos da build ou o executável difere além da marca do tipo de pacote")
if started(os.path.join(native, "primeira-abertura-pasta-padrao.log")) <= os.path.getmtime(exe):
    raise SystemExit("a primeira abertura na pasta padrão é anterior ao executável")
if started(os.path.join(native, smoke + ".log")) <= os.path.getmtime(exe):
    raise SystemExit("o ensaio nativo começou antes de o executável ficar pronto")
if os.path.getmtime(os.path.join(native, audit)) <= os.path.getmtime(os.path.join(native, smoke, "native-smoke.json")):
    raise SystemExit("a auditoria é anterior ao fim do ensaio cujo diário ela leu")
last_source = newest(RUST + WEB + ["scripts"])

# Exportação do que está preparado no Git: prova que a fonte versionada, sozinha, monta o aplicativo.
repo_log = gate("repo-01-exportacao-git.log")
ok(repo_log)
fresh(repo_log, RUST + WEB + ["scripts"])
repo_text = read(repo_log)
repo_files = re.search(r"arquivos na árvore: (\d+) · arquivos exportados: (\d+)", repo_text)
repo_unit = re.search(r"Tests\s+(\d+) passed \((\d+)\)", repo_text)
repo_e2e = re.search(r"^\s*(\d+) passed \(", repo_text, flags=re.M)
if (not repo_files or repo_files.group(1) != repo_files.group(2) or "arquivos diferentes: 0" not in repo_text or not repo_unit
        or repo_unit.group(1) != repo_unit.group(2) or not repo_e2e or repo_e2e.group(1) != e2e.group(1)
        or re.search(r"^\s*\d+ (failed|flaky|skipped|did not run)", repo_text, flags=re.M)
        or "Finished `dev` profile" not in repo_text or len(exits(repo_log)) != 11):
    raise SystemExit("a exportação do repositório não está completa")

# Na mesma exportação, depois dos portões: a build de uso e o ensaio nativo no executável que ela montou.
repo_build, repo_smoke = gate("repo-04-build-na-exportacao.log"), gate("repo-05-ensaio-na-exportacao.log")
ok(repo_build)
ok(repo_smoke)
repo_steps = re.search(r"^Ensaio nativo: PASSOU\. (\d+) de (\d+) passos", read(repo_smoke), flags=re.M)
if ("Auditoria do pacote: nenhum achado." not in read(repo_build) or len(exits(repo_build)) != 2 or not repo_steps
        or repo_steps.group(1) != repo_steps.group(2) or int(repo_steps.group(1)) != len(steps)
        or started(repo_build) <= os.path.getmtime(repo_log) or started(repo_smoke) <= os.path.getmtime(repo_build)):
    raise SystemExit("a build ou o ensaio na exportação do repositório não passou, ou não é da exportação conferida")

gate_rows = [
    ("`cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`", "saída 0", "final-01-fmt.log"),
    ("`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`", "saída 0, nenhum aviso", "final-02-clippy.log"),
    ("`npm run test:integration` (9 alvos, Blender real)", "%d passaram, %d falharam, %d ignorados" % (totals["passed"], totals["failed"], totals["ignored"]), "final-03-integration.log"),
    ("`cargo test --manifest-path src-tauri/Cargo.toml` (núcleo + os 9 alvos; `BLENDER_BIN` no mesmo Blender 5.2.1 que o aplicativo detecta)", "%d passaram, 0 falharam, 1 ignorado (ver Skips)" % cargo_passed, "final-04-cargo-test.log"),
    ("`npm run lint`", "saída 0", "final-05-lint.log"),
    ("`npm run typecheck`", "saída 0", "final-06-typecheck.log"),
    ("`npm run test:unit`", "%s de %s passaram" % (unit.group(1), unit.group(2)), "final-07-unit.log"),
    ("`npm run test:e2e` (ponte simulada, quatro larguras)", "%s passaram em %s; nenhum pulado" % (e2e.group(1), e2e_time), "final-08-e2e.log"),
    ("`npm run build` · `npm run verify:dist`", "saída 0; %s arquivos conferidos, sem ponte simulada" % dist.group(1), "final-09-build.log"),
    ("Instalação limpa: `npm ci` em cópia isolada, depois lint, tipos, unidade, build e `cargo metadata --locked`", "tudo com saída 0", "final-10-clean-install.log"),
    ("`node scripts/blender-selftest-create.mjs` (workers de criação, Blender real)", "%s de %s cenários" % (create_self.group(1), create_self.group(2)), "final-11-blender-selftest-create.log"),
    ("`node scripts/blender-selftest-edit.mjs` (workers de ajuste, Blender real)", "%d de %d cenários" % (edit_pass, edit_pass + edit_fail), "final-12-blender-selftest-edit.log"),
    ("`node scripts/check-contracts.mjs` (trocas reais núcleo ↔ tela contra `src/bridge/types.ts`)", contracts_text, "final-13-contracts.log"),
    ("`npm run build:release` (`tauri build -- --locked`, instalador e auditoria)", "saída 0; auditoria sem achados", "../native/" + buildlog),
    ("`node scripts/native-smoke.mjs --stage --u04`", "%d de %d passos; diário sem linha de erro" % (len(steps), len(steps)), "../native/" + smoke + ".log"),
    ("`node scripts/audit-bundle.mjs … --log … --positive-control …`", "nenhum achado; " + log_note[0], "../native/" + audit),
    ("`node reports/runs/20261222-a/gerador/primeira_abertura.mjs app <pasta nova>` (na raiz do kit; pasta de dados padrão)",
     "lista de projetos vazia, diário sem erro; o que a abertura criou foi apagado em seguida", "../native/primeira-abertura-pasta-padrao.log"),
    ("`bash reports/runs/20261222-a/gerador/exportacao_git.sh …` (na raiz do kit; `git archive` do que vai para o repositório, sem `.git` nem arquivo ignorado)",
     "%s arquivos, idênticos aos da pasta de trabalho; `npm ci`, lint, tipos, %s testes de unidade, %s de tela, build e `cargo check --locked --all-targets` do zero com saída 0" % (repo_files.group(1), repo_unit.group(1), repo_e2e.group(1)),
     "repo-01-exportacao-git.log"),
    ("`npm run build:release` (em `app/` dessa mesma exportação)", "executável e instalador montados do zero; auditoria do pacote sem achados", "repo-04-build-na-exportacao.log"),
    ("`node scripts/native-smoke.mjs --stage --u04` (no executável montado nessa exportação)", "%s de %s passos" % (repo_steps.group(1), repo_steps.group(2)), "repo-05-ensaio-na-exportacao.log"),
    ("`python -I reports/runs/20261222-a/gerador/conferir_instalador.py …` (na raiz do kit; lê o instalador sem executar)", "12 de 12 recursos idênticos aos da build; executável de dentro difere em %d bytes (marca do tipo de pacote)" % inner["differingBytes"], "../native/" + packed),
]
gates_md = "\n".join("| %s | %s | `%s` |" % row for row in gate_rows)
skips = ("nenhum teste pulado. O único “ignored” do `cargo test` é `d04_app_process`: não é teste, é o corpo do processo que os testes de queda "
         "iniciam e matam (o executor de integração o conta à parte). Passagens anteriores desta rodada, substituídas por correções, ficaram "
         "guardadas com nome próprio: `final-03a-integration-primeira-passagem.log`, `final-03c-integration-segunda-passagem.log`, "
         "`final-13a-contracts-primeira-passagem.log`, `native/smoke-final-01-achado-u04/` e `native/smoke-final-02-antes-do-d050/`.")

wanted = ["06-b-comparador-ab.png", "10-b-comparador-pronto.png", "22-a-arte-ficha-salva.png", "25-a-comparador-conceito-modelo.png", "36-d04-depois-da-queda.png"]
captions = ["antes e depois na mesma câmera.", "segunda tentativa pronta para decidir.", "os seis pontos, altura e cores da ficha.",
            "conceito ao lado do modelo construído.", "o projeto depois da queda forçada."]
for name in wanted:
    if not os.path.isfile(os.path.join(native, smoke, "telas", name)):
        raise SystemExit("captura ausente: " + name)
images_md = "\n".join("%d. `%s` — %s" % (i + 1, name, caption) for i, (name, caption) in enumerate(zip(wanted, captions)))
shots = len([n for n in os.listdir(os.path.join(native, smoke, "telas")) if n.endswith(".png")])

integ_seconds = sum(t["seconds"] for t in integ["targets"])
seconds = lambda s: ("%.1f s" % s["seconds"]).replace(".", ",")
time_rows = [
    ("Abrir o executável até a tela de Projetos", seconds(step("abrir o executável")), "ensaio nativo"),
    ("Ajuste de 10%: escala, render e verificação no Blender", "%s e %s (duas tentativas)" % (seconds(step("B · Atlas ajusta")), seconds(step("B · nova tentativa"))), "ensaio nativo"),
    ("Peça nova: construção, nove vistas e verificação", seconds(step("A · Atlas constrói")), "ensaio nativo"),
    ("Exportar uma versão e conferir os hashes", seconds(step("B · exportar")), "ensaio nativo"),
    ("Reabrir depois de uma queda e terminar a etapa", seconds(step("D04 · reabrir")), "ensaio nativo"),
    ("Ensaio nativo inteiro (%d passos, %d capturas)" % (len(steps), shots + u04["screens"]), "%d s" % round(sum(s["seconds"] for s in steps)), "soma dos passos"),
    ("Integração completa (9 alvos)", "%d min" % round(integ_seconds / 60), "`app/integration-summary.json`"),
    ("Testes de tela (E2E)", e2e_time, "`gates/final-08-e2e.log`"),
]
times_md = "\n".join("| %s | %s | %s |" % row for row in time_rows)

fills = {
    "@@HORA@@": time.strftime("%H:%M"),
    "@@EXE_BYTES@@": dots(os.path.getsize(exe)), "@@EXE_SHA@@": exe_sha,
    "@@SETUP_BYTES@@": dots(os.path.getsize(setup)), "@@SETUP_SHA@@": setup_sha,
    "@@SMOKE@@": smoke, "@@BUILDLOG@@": buildlog, "@@AUDIT@@": audit, "@@BCREATE@@": bcreate, "@@BEDIT@@": bedit,
    "@@U04_TELAS@@": str(u04["screens"]), "@@SMOKE_STEPS@@": "%d de %d" % (len(steps), len(steps)),
    "@@GATES@@": gates_md, "@@SKIPS@@": skips, "@@IMAGENS@@": images_md, "@@TIMES@@": times_md,
    "@@INNER_SHA@@": inner["insideInstallerSha256"], "@@PACKED@@": packed,
}
text = read(os.path.join(here, "MORNING.final.tpl.md"))
for key, value in fills.items():
    text = text.replace(key, value)
left = re.findall(r"@@[A-Z0-9_]+@@", text)
if left:
    raise SystemExit("campos sem valor em MORNING: %s" % left)
with io.open(os.path.join(root, "reports", "MORNING.md"), "w", encoding="utf8", newline="\n") as handle:
    handle.write(text)

run_rows = "\n".join("| %d | %s | %s (%s) | `%s` |" % (i + 1, row[0], row[1], stamp(os.path.join(gates, row[2])), row[2].replace("../", "") if row[2].startswith("../") else "gates/" + row[2])
                     for i, row in enumerate(gate_rows))
resources = os.path.join(app, "src-tauri", "resources")
inputs = [("app/package-lock.json", os.path.join(app, "package-lock.json")), ("app/src-tauri/Cargo.lock", os.path.join(app, "src-tauri", "Cargo.lock"))]
for folder, _dirs, names in sorted(os.walk(resources)):
    for name in sorted(names):
        full = os.path.join(folder, name)
        inputs.append(("app/src-tauri/resources/" + os.path.relpath(full, resources).replace(os.sep, "/"), full))
if len(inputs) != 14:
    raise SystemExit("esperava 12 recursos e 2 lockfiles, há %d entradas" % len(inputs))
kit_workflow = os.path.join(root, "reference", "art", "comfy.workflow.json")
same_workflow = sha(kit_workflow) == sha(os.path.join(resources, "art", "comfy.workflow.json"))
input_rows = "\n".join("| `%s`%s | `%s` |" % (label, " (igual a `reference/art/comfy.workflow.json` do kit)" if label.endswith("comfy.workflow.json") and same_workflow else "", sha(full))
                       for label, full in inputs)

text = read(os.path.join(here, "RUN.draft.md"))
for key, value in {"@@GATE_ROWS@@": run_rows, "@@INPUT_ROWS@@": input_rows, "@@BUILDLOG@@": buildlog, "@@AUDIT@@": audit, "@@EXE_BYTES@@": dots(os.path.getsize(exe)), "@@EXE_SHA@@": exe_sha, "@@SETUP_BYTES@@": dots(os.path.getsize(setup)),
                   "@@SETUP_SHA@@": setup_sha, "@@SMOKE@@": smoke, "@@BCREATE@@": bcreate, "@@BEDIT@@": bedit,
                   "@@INNER_SHA@@": inner["insideInstallerSha256"], "@@PACKED@@": packed,
                   "@@ULTIMA_FONTE@@": "`app/%s`, às %s" % (last_source[1], time.strftime("%H:%M:%S", time.localtime(last_source[0])))}.items():
    text = text.replace(key, value)
left = re.findall(r"@@[A-Z0-9_]+@@", text)
if left:
    raise SystemExit("campos sem valor em RUN: %s" % left)
with io.open(os.path.join(run, "RUN.md"), "w", encoding="utf8", newline="\n") as handle:
    handle.write(text)
print("MORNING.md e RUN.md gravados. exe", exe_sha[:12], "· integração", totals, "· cargo test", cargo_passed, "· ensaio", len(steps), "passos")
