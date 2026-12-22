/**
 * Entrada de imagem de referência por arrastar, colar ou escolher. A conferência aqui é só de tipo
 * declarado e tamanho, para avisar cedo: o núcleo valida de novo pelo conteúdo decodificado.
 */
import type { PixelSource } from './color';

export const IMPORT_MAX_BYTES = 32 * 1024 * 1024;
export const IMPORT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export interface FileProblem {
  message: string;
  action: string;
}

/** Motivo para recusar o arquivo antes de enviar, ou nulo. Tipo vazio segue para o núcleo decidir. */
export function fileProblem(file: { type: string; size: number }): FileProblem | null {
  if (file.type && !IMPORT_TYPES.includes(file.type)) {
    return { message: 'Este arquivo não é uma imagem PNG, JPEG ou WebP.', action: 'Escolha uma imagem em um desses formatos.' };
  }
  if (file.size > IMPORT_MAX_BYTES) return { message: 'A imagem passa de 32 MiB.', action: 'Use uma imagem menor.' };
  if (file.size === 0) return { message: 'O arquivo está vazio.', action: 'Escolha outra imagem.' };
  return null;
}

/** Primeiro arquivo de imagem de um arrastar ou colar. Texto e outros tipos ficam de fora. */
export function imageFrom(transfer: DataTransfer | null): File | null {
  if (!transfer) return null;
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  return Array.from(transfer.files ?? []).find((file) => file.type.startsWith('image/')) ?? null;
}

/** O arrastar em curso traz arquivo (e não só texto ou um elemento da própria página). */
export function carriesFiles(transfer: DataTransfer | null): boolean {
  return !!transfer && Array.from(transfer.types ?? []).includes('Files');
}

/** Bytes do arquivo em base64, sem o prefixo `data:`. */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('leitura do arquivo falhou'));
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      resolve(text.slice(text.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

/** Pixels reais de uma imagem, em RGBA, para o conta-gotas. Só no navegador (usa Canvas). */
export async function readPixels(blob: Blob): Promise<PixelSource> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('canvas 2D indisponível');
    g.drawImage(bitmap, 0, 0);
    const image = g.getImageData(0, 0, bitmap.width, bitmap.height);
    return { data: image.data, width: image.width, height: image.height };
  } finally {
    bitmap.close();
  }
}
