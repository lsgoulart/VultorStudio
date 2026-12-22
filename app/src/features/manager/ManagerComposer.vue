<script setup lang="ts">
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { localError, toStudioError } from '@/bridge/errors';
import type { AttachmentView, StudioError } from '@/bridge/types';
import { areaRoute } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import type { AgentMeta } from '@/ui/agents';
import BlobImage from '@/ui/BlobImage.vue';
import DeptMark from '@/ui/DeptMark.vue';
import IconButton from '@/ui/IconButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { formatBytes, providerLabel } from '@/ui/format';
import { applyMention, findMentionQuery, insertAtSign, suggestAgents } from './mentions';

/**
 * Composer único do Gestor, fixo no rodapé do projeto.
 * `full`: campo completo. `compact`: só o atalho, nas áreas que usam o rodapé para as próprias ações.
 * O rascunho e os anexos pendentes são gravados no núcleo e voltam ao reabrir o projeto.
 */
const props = defineProps<{ mode: 'full' | 'compact' }>();

const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp'];
const DRAFT_DEBOUNCE_MS = 400;

interface Upload {
  key: string;
  file: File;
  name: string;
  bytes: number;
  status: 'sending' | 'error';
  error: StudioError | null;
}

const studio = useStudio();
const route = useRoute();
const router = useRouter();
const projectId = studio.projectId;

const root = ref<HTMLElement | null>(null);
const input = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const listId = useId();
const helpId = useId();

const text = ref(studio.snapshot?.thread.draft.text ?? '');
const expanded = ref(false);
const dropping = ref(false);
const sending = ref(false);
const sendError = ref<StudioError | null>(null);
const attachError = ref<StudioError | null>(null);
const uploads = ref<Upload[]>([]);
const removing = ref(new Set<string>());

// ───── Anexos ─────
const pending = computed<AttachmentView[]>(() => studio.snapshot?.thread.pendingAttachments ?? []);

/** Anexos com o mesmo nome ganham "(1 de 2)" no rótulo, para remover o certo. */
function ordinal(attachment: AttachmentView): string {
  const same = pending.value.filter((a) => a.name === attachment.name);
  return same.length > 1 ? ` (${same.indexOf(attachment) + 1} de ${same.length})` : '';
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(localError('attachment_read', `Não foi possível ler "${file.name}".`, 'Tente anexar o arquivo de novo.'));
    reader.readAsDataURL(file);
  });
}

async function sendUpload(key: string) {
  const upload = uploads.value.find((u) => u.key === key);
  if (!upload) return;
  upload.status = 'sending';
  upload.error = null;
  try {
    const dataBase64 = await readBase64(upload.file);
    // A chave do chip é a intenção: tentar de novo reutiliza o mesmo requestId.
    await studio.run('attach_bytes', { name: upload.name, mime: upload.file.type, dataBase64 }, { intent: key, silent: true });
    await studio.refresh();
    uploads.value = uploads.value.filter((u) => u.key !== key);
  } catch (raw) {
    const still = uploads.value.find((u) => u.key === key);
    if (still) {
      still.status = 'error';
      still.error = toStudioError(raw);
    }
  }
}

function addFiles(files: File[]) {
  attachError.value = null;
  for (const file of files) {
    const name = file.name || 'imagem colada';
    if (!ACCEPTED.includes(file.type)) {
      attachError.value = localError('attachment_type', `"${name}" não é uma imagem PNG, JPEG ou WebP.`, 'Anexe uma imagem em um desses formatos. O texto e os outros anexos foram mantidos.');
      continue;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      attachError.value = localError(
        'attachment_too_large',
        `"${name}" tem ${formatBytes(file.size)}. O limite por anexo é 32 MB.`,
        'Reduza a imagem e anexe de novo. O texto e os outros anexos foram mantidos.',
      );
      continue;
    }
    const key = crypto.randomUUID();
    uploads.value.push({ key, file: markRaw(file), name, bytes: file.size, status: 'sending', error: null });
    void sendUpload(key);
  }
}

function dropUpload(key: string) {
  uploads.value = uploads.value.filter((u) => u.key !== key);
}

async function removeAttachment(attachment: AttachmentView) {
  if (removing.value.has(attachment.id)) return;
  removing.value.add(attachment.id);
  try {
    await studio.run('remove_attachment', { attachmentId: attachment.id });
    await studio.refresh();
  } catch {
    // O aviso com mensagem e ação já foi mostrado pelo store.
  } finally {
    removing.value.delete(attachment.id);
  }
}

function onFilesPicked(event: Event) {
  const target = event.target as HTMLInputElement;
  const files = [...(target.files ?? [])];
  // Limpar o campo permite escolher de novo o mesmo arquivo.
  target.value = '';
  if (files.length) addFiles(files);
}

