// Procura caminhos locais da máquina (pasta do usuário do Windows) dentro de arquivos entregues:
// recursos empacotados e pastas exportadas. Um .blend comprimido é aberto antes da busca, e a busca
// cobre texto em UTF-8 e em UTF-16, como o Windows grava.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, relative } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const ZSTD_MAGIC = 0xfd2fb528;

/** Bytes como o destinatário os leria. */
export function expand(bytes) {
  if (bytes.length >= 4 && bytes.readUInt32LE(0) === ZSTD_MAGIC) return zstdDecompressSync(bytes);
  return bytes;
}

/** Textos que denunciam esta máquina: a pasta do usuário e "Users\<nome>" com qualquer barra. */
export function needles() {
  const home = homedir();
  const user = userInfo().username;
  const texts = new Set([home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\'), `Users\\${user}`, `Users/${user}`, `Users\\\\${user}`]);
  return [...texts].filter((text) => text.length >= 6);
}

/**
 * Achados em um conjunto de bytes. Cada achado traz o texto procurado, a codificação e um trecho.
 * A comparação ignora maiúsculas e minúsculas, como os caminhos do Windows.
 */
export function scanBytes(bytes, wanted = needles()) {
  const data = expand(bytes);
  const lower = Buffer.from(data);
  for (let i = 0; i < lower.length; i += 1) if (lower[i] >= 65 && lower[i] <= 90) lower[i] += 32;
  const found = [];
  for (const text of wanted) {
    for (const [encoding, needle] of [['utf8', Buffer.from(text.toLowerCase(), 'utf8')], ['utf16le', Buffer.from(text.toLowerCase(), 'utf16le')]]) {
      const at = lower.indexOf(needle);
      if (at < 0) continue;
      const around = data.subarray(Math.max(0, at - 24), Math.min(data.length, at + needle.length + 72));
      const excerpt = (encoding === 'utf16le' ? around.toString('utf16le') : around.toString('latin1')).replace(/[^\x20-\x7e\u00a0-\u00ff]+/g, '·');
      found.push({ needle: text, encoding, offset: at, excerpt });
    }
  }
  return found;
}

/** Todos os arquivos de uma pasta, com os achados de cada um. Devolve só os que têm achado. */
export function scanTree(root, wanted = needles()) {
  const out = [];
  let files = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        files += 1;
        const found = scanBytes(readFileSync(full), wanted);
        if (found.length) out.push({ file: relative(root, full).replaceAll('\\', '/'), found });
      }
    }
  };
  walk(root);
  return { files, hits: out };
}

/** Chaves dos blocos de texto de um PNG (tEXt, iTXt, zTXt). */
export function pngTextKeys(bytes) {
  const keys = [];
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) return keys;
  for (let i = 8; i + 8 <= bytes.length; ) {
    const size = bytes.readUInt32BE(i);
    const type = bytes.toString('latin1', i + 4, i + 8);
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const end = bytes.indexOf(0, i + 8);
      keys.push(bytes.toString('latin1', i + 8, end < 0 ? i + 8 + size : Math.min(end, i + 8 + size)));
    }
    i += 12 + size;
  }
  return keys;
}
