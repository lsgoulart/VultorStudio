// Varre a lista de arquivos candidatos ao repositório (texto e binário; .blend comprimido é aberto antes)
// atrás de: caminho desta conta do Windows, caminhos pessoais de qualquer máquina, o e-mail e o nome do
// git global (nunca impressos), outros e-mails, formatos conhecidos de chave e os termos passados na linha de
// comando (um sobrenome, um apelido de máquina).
// Uso: node varrer_candidatos.mjs <raiz do kit> <lista separada por NUL> <saída json> [termo ...]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [rootArg, listArg, outArg, ...terms] = process.argv.slice(2);
const root = resolve(rootArg);
const { expand, needles } = await import(pathToFileURL(join(root, 'app', 'scripts', 'lib', 'local-paths.mjs')).href);
const files = readFileSync(listArg, 'utf8').split('\0').filter(Boolean);

const git = (key) => {
  try {
    return execFileSync('git', ['config', '--global', key], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const email = git('user.email').toLowerCase();
const fullName = git('user.name').toLowerCase();
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wide = (text) => [...text].map((ch) => `${literal(ch)}\\x00`).join('');

// Cada categoria: lista de expressões aplicadas ao conteúdo lido como latin1 (um caractere por byte).
const account = needles().map((text) => text.toLowerCase());
const categories = {
  contaDestaMaquina: account.flatMap((text) => [new RegExp(literal(text), 'gi'), new RegExp(wide(text), 'gi')]),
  caminhoPessoal: [/[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}[^\\/\x00-\x1f"'<>|:*?]{1,40}/gi, /\/(?:home|Users)\/[A-Za-z0-9._-]{2,40}\//g, /U\x00s\x00e\x00r\x00s\x00[\\/]\x00(?:[^\x00]\x00){1,24}/g],
  emailDoGit: email ? [new RegExp(literal(email), 'gi'), new RegExp(wide(email), 'gi')] : [],
  nomeDoGit: fullName.length >= 6 ? [new RegExp(literal(fullName), 'gi'), new RegExp(wide(fullName), 'gi')] : [],
  termoPedido: terms.filter((term) => term.length >= 3).flatMap((term) => [new RegExp(literal(term), 'gi'), new RegExp(wide(term), 'gi')]),
  outroEmail: [/[A-Za-z0-9._%+-]{2,40}@[A-Za-z0-9-]{2,40}\.(?:com|net|org|io|dev|ai|br)(?:\.br)?\b/g],
  chave: [/-----BEGIN [A-Z ]*PRIVATE KEY/g, /ghp_[A-Za-z0-9]{30,}/g, /github_pat_[A-Za-z0-9_]{30,}/g, /sk-[A-Za-z0-9_-]{32,}/g, /AKIA[0-9A-Z]{16}/g, /xox[baprs]-[A-Za-z0-9-]{10,}/g, /AIza[0-9A-Za-z_-]{35}/g, /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g],
};
const mask = (text) => text.replace(/\x00/g, '').replace(/[^\x20-\x7e]/g, '·').slice(0, 90);
const hide = (text) => (email && text.toLowerCase().includes(email) ? '<e-mail do git>' : fullName && text.toLowerCase().includes(fullName) ? '<nome do git>' : text);

const report = { scannedAt: new Date().toISOString(), files: files.length, bytes: 0, gitEmailSet: Boolean(email), gitNameSet: Boolean(fullName), byCategory: {}, samples: {}, filesByCategory: {} };
for (const name of Object.keys(categories)) {
  report.byCategory[name] = {};
  report.samples[name] = {};
  report.filesByCategory[name] = [];
}
for (const file of files) {
  const raw = readFileSync(join(root, file));
  report.bytes += raw.length;
  let text;
  try {
    text = expand(raw).toString('latin1');
  } catch {
    text = raw.toString('latin1');
  }
  const top = file.includes('/') ? file.split('/').slice(0, file.startsWith('reports/runs/') ? 2 : 1).join('/') : '(raiz)';
  for (const [name, patterns] of Object.entries(categories)) {
    let hit = false;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match;
      let seen = 0;
      while ((match = pattern.exec(text)) && seen < 200) {
        seen += 1;
        hit = true;
        const sample = hide(mask(match[0]));
        const bucket = report.samples[name];
        if (Object.keys(bucket).length < 40 || bucket[sample]) bucket[sample] = (bucket[sample] ?? 0) + 1;
      }
    }
    if (hit) {
      report.byCategory[name][top] = (report.byCategory[name][top] ?? 0) + 1;
      report.filesByCategory[name].push(file);
    }
  }
}
writeFileSync(outArg, `${JSON.stringify(report, null, 1)}\n`);
console.log(`${report.files} arquivos, ${(report.bytes / 1048576).toFixed(1)} MB lidos.`);
for (const [name, tops] of Object.entries(report.byCategory)) console.log(name, JSON.stringify(tops));
