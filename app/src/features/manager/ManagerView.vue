<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { MessageView, RouteRef, StudioError } from '@/bridge/types';
import { toStudioError } from '@/bridge/errors';
import { AREA_BY_ID, routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import BlobImage from '@/ui/BlobImage.vue';
import ManagerLogo from '@/ui/ManagerLogo.vue';
import VIcon from '@/ui/VIcon.vue';
import { formatBytes, formatDateTime, formatTime, providerLabel } from '@/ui/format';
import PlanCard from './PlanCard.vue';
import { splitMentions } from './mentions';

/**
 * Conversa única com o Gestor. Só ele responde; os especialistas aparecem como menções e como
 * destino dos trabalhos. Planos, perguntas e ligações para as tarefas vêm prontos do núcleo.
 */
const studio = useStudio();
const route = useRoute();
const router = useRouter();

const KIND_TAG: Partial<Record<MessageView['kind'], { label: string; tone: string }>> = {
  plan: { label: 'Plano', tone: '' },
  question: { label: 'Pergunta', tone: 'wait' },
  status: { label: 'Andamento', tone: '' },
  handoff: { label: 'Pronto para você', tone: 'ready' },
  limit: { label: 'Limite', tone: 'wait' },
  error: { label: 'Falha', tone: 'bad' },
};

const PROMPTS = [
  { label: 'Reduzir o estilingue em 10%', text: '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão' },
  { label: 'Criar conceitos de uma peça', text: '@Arte crie conceitos de um estilingue de madeira' },
  { label: 'O que espera a minha revisão?', text: 'O que está esperando a minha revisão?' },
];

const log = ref<HTMLElement | null>(null);
const answering = ref<string | null>(null);
const answerErrors = reactive<Record<string, StudioError>>({});

const thread = computed(() => studio.snapshot?.thread ?? null);
const messages = computed(() => thread.value?.messages ?? []);
const planner = computed(() => (studio.project ? providerLabel(studio.project.planner.mode, studio.project.planner.model) : ''));

function go(target: RouteRef) {
  if (studio.projectId) void router.push(routeFor(studio.projectId, target));
}

function linkTitle(message: MessageView): string {
  return studio.workById(message.workId)?.title ?? studio.assetById(message.assetId ?? message.route?.assetId)?.name ?? AREA_BY_ID[message.route!.area].title;
}

function linkDetail(message: MessageView): string {
  const area = AREA_BY_ID[message.route!.area].title;
  const work = studio.workById(message.workId);
  return work ? `${work.stateLabel} · abrir ${area}` : `Abrir ${area}`;
}

async function answer(message: MessageView, optionId: string) {
  if (answering.value) return;
  answering.value = message.id;
  delete answerErrors[message.id];
  try {
    // O erro aparece junto da pergunta; o mesmo clique repetido reusa o requestId da intenção.
    await studio.run('answer_clarification', { messageId: message.id, optionId }, { silent: true });
    await studio.refresh();
  } catch (raw) {
    answerErrors[message.id] = toStudioError(raw);
  } finally {
    answering.value = null;
  }
}

function toBottom() {
  void nextTick(() => requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight)));
}

/** Vindo de uma decisão "responder ao Gestor": leva o foco à pergunta daquele trabalho. */
function focusQuestion(): boolean {
  const workId = typeof route.query.workId === 'string' ? route.query.workId : null;
  if (!workId) return false;
  const target = [...messages.value].reverse().find((m) => m.workId === workId && m.question && !m.question.answered);
  const el = target ? log.value?.querySelector<HTMLElement>(`[data-message="${target.id}"]`) : null;
  if (!el) return false;
  el.scrollIntoView({ block: 'center' });
  el.querySelector<HTMLElement>('button.option')?.focus({ preventScroll: true });
  return true;
}

onMounted(() => {
  void nextTick(() => {
    if (!focusQuestion()) toBottom();
  });
});
watch(() => messages.value.length, toBottom);
watch(
  () => route.query.workId,
  () => void nextTick(focusQuestion),
);
</script>

