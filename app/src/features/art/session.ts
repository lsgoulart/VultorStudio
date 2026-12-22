/**
 * Estado de sessão da Direção de Arte, guardado em `studio.ui.area.arte` (por projeto, só em memória):
 * opção escolhida, formulário do gerador e edição da ficha ainda não gravada. Sair da área e voltar
 * não perde o que estava em andamento.
 */
import type { SheetPayload } from '@/bridge/types';
import type { BatchParams, GeneratorForm } from './generate';

export interface SheetDraft {
  /** Edição em andamento. */
  payload: SheetPayload;
  /** Ficha gravada que serviu de base, ou nulo quando a ficha ainda não existe no projeto. */
  baseSheetId: string | null;
  /** `lockVersion` lido por último dessa ficha: é o que vai em `expectedRevision`. */
  baseLock: number;
  /** Texto estável do conteúdo da base. A edição tem alteração pendente quando difere dele. */
  savedKey: string;
}

export type SideTab = 'gerar' | 'ficha';

export interface ArtSession {
  /** Opção escolhida por peça. */
  selected: Record<string, string>;
  /** Formulário do gerador por peça. */
  forms: Record<string, GeneratorForm>;
  /** Edição da ficha por opção. */
  drafts: Record<string, SheetDraft>;
  /** Negativo e formato dos lotes pedidos por esta tela. */
  batchParams: Record<string, BatchParams>;
  /** Aba do painel lateral quando a largura não comporta as três colunas. */
  tab: SideTab;
}

export function artSession(area: Record<string, unknown>): ArtSession {
  area.arte ??= { selected: {}, forms: {}, drafts: {}, batchParams: {}, tab: 'gerar' } satisfies ArtSession;
  return area.arte as ArtSession;
}
