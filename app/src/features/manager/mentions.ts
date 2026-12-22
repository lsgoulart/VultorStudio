/**
 * Menções no composer do Gestor. Só ajudam a escrever: quem resolve `@Arte`, `@Iris`,
 * `@Modelagem`, `@Atlas`, `@QA` e `@Vega` é o núcleo, e todo pedido continua indo ao Gestor.
 */
import type { Mention } from '@/bridge/types';
import { AGENTS, SPECIALISTS, type AgentMeta } from '@/ui/agents';
import { fold } from '@/ui/format';

export interface MentionQuery {
  /** Posição do `@` no texto. */
  start: number;
  /** Texto digitado depois do `@`, até o cursor. */
  query: string;
}

const OPEN_MENTION = /(?:^|\s)@([^\s@]*)$/;

/** Procura um `@termo` em aberto imediatamente antes do cursor. */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const match = OPEN_MENTION.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  return { start: before.length - query.length - 1, query };
}

/** Especialistas que combinam com o termo, por nome, departamento, apelido ou função. */
export function suggestAgents(query: string): AgentMeta[] {
  const needle = fold(query);
  const all = SPECIALISTS.map((id) => AGENTS[id]);
  if (!needle) return all;
  const words = (meta: AgentMeta) => fold(`${meta.name} ${meta.tag} ${meta.department} ${meta.role}`);
  const starts = all.filter((meta) => words(meta).split(/\s+/).some((word) => word.startsWith(needle)));
  const contains = all.filter((meta) => !starts.includes(meta) && words(meta).includes(needle));
  return [...starts, ...contains];
}

/** Troca o `@termo` em aberto por `@Nome ` e devolve o novo texto com a posição do cursor. */
export function applyMention(text: string, caret: number, start: number, agent: AgentMeta): { text: string; caret: number } {
  const insert = `@${agent.name} `;
  const after = text.slice(caret);
  const next = text.slice(0, start) + insert + after.replace(/^ /, '');
  return { text: next, caret: start + insert.length };
}

/** Insere `@` na posição do cursor, com espaço antes quando preciso, para abrir as sugestões. */
export function insertAtSign(text: string, caret: number): { text: string; caret: number } {
  const before = text.slice(0, caret);
  const needsSpace = before.length > 0 && !/\s$/.test(before);
  const insert = `${needsSpace ? ' ' : ''}@`;
  return { text: before + insert + text.slice(caret), caret: caret + insert.length };
}

export interface TextPart {
  text: string;
  mention: Mention | null;
}

/** Divide o texto de uma mensagem para destacar as menções reconhecidas pelo núcleo, sem HTML. */
export function splitMentions(text: string, mentions: Mention[]): TextPart[] {
  const tokens = [...new Set(mentions.map((m) => m.token).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!tokens.length) return [{ text, mention: null }];
  const parts: TextPart[] = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    const boundary = i === 0 || /\s|[([{"']/.test(text[i - 1] ?? '');
    const token = boundary ? tokens.find((t) => text.startsWith(t, i) && !/[\p{L}\p{N}_]/u.test(text[i + t.length] ?? '')) : undefined;
    if (token) {
      if (plain) parts.push({ text: plain, mention: null });
      plain = '';
      parts.push({ text: token, mention: mentions.find((m) => m.token === token) ?? null });
      i += token.length;
    } else {
      plain += text[i];
      i += 1;
    }
  }
  if (plain) parts.push({ text: plain, mention: null });
  return parts;
}