<template>
  <section v-if="thread && studio.project" class="conversation" aria-label="Conversa com o Gestor">
    <div class="intro">
      <ManagerLogo />
      <h1>Gestor de {{ studio.project.name }}</h1>
      <p>{{ planner }} · Você fala só com o Gestor. Ele distribui o trabalho e traz de volta o que depende de você.</p>
    </div>

    <div v-if="!messages.length" class="empty">Descreva o resultado que você quer ou anexe uma imagem de referência.</div>

    <div ref="log" role="log" aria-live="polite" aria-label="Mensagens">
      <article v-for="message in messages" :key="message.id" class="message" :class="{ mine: message.author === 'director' }" :data-message="message.id">
        <ManagerLogo v-if="message.author === 'manager'" />
        <div class="fill">
          <div class="row head">
            <b>{{ message.author === 'director' ? 'Você' : 'Gestor' }}</b>
            <span v-if="KIND_TAG[message.kind]" class="tag" :class="KIND_TAG[message.kind]!.tone">{{ KIND_TAG[message.kind]!.label }}</span>
            <small><time :datetime="message.createdAt" :title="formatDateTime(message.createdAt)">{{ formatTime(message.createdAt) }}</time></small>
          </div>

          <p v-if="message.text" class="notes">
            <template v-for="(part, index) in splitMentions(message.text, message.mentions)" :key="index">
              <span v-if="part.mention" class="mention">{{ part.text }}</span>
              <template v-else>{{ part.text }}</template>
            </template>
          </p>

          <small v-if="message.author === 'director' && studio.assetById(message.assetId)" class="contextNote">Peça: {{ studio.assetById(message.assetId)?.name }}</small>

          <ul v-if="message.attachments.length" class="attachments" aria-label="Anexos da mensagem">
            <li v-for="file in message.attachments" :key="file.id" class="attached">
              <span class="thumb"><BlobImage :digest="file.digest" :alt="`Anexo ${file.name}`" :max-side="96" /></span>
              <span class="meta">
                <b class="ellipsis" :title="file.name">{{ file.name }}</b>
                <small>{{ formatBytes(file.bytes) }} · {{ file.width }} × {{ file.height }}</small>
              </span>
            </li>
          </ul>

          <PlanCard v-if="message.plan" :plan="message.plan" />

          <div v-if="message.question" class="question" role="group" :aria-label="message.question.prompt">
            <p class="prompt">{{ message.question.prompt }}</p>
            <button
              v-for="option in message.question.options"
              :key="option.id"
              type="button"
              class="option"
              :disabled="message.question.answered || answering !== null"
              @click="answer(message, option.id)"
            >
              <span v-if="option.thumbDigest" class="optThumb"><BlobImage :digest="option.thumbDigest" :alt="`Miniatura de ${option.label}`" :max-side="112" /></span>
              <span class="vgroup fill">
                <b>{{ option.label }}</b>
                <small v-if="option.detail">{{ option.detail }}</small>
              </span>
              <VIcon v-if="!message.question.answered" name="next" />
            </button>
            <p v-if="message.question.answered" class="answered" role="status">
              {{ message.question.answer ? `Resposta: ${message.question.answer}` : 'Pergunta encerrada sem resposta: um pedido novo tomou o lugar dela.' }}
            </p>
            <p v-if="answerErrors[message.id]" class="err" role="alert">{{ answerErrors[message.id]!.message }} {{ answerErrors[message.id]!.action }}</p>
          </div>

          <button v-if="message.route && !message.question" type="button" class="option" @click="go(message.route)">
            <VIcon :name="AREA_BY_ID[message.route.area].icon" />
            <span class="vgroup fill">
              <b>{{ linkTitle(message) }}</b>
              <small>{{ linkDetail(message) }}</small>
            </span>
            <VIcon name="next" />
          </button>
        </div>
      </article>
    </div>

    <div class="prompts" role="group" aria-label="Exemplos de pedido">
      <button v-for="prompt in PROMPTS" :key="prompt.label" type="button" class="btn" @click="studio.askManager({ text: prompt.text })">{{ prompt.label }}</button>
    </div>
  </section>
</template>

<style scoped>
.intro h1 {
  font-size: 1.16rem;
  font-weight: 600;
  letter-spacing: -0.03em;
  margin-top: 8px;
}
.intro p {
  max-width: 560px;
  margin-inline: auto;
}
.head {
  gap: 8px;
  flex-wrap: wrap;
}
.message .fill {
  min-width: 0;
}
.message .option {
  text-align: left;
}
.contextNote {
  display: block;
  margin-top: 6px;
}
.question .prompt {
  font-weight: 600;
}
.optThumb {
  width: 56px;
  height: 45px;
  flex: none;
  border-radius: 6px;
  overflow: hidden;
  background: #13141a;
}
.optThumb :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.answered {
  font-size: 0.86rem;
  color: #8fe3c6;
}
.attachments {
  flex-wrap: wrap;
  overflow: visible;
}
</style>