function onPaste(event: ClipboardEvent) {
  const files = [...(event.clipboardData?.files ?? [])];
  if (!files.length) return;
  event.preventDefault();
  addFiles(files);
}

function carriesFiles(event: DragEvent): boolean {
  return [...(event.dataTransfer?.types ?? [])].includes('Files');
}

function onDragOver(event: DragEvent) {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  dropping.value = true;
}

function onDragLeave(event: DragEvent) {
  const box = event.currentTarget as HTMLElement;
  if (event.relatedTarget instanceof Node && box.contains(event.relatedTarget)) return;
  dropping.value = false;
}

function onDrop(event: DragEvent) {
  dropping.value = false;
  const files = [...(event.dataTransfer?.files ?? [])];
  if (!files.length) return;
  event.preventDefault();
  addFiles(files);
}

// ───── Rascunho ─────
let lastSaved = text.value;
let draftTimer: ReturnType<typeof setTimeout> | null = null;
let savingDraft = false;
const draftState = ref<'idle' | 'saved' | 'failed'>('idle');

function cancelDraftTimer() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = null;
}

async function saveDraft() {
  cancelDraftTimer();
  if (!projectId || savingDraft) return;
  savingDraft = true;
  try {
    // Repete enquanto o texto mudar durante a gravação: a última versão sempre vence.
    while (text.value !== lastSaved) {
      const value = text.value;
      await studio.query('save_draft', { projectId, text: value }, { silent: true });
      lastSaved = value;
      draftState.value = value ? 'saved' : 'idle';
    }
  } catch {
    draftState.value = 'failed';
  } finally {
    savingDraft = false;
  }
}

function scheduleDraft() {
  cancelDraftTimer();
  if (text.value === lastSaved) return;
  draftTimer = setTimeout(() => void saveDraft(), DRAFT_DEBOUNCE_MS);
}

const draftNote = computed(() => (draftState.value === 'saved' ? 'Rascunho salvo' : draftState.value === 'failed' ? 'Rascunho não salvo' : ''));

// ───── Menções ─────
const mention = ref<{ start: number; query: string; index: number } | null>(null);
let dismissedStart = -1;
const suggestions = computed<AgentMeta[]>(() => (mention.value ? suggestAgents(mention.value.query) : []));
const activeOptionId = computed(() => (mention.value && suggestions.value.length ? `${listId}-${mention.value.index}` : undefined));

function updateMention() {
  const el = input.value;
  if (!el) return;
  const found = findMentionQuery(el.value, el.selectionStart ?? el.value.length);
  if (!found) {
    dismissedStart = -1;
    mention.value = null;
    return;
  }
  if (found.start === dismissedStart) return;
  const keep = mention.value && mention.value.start === found.start && mention.value.query === found.query;
  mention.value = { ...found, index: keep ? mention.value!.index : 0 };
}

function setCaret(caret: number) {
  void nextTick(() => {
    const el = input.value;
    if (!el) return;
    el.focus();
    el.setSelectionRange(caret, caret);
    updateMention();
  });
}

function choose(agent: AgentMeta) {
  const el = input.value;
  if (!el || !mention.value) return;
  const result = applyMention(el.value, el.selectionStart ?? el.value.length, mention.value.start, agent);
  text.value = result.text;
  mention.value = null;
  setCaret(result.caret);
}

function openMentions() {
  const el = input.value;
  if (!el) return;
  dismissedStart = -1;
  const result = insertAtSign(el.value, el.selectionStart ?? el.value.length);
  text.value = result.text;
  setCaret(result.caret);
}

// ───── Envio ─────
const busyUploads = computed(() => uploads.value.some((u) => u.status === 'sending'));
const failedUploads = computed(() => uploads.value.some((u) => u.status === 'error'));
const sendReason = computed<string | null>(() => {
  if (sending.value) return 'Enviando ao Gestor.';
  if (busyUploads.value) return 'Aguarde o anexo terminar de ser gravado.';
  if (failedUploads.value) return 'Um anexo falhou. Tente de novo ou remova o anexo.';
  if (!text.value.trim() && !pending.value.length) return 'Escreva uma mensagem ou anexe uma imagem.';
  return null;
});

async function submit() {
  if (sendReason.value || !projectId) return;
  sending.value = true;
  sendError.value = null;
  cancelDraftTimer();
  try {
    await studio.run(
      'submit_message',
      { text: text.value, attachmentIds: pending.value.map((a) => a.id), assetId: studio.composerAssetId },
      { silent: true },
    );
    text.value = '';
    expanded.value = false;
    attachError.value = null;
    mention.value = null;
    // O contexto de peça vale para a mensagem enviada, salvo quando é o filtro ativo.
    if (studio.composerAssetId !== studio.ui.assetFilter) studio.composerAssetId = studio.ui.assetFilter;
    if (route.name !== 'gestor') await router.push(areaRoute(projectId, 'gestor'));
    await studio.refresh();
  } catch (raw) {
    // Texto e anexos ficam como estavam. Repetir o envio reutiliza o mesmo requestId.
    sendError.value = toStudioError(raw);
  } finally {
    sending.value = false;
  }
}

