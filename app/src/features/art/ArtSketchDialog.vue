<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import type { SketchParams } from '@/bridge/types';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { useArtDesk } from './desk';
import { MATERIAL_KEYS, MATERIAL_LABELS } from './sheet';
import { applyReading, cleanSketch, defaultSketch, drawSketch, limitMessage, readSketchText, SHAPE_LABELS, SKETCH_NOTE_MAX, SKETCH_SIZE, SKETCH_WIDTH, type SketchShape } from './sketch';

/**
 * Esboço geométrico: saída sem IA para quando não há servidor de imagem. O perfil é desenhado
 * em Canvas com um vocabulário pequeno e parâmetros editáveis; o que foge dele é dito, não inventado.
 */
const open = defineModel<boolean>('open', { required: true });
const desk = useArtDesk();

const params = reactive<SketchParams>(defaultSketch());
const text = ref('');
const limit = ref<string | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const shapes = Object.keys(SHAPE_LABELS) as SketchShape[];

function redraw() {
  const g = canvas.value?.getContext('2d');
  if (g) drawSketch(g, params, SKETCH_SIZE);
}

// O canvas só existe com o diálogo aberto; os parâmetros redesenham a cada mudança.
watch(canvas, redraw, { flush: 'post' });
watch(params, redraw, { flush: 'post' });

watch(open, (isOpen) => {
  if (!isOpen) return;
  desk.sketching.error = null;
  limit.value = null;
});

function applyText() {
  const reading = readSketchText(text.value);
  Object.assign(params, applyReading(params, reading));
  limit.value = limitMessage(reading.unknown);
}

async function save() {
  const element = canvas.value;
  if (!element) return;
  redraw();
  const pngBase64 = element.toDataURL('image/png').split(',')[1] ?? '';
  const made = await desk.sketching.run(cleanSketch(params), pngBase64);
  if (made) open.value = false;
}
</script>

<template>
  <VDialog v-model:open="open" title="Esboço geométrico" size="detail" :locked="desk.sketching.busy">
    <div class="sketch">
      <div class="stage preview">
        <span class="tag">Esboço geométrico · sem IA</span>
        <canvas ref="canvas" :width="SKETCH_SIZE" :height="SKETCH_SIZE" role="img" :aria-label="`Prévia do esboço: ${SHAPE_LABELS[params.shape]}, largura ${params.widthPct}%`"></canvas>
      </div>

      <form class="controls" @submit.prevent="applyText">
        <label class="field">
          Descrição curta (opcional)
          <input v-model="text" autocomplete="off" maxlength="200" placeholder="Por exemplo: estilingue largo de madeira marrom" />
        </label>
        <VButton type="submit">Aplicar descrição</VButton>
        <p v-if="limit" class="info warn" role="status">{{ limit }}</p>

        <label class="field">
          Forma
          <select v-model="params.shape">
            <option v-for="shape in shapes" :key="shape" :value="shape">{{ SHAPE_LABELS[shape] }}</option>
          </select>
        </label>

        <label class="field">
          Largura: {{ params.widthPct }}%
          <input v-model.number="params.widthPct" type="range" :min="SKETCH_WIDTH.min" :max="SKETCH_WIDTH.max" step="1" />
        </label>

        <fieldset>
          <legend>Cores por material</legend>
          <label v-for="key in MATERIAL_KEYS" :key="key" class="colorRow">
            <input v-model="params.colors[key]" type="color" />
            <span>{{ MATERIAL_LABELS[key] }}</span>
            <code>{{ (params.colors[key] ?? '').toUpperCase() }}</code>
          </label>
        </fieldset>

        <label class="field">
          Nota (opcional)
          <textarea v-model="params.note" :maxlength="SKETCH_NOTE_MAX" rows="2" placeholder="O que este esboço representa"></textarea>
        </label>
      </form>
    </div>

    <p class="small">
      O esboço desenha três formas em vista frontal: estilingue em Y, disco e barra. É uma referência de proporção e cor, feita neste computador e sem IA. Para qualquer outra forma, importe uma referência.
    </p>

    <div v-if="desk.sketching.error" class="info bad" role="alert">
      <p>
        <b>{{ desk.sketching.error.message }}</b>
      </p>
      <p v-if="desk.sketching.error.action">{{ desk.sketching.error.action }}</p>
    </div>

    <template #actions>
      <VButton :disabled="desk.sketching.busy" @click="open = false">Cancelar</VButton>
      <VButton variant="primary" icon="check" :busy="desk.sketching.busy" @click="save">Usar este esboço</VButton>
    </template>
  </VDialog>
</template>

<style scoped>
.sketch {
  display: grid;
  grid-template-columns: minmax(0, 260px) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.preview {
  aspect-ratio: 1;
}
.preview canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.controls {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.controls .field {
  margin-top: 0;
}
.controls > .btn {
  justify-self: start;
}
.controls .info {
  margin: 0;
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 8px 12px 10px;
  margin: 0;
  min-width: 0;
}
legend {
  font-size: 0.88rem;
  color: #c5c6d0;
  padding: 0 6px;
}
.colorRow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-size: 0.9rem;
}
.colorRow input {
  width: 34px;
  height: 26px;
  padding: 0;
  border: 1px solid #383940;
  border-radius: 5px;
  background: none;
  flex: none;
}
.colorRow span {
  flex: 1;
}
.colorRow code {
  font-size: 0.8rem;
  color: var(--muted);
}
.small {
  font-size: 0.86rem;
  margin: 14px 0 0;
}
.info p {
  margin: 0 0 6px;
}
@media (max-width: 600px) {
  .sketch {
    grid-template-columns: minmax(0, 1fr);
  }
  .preview {
    max-width: 240px;
  }
}
</style>
