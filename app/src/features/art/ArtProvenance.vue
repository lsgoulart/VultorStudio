<script setup lang="ts">
import { computed } from 'vue';
import { useArtDesk } from './desk';
import { provenanceRows } from './generate';

/** De onde veio a opção escolhida. O texto original e o efetivo aparecem os dois; custo ausente não vira zero. */
const desk = useArtDesk();

const concept = computed(() => desk.selected);
const rows = computed(() => (concept.value ? provenanceRows(concept.value) : []));
const parent = computed(() => desk.concepts.find((item) => item.id === concept.value?.parentConceptId) ?? null);
</script>

<template>
  <section v-if="concept" class="panel" aria-labelledby="art-provenance">
    <h2 id="art-provenance" style="margin: 0 0 4px">Proveniência</h2>
    <p class="muted" style="margin: 0 0 10px">{{ desk.labelOf(concept) }} · {{ concept.originLabel }}</p>

    <template v-if="concept.origin === 'comfyui'">
      <dl class="texts">
        <dt>Prompt original</dt>
        <dd class="notes">{{ concept.promptOriginal || '—' }}</dd>
        <dt>Prompt efetivo (com o estilo do projeto)</dt>
        <dd class="notes">{{ concept.promptEffective || '—' }}</dd>
        <dt>Negativo efetivo (com as exclusões do projeto)</dt>
        <dd class="notes">{{ concept.negative || 'nenhum' }}</dd>
      </dl>
      <p v-if="parent" class="muted" style="margin: 10px 0 0">
        Variação de
        <button type="button" class="link" @click="desk.select(parent.id)">{{ desk.labelOf(parent) }}</button>
        (mesmo texto, outra semente).
      </p>
    </template>

    <dl v-if="rows.length" class="kv">
      <template v-for="row in rows" :key="row.label">
        <dt>{{ row.label }}</dt>
        <dd :class="{ mono: row.mono }">{{ row.value }}</dd>
      </template>
    </dl>
    <p v-else class="muted" style="margin: 10px 0 0">A proveniência aparece quando a imagem fica pronta.</p>
  </section>
</template>

<style scoped>
.texts {
  margin: 0;
  display: grid;
  gap: 4px;
}
.texts dt {
  color: var(--muted);
  font-size: 0.82rem;
  margin-top: 6px;
}
.texts dd {
  margin: 0;
  font-size: 0.9rem;
  color: #e2e2ed;
}
.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
