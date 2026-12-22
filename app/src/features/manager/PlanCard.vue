<script setup lang="ts">
import { computed } from 'vue';
import type { PlanView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import DeptMark from '@/ui/DeptMark.vue';
import { AGENTS } from '@/ui/agents';
import { formatNumber, providerLabel } from '@/ui/format';

/** Plano tipado do Gestor, como o núcleo validou: interpretação, alvo, apoio, fator, o que não muda, testes e etapas. */
const props = defineProps<{ plan: PlanView }>();
const studio = useStudio();

const assetName = computed(() => studio.assetById(props.plan.assetId)?.name ?? null);
const anchor = computed(() => {
  const ref = props.plan.anchor;
  if (!ref) return null;
  return ref.kind === 'object' ? ref.name : `${ref.label} (${ref.pointMm.map((v) => formatNumber(v, 1)).join(' · ')} mm)`;
});
const factor = computed(() => {
  const value = props.plan.factor;
  if (value === null) return null;
  // Uma casa decimal basta para ler a variação; o fator exato é o número ao lado.
  const change = Math.round(Math.abs(1 - value) * 1000) / 10;
  const sense = value < 1 ? 'reduz' : value > 1 ? 'aumenta' : 'mantém';
  return `${formatNumber(value, 2)} × (${sense}${change === 0 ? ' o tamanho' : ` ${formatNumber(change, Number.isInteger(change) ? 0 : 1)}%`})`;
});

/** Casas decimais de um valor do plano, até três. */
function decimals(value: number): number {
  for (let digits = 0; digits < 3; digits += 1) if (Number.isInteger(Number((value * 10 ** digits).toFixed(6)))) return digits;
  return 3;
}

/** Esperado e limite de um teste com a mesma precisão: a do mais detalhado dos dois. */
function measure(test: PlanView['tests'][number], value: number): string {
  return `${formatNumber(value, Math.max(decimals(test.expected), decimals(test.limit)))} ${test.unit}`;
}
</script>

<template>
  <section class="plan" aria-label="Plano do Gestor">
    <div class="between wrapMobile">
      <h3>Plano · {{ plan.operation }}</h3>
      <span class="tag">{{ providerLabel(plan.provider, plan.model) }}</span>
    </div>
    <p>{{ plan.interpretation }}</p>

    <dl class="kv">
      <template v-if="assetName">
        <dt>Peça</dt>
        <dd>{{ assetName }}</dd>
      </template>
      <template v-if="plan.target">
        <dt>Alvo</dt>
        <dd>{{ plan.target }}</dd>
      </template>
      <template v-if="anchor">
        <dt>Apoio</dt>
        <dd>{{ anchor }}</dd>
      </template>
      <template v-if="factor">
        <dt>Fator</dt>
        <dd>{{ factor }}</dd>
      </template>
      <template v-if="plan.count !== null">
        <dt>Imagens</dt>
        <dd>{{ plan.count }}</dd>
      </template>
      <template v-if="plan.prompt">
        <dt>Descrição</dt>
        <dd>{{ plan.prompt }}</dd>
      </template>
      <dt>Equipe</dt>
      <dd class="chips">
        <span v-for="agent in plan.agents" :key="agent" class="tag">{{ AGENTS[agent].department }}</span>
      </dd>
    </dl>

    <template v-if="plan.invariants.length">
      <h4>Não muda</h4>
      <ul class="bullets">
        <li v-for="line in plan.invariants" :key="line">{{ line }}</li>
      </ul>
    </template>

    <template v-if="plan.tests.length">
      <h4>Testes do QA</h4>
      <div class="tableWrap" tabindex="0" role="region" aria-label="Testes do QA deste plano">
        <table class="data">
          <thead>
            <tr>
              <th scope="col">Verificação</th>
              <th scope="col">Esperado</th>
              <th scope="col">Limite</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="test in plan.tests" :key="test.ruleId">
              <td>{{ test.label }}</td>
              <td>{{ measure(test, test.expected) }}</td>
              <td>{{ test.limit === 0 ? 'sem tolerância' : `± ${measure(test, test.limit)}` }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="plan.steps.length">
      <h4>Etapas</h4>
      <ol class="planSteps">
        <li v-for="(step, index) in plan.steps" :key="index">
          <DeptMark :agent="step.agent" />
          <span>
            <b>{{ AGENTS[step.agent].department }}</b> · {{ step.label }}
          </span>
        </li>
      </ol>
    </template>

    <p v-for="warning in plan.warnings" :key="warning" class="info warn" role="note">Aviso: {{ warning }}</p>
  </section>
</template>

<style scoped>
h4 {
  font-size: 0.8rem;
  font-weight: 600;
  color: #c3b2ff;
  margin: 14px 0 6px;
}
.plan > p {
  font-size: 0.92rem;
}
.bullets {
  list-style: disc;
  padding-left: 18px;
  font-size: 0.88rem;
  color: #d6d7e0;
}
.planSteps {
  display: grid;
  gap: 6px;
  font-size: 0.88rem;
  color: #d6d7e0;
}
.planSteps li {
  display: flex;
  align-items: center;
  gap: 9px;
}
.planSteps .deptMark {
  width: 26px;
  height: 26px;
  border-radius: 8px;
}
.planSteps :deep(svg) {
  width: 15px;
  height: 15px;
}
.planSteps b {
  font-size: inherit;
}
.info {
  margin: 12px 0 0;
}
</style>