const coarsePointer = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

function onKeydown(event: KeyboardEvent) {
  // Durante a composição de IME, Enter confirma o caractere e não envia.
  if (event.isComposing || event.keyCode === 229) return;
  const open = mention.value;
  if (open) {
    const list = suggestions.value;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!list.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      open.index = (open.index + step + list.length) % list.length;
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && list.length) {
      event.preventDefault();
      choose(list[open.index] ?? list[0]!);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissedStart = open.start;
      mention.value = null;
      return;
    }
  }
  if (event.key === 'Escape' && expanded.value) {
    event.preventDefault();
    expanded.value = false;
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !coarsePointer) {
    event.preventDefault();
    void submit();
  }
}

function onCaretKey(event: KeyboardEvent) {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updateMention();
}

// ───── Altura e espaço do rodapé ─────
function resize() {
  const el = input.value;
  if (!el) return;
  el.style.height = 'auto';
  const max = Math.round(window.innerHeight * (expanded.value ? 0.46 : 0.23));
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}

let observer: ResizeObserver | null = null;

function syncFoot() {
  const box = root.value?.firstElementChild;
  if (!(box instanceof HTMLElement) || expanded.value) return;
  document.documentElement.style.setProperty('--foot', `${box.offsetHeight + 23}px`);
}

function observeBox() {
  observer?.disconnect();
  const box = root.value?.firstElementChild;
  if (typeof ResizeObserver === 'undefined' || !(box instanceof HTMLElement)) return;
  observer = new ResizeObserver(syncFoot);
  observer.observe(box);
  syncFoot();
}

function focusInput() {
  const el = input.value;
  if (!el) return;
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);
}

async function openManager() {
  if (projectId && route.name !== 'gestor') await router.push(areaRoute(projectId, 'gestor'));
  await nextTick();
  focusInput();
}

const contextAsset = computed(() => studio.assetById(studio.composerAssetId));
const planner = computed(() => {
  const setting = studio.project?.planner;
  return setting ? providerLabel(setting.mode, setting.model) : '';
});

watch(
  text,
  () => {
    resize();
    scheduleDraft();
  },
  { flush: 'post' },
);
watch(expanded, () => void nextTick(resize));
watch(
  () => props.mode,
  () => {
    expanded.value = false;
    void nextTick(() => {
      observeBox();
      resize();
    });
  },
);
watch(
  () => studio.composerRequest.tick,
  async () => {
    const request = studio.composerRequest;
    if (request.text) text.value = text.value.trim() ? `${text.value.replace(/\s+$/, '')}\n${request.text}` : request.text;
    await openManager();
  },
);

onMounted(() => {
  observeBox();
  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('pagehide', saveDraft);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', resize);
  window.removeEventListener('pagehide', saveDraft);
  observer?.disconnect();
  document.documentElement.style.setProperty('--foot', '0px');
  // Não perde o que foi digitado nos últimos instantes.
  void saveDraft();
});
</script>

