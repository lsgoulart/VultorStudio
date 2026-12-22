<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { useRouter } from 'vue-router';
import type { ActionRef, WorkView } from '@/bridge/types';
import { formatCheckNumber } from '@/features/qa/report';
import { lastDecision } from '@/features/review/decision';
import { routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { agentMeta } from '@/ui/agents';
import { formatDateTime, formatNumber, plural, providerLabel } from '@/ui/format';
import { workTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';
import JobList from './JobList.vue';
import RetryDialog from './RetryDialog.vue';
import { WORK_KIND_LABELS, anchorText, isOpenWork, workJobs } from './production';

/**
 * Um trabalho de modelagem: plano do Gestor, fila com progresso por etapa, tentativas e as ações
 * que o núcleo devolveu para o estado atual. A tela não inventa ação: só mostra `work.actions`.
 */
const props = defineProps<{ work: WorkView }>();

const studio = useStudio();
const toasts = useToasts();
const router = useRouter();
const titleId = useId();

const projectId = computed(() => studio.projectId ?? '');
const jobs = computed(() => workJobs(studio.snapshot, props.work));
const plan = computed(() => props.work.plan);
const totalCorrections = computed(() => props.work.corrections + props.work.correctionsLeft);

/** Ações que levam a outra tela. As que apontam para a própria Modelagem não viram link aqui. */
const links = computed(() => props.work.actions.filter((action) => !action.command && action.route && action.route.area !== 'modelagem'));
const commands = computed(() => props.work.actions.filter((action) => action.command));

/** Último pedido de ajuste ou rejeição da tentativa atual: explica por que o trabalho parou. */
const decision = computed(() => {
  const revisionId = props.work.currentRevisionId;
  return revisionId && studio.snapshot ? lastDecision(studio.snapshot.history, revisionId, ['reject', 'request_changes']) : null;
});

const factorText = computed(() => {
  const factor = plan.value?.factor;
  if (factor === null || factor === undefined) return null;
  const pct = Math.round(Math.abs(1 - factor) * 1000) / 10;
  const change = factor < 1 ? `redução de ${formatNumber(pct, 1)}%` : factor > 1 ? `aumento de ${formatNumber(pct, 1)}%` : 'sem mudança de tamanho';
  return `× ${formatNumber(factor, 2)} (${change})`;
});

const retryOpen = ref(false);
const retryLabel = ref('Nova tentativa');

const cancel = useAction(async () => {
  try {
    await studio.run('cancel_work', { workId: props.work.id });
    toasts.info('Trabalho cancelado.', 'O arquivo original e a versão atual não mudaram.');
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  }
});

function runCommand(action: ActionRef) {
  if (action.command === 'retry_work') {
    retryLabel.value = action.label;
    retryOpen.value = true;
  } else if (action.command === 'cancel_work') {
    void cancel.run();
  }
}

/** Comando que esta tela não sabe executar fica visível, desabilitado e explicado. */
function commandReason(action: ActionRef): string | null {
  return action.command === 'retry_work' || action.command === 'cancel_work' ? null : 'Esta ação é feita em outra tela do estúdio.';
}

function onRetried(result: { workId: string; revisionId: string | null }) {
  toasts.info('Nova tentativa na fila.', 'Ela é recalculada da base, não da candidata anterior.');
  void router.push(routeFor(projectId.value, { area: 'modelagem', assetId: props.work.assetId, workId: result.workId, ...(result.revisionId ? { revisionId: result.revisionId } : {}) }));
}
</script>

<template>
  <article class="panel work" :aria-labelledby="titleId">
    <div class="between">
      <h3 :id="titleId">{{ work.title }}</h3>
      <StatePill :label="work.stateLabel" :tone="workTone(work.state)" />
    </div>
    <p class="sub">
      {{ WORK_KIND_LABELS[work.kind] }} · com {{ agentMeta(work.agent).name }} · tentativa {{ work.attempts }} · correções restantes: {{ work.correctionsLeft }} de {{ totalCorrections }} · pedido em
      {{ formatDateTime(work.createdAt) }}
    </p>
    <p v-if="work.blockReason" class="info warn" role="status">{{ work.blockReason }}</p>
    <p v-if="decision" class="info" role="status">{{ decision.kindLabel }} em {{ formatDateTime(decision.createdAt) }}<template v-if="decision.comment">: “{{ decision.comment }}”</template></p>

    <details v-if="plan" class="planBox" :open="isOpenWork(work)">
      <summary>Plano do Gestor</summary>
      <p>{{ plan.interpretation }}</p>
      <dl class="kv">
        <dt>Operação</dt>
        <dd>{{ plan.operation }}</dd>
        <template v-if="plan.target">
          <dt>Alvo</dt>
          <dd>{{ plan.target }}</dd>
        </template>
        <template v-if="plan.anchor">
          <dt>Apoio</dt>
          <dd>{{ anchorText(plan.anchor) }}</dd>
        </template>
        <template v-if="factorText">
          <dt>Fator</dt>
          <dd>{{ factorText }}</dd>
        </template>
        <dt>Planejador</dt>
        <dd>{{ providerLabel(plan.provider, plan.model) }}</dd>
      </dl>

      <template v-if="plan.invariants.length">
        <h4>O que não pode mudar</h4>
        <ul class="bullets">
          <li v-for="item in plan.invariants" :key="item">{{ item }}</li>
        </ul>
      </template>

      <template v-if="plan.tests.length">
        <h4>Testes de aceite</h4>
        <div class="tableWrap" tabindex="0" role="region" :aria-label="`Testes de aceite de ${work.title}`">
          <table class="data">
            <thead>
              <tr>
                <th scope="col">Teste</th>
                <th scope="col">Esperado</th>
                <th scope="col">Limite</th>
                <th scope="col">Unidade</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="test in plan.tests" :key="test.ruleId">
                <th scope="row" class="rowHead">{{ test.label }}</th>
                <td class="num">{{ formatCheckNumber(test.expected, test.unit) }}</td>
                <td class="num">{{ formatCheckNumber(test.limit, test.unit) }}</td>
                <td>{{ test.unit || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <template v-if="plan.steps.length">
        <h4>Etapas</h4>
        <ol class="steps" :aria-label="`Etapas de ${work.title}`">
          <li v-for="(step, index) in plan.steps" :key="index">
            <span>{{ index + 1 }}. {{ step.label }} · {{ agentMeta(step.agent).name }}</span>
          </li>
        </ol>
      </template>

      <ul v-if="plan.warnings.length" class="bullets warnText" aria-label="Avisos do plano">
        <li v-for="item in plan.warnings" :key="item">{{ item }}</li>
      </ul>
    </details>

    <details class="planBox" :open="isOpenWork(work)">
      <summary>Fila deste trabalho · {{ plural(jobs.length, 'etapa', 'etapas') }}</summary>
      <JobList v-if="jobs.length" :jobs="jobs" :label="`Etapas na fila de ${work.title}`" />
      <p v-else class="muted">Nenhuma etapa entrou na fila ainda.</p>
    </details>

    <div v-if="links.length || commands.length" class="end">
      <RouterLink v-for="action in links" :key="action.label" class="btn as-button" :to="routeFor(projectId, action.route!)">{{ action.label }}</RouterLink>
      <VButton
        v-for="action in commands"
        :key="action.label"
        :icon="action.command === 'retry_work' ? 'play' : undefined"
        :busy="action.command === 'cancel_work' && cancel.busy.value"
        :reason="commandReason(action)"
        :aria-label="`${action.label}: ${work.title}`"
        @click="runCommand(action)"
      >
        {{ action.label }}
      </VButton>
    </div>

    <RetryDialog v-model:open="retryOpen" :work="work" :label="retryLabel" @done="onRetried" />
  </article>
</template>

<style scoped>
.work h4 {
  font-size: 0.9rem;
  margin: 16px 0 8px;
}
.sub {
  font-size: 0.84rem;
  color: var(--muted);
}
.work .info {
  margin: 10px 0 0;
}
.planBox {
  margin-top: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 14px;
  background: #1b1c22;
}
.planBox summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 0.92rem;
  border-radius: 6px;
}
.planBox[open] summary {
  margin-bottom: 6px;
}
.bullets {
  display: grid;
  gap: 6px;
  padding-left: 18px;
  list-style: disc;
  font-size: 0.88rem;
  color: #c9cad6;
}
.warnText {
  color: #edc17e;
  margin-top: 12px;
}
.rowHead {
  color: #e2e2ed;
  font-size: inherit;
  font-weight: 500;
  white-space: normal;
  border-bottom: 1px solid #ffffff0d;
}
tr:last-child .rowHead {
  border-bottom: 0;
}
.num {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.steps {
  margin: 0;
}
</style>
