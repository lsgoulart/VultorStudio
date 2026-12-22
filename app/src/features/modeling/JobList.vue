<script setup lang="ts">
import { ref } from 'vue';
import type { JobView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BotMark from '@/ui/BotMark.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatDuration, formatTime } from '@/ui/format';
import { jobTone } from '@/ui/tones';

/** Etapas de um trabalho ou de uma peça, direto de `snapshot.jobs`: progresso por etapa, erro, cancelar e repetir. */
defineProps<{ jobs: JobView[]; label: string }>();

const studio = useStudio();
const toasts = useToasts();
const busyId = ref<string | null>(null);

function detail(job: JobView): string {
  const parts = [`tentativa ${job.attempt}`];
  if (job.status === 'running' || job.status === 'queued') parts.push(job.progressLabel);
  else parts.push(job.durationMs !== null ? formatDuration(job.durationMs) : formatTime(job.finishedAt));
  return parts.filter(Boolean).join(' · ');
}

async function act(job: JobView, kind: 'cancel' | 'retry') {
  if (busyId.value) return;
  busyId.value = job.id;
  try {
    if (kind === 'cancel') {
      await studio.run('cancel_job', { jobId: job.id });
      toasts.info('Etapa cancelada.', 'O arquivo original não foi alterado.');
    } else {
      await studio.run('retry_job', { jobId: job.id });
      toasts.info('Nova execução na fila.');
    }
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <ul class="list" :aria-label="label">
    <li v-for="job in jobs" :key="job.id" class="jobRow">
      <BotMark :agent="job.agent" />
      <div class="vgroup">
        <b>{{ job.label }}</b>
        <small>{{ detail(job) }}</small>
        <div
          v-if="job.status === 'running'"
          class="progress"
          role="progressbar"
          :aria-label="`Progresso de ${job.label}`"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="Math.round(job.progress * 100)"
        >
          <i :style="{ width: `${Math.round(job.progress * 100)}%` }"></i>
        </div>
        <small v-if="job.error" class="err">{{ job.error.message }} {{ job.error.action }}</small>
      </div>
      <div class="acts">
        <StatePill :label="job.statusLabel" :tone="jobTone(job.status)" />
        <VButton v-if="job.cancellable" :busy="busyId === job.id" :aria-label="`Cancelar ${job.label}`" @click="act(job, 'cancel')">Cancelar</VButton>
        <VButton v-if="job.retryable" icon="refresh" :busy="busyId === job.id" :aria-label="`Repetir ${job.label}`" @click="act(job, 'retry')">Repetir</VButton>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.acts {
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.acts .btn {
  min-height: 31px;
  padding: 5px 10px;
  font-size: 0.82rem;
}
.progress {
  margin-top: 4px;
}
</style>
