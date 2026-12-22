<script setup lang="ts">
import { computed, ref } from 'vue';
import type { JobView } from '@/bridge/types';
import { areaRoute } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BotMark from '@/ui/BotMark.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatDuration, formatTime, plural } from '@/ui/format';
import { jobTone } from '@/ui/tones';
import { orderJobs } from './mapProjection';

/** Fila de trabalho do projeto, direto de `snapshot.jobs`: progresso, erro, cancelar e repetir. */
const props = withDefaults(defineProps<{ assetFilter?: string | null; finishedLimit?: number }>(), { assetFilter: null, finishedLimit: 5 });

const studio = useStudio();
const toasts = useToasts();
const busyId = ref<string | null>(null);

const queue = computed(() => orderJobs(studio.snapshot?.jobs ?? [], props.assetFilter, props.finishedLimit));
const rows = computed(() => [...queue.value.active, ...queue.value.finished]);

function detail(job: JobView): string {
  const parts = [studio.assetById(job.assetId)?.name, `tentativa ${job.attempt}`];
  if (job.status === 'running' || job.status === 'queued') parts.push(job.progressLabel);
  else parts.push(job.durationMs !== null ? formatDuration(job.durationMs) : formatTime(job.finishedAt));
  return parts.filter(Boolean).join(' · ');
}

async function act(job: JobView, kind: 'cancel' | 'retry') {
  if (busyId.value) return;
  busyId.value = job.id;
  try {
    if (kind === 'cancel') {
      const result = await studio.run('cancel_job', { jobId: job.id });
      toasts.info(
        result.remoteMayFinish ? 'Cancelamento pedido.' : 'Passo cancelado.',
        result.remoteMayFinish ? 'O serviço pode terminar a geração mesmo assim; o resultado não entra na peça sem a sua escolha.' : undefined,
      );
    } else {
      await studio.run('retry_job', { jobId: job.id });
      toasts.info('Nova tentativa na fila.');
    }
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <section aria-labelledby="jobs-title">
    <div class="sectionTitle">
      <h2 id="jobs-title">
        Fila de trabalho <span v-if="queue.active.length" class="count">{{ queue.active.length }}<span class="vh"> em curso</span></span>
      </h2>
    </div>
    <div v-if="!rows.length" class="panel empty">Nenhum passo na fila. Quando o Gestor distribuir um pedido, o andamento aparece aqui.</div>
    <ul v-else class="list" aria-label="Passos da fila de trabalho">
      <li v-for="job in rows" :key="job.id" class="jobRow">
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
          <VButton v-if="job.retryable" icon="refresh" :busy="busyId === job.id" :aria-label="`Tentar de novo ${job.label}`" @click="act(job, 'retry')">Tentar de novo</VButton>
        </div>
      </li>
    </ul>
    <p v-if="queue.hidden && studio.projectId" class="hint">
      Mais {{ plural(queue.hidden, 'passo encerrado', 'passos encerrados') }} no
      <RouterLink class="link" :to="areaRoute(studio.projectId, 'piloto')">diário do projeto</RouterLink>.
    </p>
  </section>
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
