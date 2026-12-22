<script setup lang="ts">
import { computed } from 'vue';
import { areaRoute } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatDateTime } from '@/ui/format';
import { connectorTone } from '@/ui/tones';
import { useArtDesk } from './desk';
import { batchSummary, COUNT_MAX, COUNT_MIN, failureShortcuts, FORMAT_PRESETS, formProblem, groupBatches, NEGATIVE_MAX, PROMPT_MAX } from './generate';

/**
 * Entrada de opções: geração por texto no ComfyUI local, importação de referência e esboço geométrico.
 * Sem servidor de imagem o gerador fica indisponível com o motivo, e as duas saídas sem IA ganham destaque.
 */
const emit = defineEmits<{ sketch: [] }>();
const desk = useArtDesk();
const studio = useStudio();

const counts = Array.from({ length: COUNT_MAX - COUNT_MIN + 1 }, (_, index) => COUNT_MIN + index);
const generateReason = computed(() => desk.generatorReason ?? formProblem(desk.form));
const shortcuts = computed(() => (desk.generate.error ? failureShortcuts(desk.generate.error.code) : []));
const batches = computed(() => groupBatches(desk.concepts));
const connectors = computed(() => areaRoute(desk.projectId, 'conectores'));
const style = computed(() => studio.project?.style.trim() ?? '');
const exclusions = computed(() => studio.project?.exclusions.trim() ?? '');
</script>

