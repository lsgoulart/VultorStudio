<script setup lang="ts">
import { computed } from 'vue';
import { formatDelta, formatMeasure, type MeasureRow } from '@/features/modeling/production';

/** Tabela de medidas de uma versão: referência, valor da versão e diferença. Só exibe; não julga. */
const props = defineProps<{ rows: MeasureRow[]; caption: string; beforeLabel: string; afterLabel: string }>();

const known = computed(() => props.rows.filter((row) => row.known));
const other = computed(() => props.rows.filter((row) => !row.known));
</script>

<template>
  <p v-if="!rows.length" class="muted">Esta versão ainda não tem medidas registradas.</p>
  <template v-else>
    <div v-if="known.length" class="tableWrap" tabindex="0" role="region" :aria-label="`Tabela de medidas: ${caption}`">
      <table class="data">
        <caption>
          {{ caption }}
        </caption>
        <thead>
          <tr>
            <th scope="col">Medida</th>
            <th scope="col">{{ beforeLabel }}</th>
            <th scope="col">{{ afterLabel }}</th>
            <th scope="col">Diferença</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in known" :key="row.key">
            <th scope="row" class="rowHead">{{ row.label }}</th>
            <td>{{ formatMeasure(row.before, row.unit) }}</td>
            <td>
              <b>{{ formatMeasure(row.after, row.unit) }}</b>
            </td>
            <td>{{ formatDelta(row) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <details v-if="other.length" class="more">
      <summary>Outras medidas registradas ({{ other.length }})</summary>
      <dl class="kv">
        <template v-for="row in other" :key="row.key">
          <dt class="mono">{{ row.label }}</dt>
          <dd>
            <template v-if="row.before !== null">{{ formatMeasure(row.before, row.unit) }} → </template>{{ formatMeasure(row.after, row.unit) }}
          </dd>
        </template>
      </dl>
    </details>
  </template>
</template>

<style scoped>
.rowHead {
  color: #e2e2ed;
  font-size: inherit;
  font-weight: 500;
  white-space: normal;
  /* Em tela estreita a tabela rola dentro da própria moldura; o nome da medida não quebra no meio da palavra. */
  min-width: 132px;
  overflow-wrap: normal;
  border-bottom: 1px solid #ffffff0d;
}
tr:last-child .rowHead {
  border-bottom: 0;
}
td {
  white-space: nowrap;
}
.more {
  margin-top: 12px;
  font-size: 0.86rem;
}
.more summary {
  cursor: pointer;
  color: var(--muted);
  border-radius: 6px;
  padding: 2px 4px;
  width: fit-content;
}
</style>
