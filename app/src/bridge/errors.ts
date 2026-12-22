import type { StudioError } from './types';

/** Reconhece o erro tipado do contrato IPC v1. */
export function isStudioError(value: unknown): value is StudioError {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === 'string' && typeof v.message === 'string' && typeof v.retryable === 'boolean' && typeof v.traceId === 'string';
}

/**
 * Converte qualquer rejeição em `StudioError`. Falhas que não vêm do núcleo
 * (ponte indisponível, exceção de transporte) viram um erro local, sem inventar detalhe.
 */
export function toStudioError(value: unknown): StudioError {
  if (isStudioError(value)) {
    return { ...value, action: value.action ?? null };
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isStudioError(parsed)) return { ...parsed, action: parsed.action ?? null };
    } catch {
      // Texto simples: segue para o erro local abaixo.
    }
  }
  return {
    code: 'bridge_unavailable',
    message: 'O núcleo do aplicativo não respondeu a este comando.',
    action: 'Tente de novo. Se persistir, reinicie o VultorStudio.',
    retryable: true,
    traceId: 'local',
  };
}

/** Erro criado na própria interface, antes de chamar o núcleo (validação local). */
export function localError(code: string, message: string, action: string | null = null): StudioError {
  return { code, message, action, retryable: false, traceId: 'local' };
}

/** Texto único para leitores de tela e toasts: mensagem e ação. */
export function describeError(error: StudioError): string {
  return error.action ? `${error.message} ${error.action}` : error.message;
}