<template>
  <div v-if="mode === 'compact'" ref="root" class="composer compact">
    <button type="button" class="frost" @click="openManager">
      <VIcon name="chat" />
      Falar com o Gestor
      <span v-if="text.trim()" class="tag">rascunho</span>
    </button>
  </div>

  <div v-else ref="root" class="composer" :class="{ expanded }">
    <form
      class="composeBox"
      :class="{ dropping }"
      aria-label="Mensagem ao Gestor"
      @submit.prevent="submit"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div v-if="mention" :id="listId" class="mentions" role="listbox" aria-label="Especialistas para mencionar">
        <div class="hint">Mencione um especialista. O pedido continua indo ao Gestor.</div>
        <button
          v-for="(agent, index) in suggestions"
          :id="`${listId}-${index}`"
          :key="agent.id"
          type="button"
          class="pick"
          :class="{ highlight: index === mention.index }"
          role="option"
          :aria-selected="index === mention.index"
          tabindex="-1"
          @mousedown.prevent
          @click="choose(agent)"
        >
          <DeptMark :agent="agent.id" />
          <span class="vgroup fill">
            <b>@{{ agent.name }}</b>
            <small>{{ agent.department }} · {{ agent.role }} · também @{{ agent.tag }}</small>
          </span>
        </button>
        <div v-if="!suggestions.length" class="hint">Nenhum especialista com esse nome. Use Arte, Modelagem ou QA.</div>
      </div>

      <div class="composeTop">
        <span class="toManager"><VIcon name="spark" /> Gestor</span>
        <span v-if="contextAsset" class="context">
          <span>Peça: {{ contextAsset.name }}</span>
          <IconButton icon="close" label="Tirar a peça do contexto da mensagem" @click="studio.composerAssetId = null" />
        </span>
        <span class="fill"></span>
        <span class="draftNote" :class="{ bad: draftState === 'failed' }" role="status">{{ draftNote }}</span>
        <IconButton
          :icon="expanded ? 'minus' : 'expand'"
          :label="expanded ? 'Reduzir o campo de mensagem' : 'Expandir o campo de mensagem'"
          :aria-pressed="expanded"
          @click="expanded = !expanded"
        />
      </div>

      <ul v-if="pending.length || uploads.length" class="attachments" aria-label="Anexos da mensagem">
        <li v-for="attachment in pending" :key="attachment.id" class="attached">
          <span class="thumb"><BlobImage :digest="attachment.digest" :max-side="96" :alt="`Prévia de ${attachment.name}`" /></span>
          <span class="meta">
            <span class="ellipsis" :title="attachment.name">{{ attachment.name }}</span>
            <small>{{ formatBytes(attachment.bytes) }} · {{ attachment.width }}×{{ attachment.height }}</small>
          </span>
          <IconButton
            icon="close"
            :label="`Remover anexo ${attachment.name}${ordinal(attachment)}`"
            :busy="removing.has(attachment.id)"
            @click="removeAttachment(attachment)"
          />
        </li>
        <li v-for="upload in uploads" :key="upload.key" class="attached">
          <span class="thumb"><VIcon :name="upload.status === 'error' ? 'alert' : 'image'" /></span>
          <span class="meta">
            <span class="ellipsis" :title="upload.name">{{ upload.name }}</span>
            <small v-if="upload.status === 'sending'" role="status">Gravando · {{ formatBytes(upload.bytes) }}</small>
            <small v-else class="err" role="alert">{{ upload.error?.message ?? 'Falha ao gravar o anexo.' }}</small>
          </span>
          <IconButton v-if="upload.status === 'error'" icon="refresh" :label="`Tentar gravar de novo ${upload.name}`" @click="sendUpload(upload.key)" />
          <IconButton icon="close" :label="`Descartar ${upload.name}`" :disabled="upload.status === 'sending'" @click="dropUpload(upload.key)" />
        </li>
      </ul>

      <textarea
        ref="input"
        v-model="text"
        rows="1"
        placeholder="Peça algo ao Gestor. Use @ para citar Arte, Modelagem ou QA."
        aria-label="Mensagem para o Gestor"
        :aria-describedby="helpId"
        aria-autocomplete="list"
        :aria-controls="mention ? listId : undefined"
        :aria-activedescendant="activeOptionId"
        :readonly="sending"
        @keydown="onKeydown"
        @keyup="onCaretKey"
        @input="updateMention"
        @click="updateMention"
        @blur="mention = null"
        @paste="onPaste"
      ></textarea>
      <span :id="helpId" class="vh">Enter envia. Shift+Enter quebra a linha. Digite arroba para mencionar um especialista.</span>
      <span class="vh" role="status">{{ mention ? `${suggestions.length} especialista(s) na lista. Use as setas e Enter.` : '' }}</span>

      <p v-if="attachError" class="err" role="alert">{{ attachError.message }} {{ attachError.action }}</p>
      <p v-if="sendError" class="err" role="alert">
        Mensagem não enviada. {{ sendError.message }} {{ sendError.action }} O texto e os anexos foram mantidos.
      </p>

      <div class="composeBar">
        <IconButton icon="plus" label="Anexar imagem PNG, JPEG ou WebP" @click="fileInput?.click()" />
        <input ref="fileInput" class="vh" type="file" accept="image/png,image/jpeg,image/webp" multiple tabindex="-1" aria-hidden="true" @change="onFilesPicked" />
        <IconButton icon="at" label="Mencionar especialista" @click="openMentions" />
        <span class="fill"></span>
        <RouterLink v-if="projectId" class="ghost provider as-button narrowHide" :to="areaRoute(projectId, 'conectores')" :title="`Planejador do Gestor: ${planner}. Abrir conectores.`">
          {{ planner }}
        </RouterLink>
        <!-- Indisponível, o botão continua alcançável pelo teclado e diz o motivo; `submit()` não envia nesse caso. -->
        <button
          type="submit"
          class="submit"
          :aria-disabled="sendReason ? 'true' : undefined"
          :aria-label="sendReason ? `Enviar ao Gestor. ${sendReason}` : 'Enviar ao Gestor'"
          :title="sendReason ?? 'Enviar ao Gestor'"
        >
          <VIcon name="send" />
        </button>
      </div>
    </form>
  </div>
</template>