<template>
  <section class="panel artGen" aria-labelledby="art-gen">
    <div class="between" style="flex-wrap: wrap; gap: 6px 12px">
      <h2 id="art-gen" style="margin: 0">Gerar opções</h2>
      <StatePill v-if="desk.connector" :label="`ComfyUI: ${desk.connector.statusLabel}`" :tone="connectorTone(desk.connector.status)" />
    </div>

    <div v-if="desk.generatorReason" class="info warn exits" role="status">
      <p><b>Gerador indisponível.</b> {{ desk.generatorReason }}</p>
      <p>Sem o servidor de imagem, a peça segue por uma destas saídas, sem IA:</p>
      <div class="actions">
        <VButton variant="primary" icon="image" :busy="desk.importing.busy" @click="desk.importing.run(null)">Importar referência</VButton>
        <VButton variant="primary" icon="edit" @click="emit('sketch')">Esboço geométrico</VButton>
        <RouterLink class="btn as-button" :to="connectors">Abrir Conectores</RouterLink>
      </div>
    </div>

    <form @submit.prevent="desk.generate.run()">
      <label class="field">
        Prompt
        <textarea v-model="desk.form.prompt" :maxlength="PROMPT_MAX" rows="4" placeholder="Descreva a peça: forma, materiais, vista frontal, fundo neutro"></textarea>
      </label>

      <dl class="kv">
        <dt>Estilo do projeto</dt>
        <dd>{{ style || 'não definido' }}</dd>
        <dt>Exclusões do projeto</dt>
        <dd>{{ exclusions || 'nenhuma' }}</dd>
      </dl>
      <small class="note">O estilo entra no texto efetivo e as exclusões entram no negativo. Para mudar, use “Ajustes do projeto” no menu lateral.</small>

      <label class="field">
        Negativo
        <textarea v-model="desk.form.negative" class="short" :maxlength="NEGATIVE_MAX" rows="2" placeholder="O que evitar nesta geração"></textarea>
      </label>

      <div class="pair">
        <label class="field">
          Formato
          <select v-model="desk.form.presetId">
            <option v-for="preset in FORMAT_PRESETS" :key="preset.id" :value="preset.id">{{ preset.label }}</option>
          </select>
        </label>
        <label class="field">
          Quantidade
          <select v-model.number="desk.form.count">
            <option v-for="count in counts" :key="count" :value="count">{{ count }} {{ count === 1 ? 'opção' : 'opções' }}</option>
          </select>
        </label>
      </div>

      <label class="field">
        Semente (opcional)
        <input v-model="desk.form.seed" inputmode="numeric" autocomplete="off" placeholder="Vazia: semente nova para cada opção" aria-describedby="art-seed-hint" />
      </label>
      <small id="art-seed-hint" class="note fieldHint">Com semente fixa, a primeira opção usa o valor e as seguintes usam valor + 1, + 2 e assim por diante.</small>

      <dl class="kv">
        <dt>Checkpoint</dt>
        <dd>
          <b v-if="desk.checkpoint.name" class="mono">{{ desk.checkpoint.name }}</b>
          <span v-else>não definido</span>
          <small style="display: block">{{ desk.checkpoint.note }}</small>
        </dd>
      </dl>
      <small class="note">
        O checkpoint é trocado em
        <RouterLink class="link" :to="connectors">Conectores</RouterLink>
        ou em “Ajustes do projeto”.
      </small>

      <div v-if="desk.generate.error" class="info bad" role="alert">
        <p>
          <b>{{ desk.generate.error.message }}</b>
        </p>
        <p v-if="desk.generate.error.action">{{ desk.generate.error.action }}</p>
        <div v-if="shortcuts.length" class="actions">
          <RouterLink v-if="shortcuts.includes('conectores')" class="btn as-button" :to="connectors">Abrir Conectores</RouterLink>
          <VButton v-if="shortcuts.includes('importar')" icon="image" :busy="desk.importing.busy" @click="desk.importing.run(null)">Importar referência</VButton>
          <VButton v-if="shortcuts.includes('esboco')" icon="edit" @click="emit('sketch')">Esboço geométrico</VButton>
        </div>
      </div>

      <div class="end" style="margin-top: 14px">
        <VButton variant="primary" type="submit" icon="spark" :busy="desk.generate.busy" :reason="generateReason">Gerar</VButton>
      </div>
      <small class="note">Geração por texto no ComfyUI local, uma imagem por vez. Nenhuma imagem é enviada ao gerador.</small>
    </form>

    <template v-if="!desk.generatorReason">
      <h3 class="spaced">Sem IA</h3>
      <div class="actions">
        <VButton icon="image" :busy="desk.importing.busy" @click="desk.importing.run(null)">Importar referência</VButton>
        <VButton icon="edit" @click="emit('sketch')">Esboço geométrico</VButton>
      </div>
    </template>
    <small class="note">Também dá para arrastar ou colar uma imagem na área da opção: PNG, JPEG ou WebP de até 32 MiB.</small>
    <div v-if="desk.importing.error" class="info bad" role="alert">
      <p>
        <b>{{ desk.importing.error.message }}</b>
      </p>
      <p v-if="desk.importing.error.action">{{ desk.importing.error.action }}</p>
    </div>

    <h3 class="spaced">Histórico de lotes</h3>
    <p v-if="!batches.length" class="muted" style="margin: 0">Nenhum lote ainda. Cada geração, importação ou esboço fica registrado aqui.</p>
    <ul v-else class="batchList">
      <li v-for="batch in batches" :key="batch.id">
        <div class="between" style="gap: 8px">
          <b>{{ batch.originLabel }}</b>
          <small>{{ formatDateTime(batch.createdAt) }}</small>
        </div>
        <p v-if="batch.prompt" class="prompt" :title="batch.prompt">{{ batch.prompt }}</p>
        <small>{{ batchSummary(batch) }}</small>
        <div class="chips">
          <button
            v-for="concept in batch.concepts"
            :key="concept.id"
            type="button"
            class="tag"
            :class="{ current: desk.selected?.id === concept.id }"
            :aria-pressed="desk.selected?.id === concept.id"
            @click="desk.select(concept.id)"
          >
            {{ desk.labelOf(concept) }} · {{ concept.stateLabel }}
          </button>
        </div>
        <button v-if="batch.origin === 'comfyui' && batch.concepts[0]" type="button" class="link" @click="desk.reuseParams(batch.concepts[0])">Reutilizar texto e parâmetros</button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.artGen {
  padding: 16px;
}
.artGen h3 {
  font-size: 0.95rem;
}
.artGen p {
  margin: 0 0 8px;
}
.exits {
  margin: 12px 0 0;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.field {
  margin-top: 14px;
}
textarea.short {
  min-height: 58px;
}
.pair {
  display: grid;
  /* 210px: "Quadrado · 512 × 512" cabe inteiro no seletor; abaixo disso os dois campos empilham. */
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 0 10px;
}
.kv {
  grid-template-columns: minmax(0, auto) minmax(0, 1fr);
  margin-top: 14px;
}
.kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.note {
  display: block;
  margin-top: 8px;
  line-height: 1.4;
}
/* Dica de um campo: fica colada nele, fora do rótulo, para não entrar no nome acessível. */
.note.fieldHint {
  margin-top: 6px;
}
.info {
  margin: 14px 0 0;
}
.batchList {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.batchList li {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 9px;
  background: #1e1f26;
  border: 1px solid var(--line);
}
.batchList .link {
  justify-self: start;
}
.prompt {
  margin: 0;
  font-size: 0.86rem;
  color: #cfcfda;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.chips .tag {
  white-space: normal;
  text-align: left;
}
.chips .tag.current {
  background: #a391ff2e;
  color: #dcd3ff;
}
</style>
