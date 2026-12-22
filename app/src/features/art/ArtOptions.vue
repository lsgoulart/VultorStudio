<script setup lang="ts">
import { computed } from 'vue';
import type { ConceptView } from '@/bridge/types';
import BlobImage from '@/ui/BlobImage.vue';
import StatePill from '@/ui/StatePill.vue';
import VIcon from '@/ui/VIcon.vue';
import { conceptTone } from '@/ui/tones';
import { useArtDesk } from './desk';
import { isActive } from './generate';

/** Miniaturas de todas as opções da peça, com origem e estado. Nenhuma opção some quando outra falha. */
const desk = useArtDesk();

// As mais novas primeiro. O número da opção segue a ordem em que ela entrou na peça.
const options = computed(() => [...desk.concepts].reverse());

function sheetNote(concept: ConceptView): string | null {
  const sheet = desk.sheets.filter((item) => item.conceptId === concept.id && item.state !== 'superseded').sort((a, b) => b.revision - a.revision)[0];
  return sheet ? `Ficha r${sheet.revision} · ${sheet.stateLabel}` : null;
}

function progress(concept: ConceptView): number {
  return Math.round(Math.min(1, Math.max(0, desk.jobOf(concept)?.progress ?? 0)) * 100);
}
</script>

<template>
  <section class="panel" aria-labelledby="art-options">
    <div class="between" style="margin-bottom: 12px">
      <h2 id="art-options" style="margin: 0">Opções da peça</h2>
      <span class="count">{{ options.length }}</span>
    </div>

    <p v-if="!options.length" class="muted" style="margin: 0">Nenhuma opção ainda. Tudo o que for gerado, importado ou esboçado para esta peça fica guardado aqui.</p>

    <ul v-else class="optionGrid">
      <li v-for="concept in options" :key="concept.id">
        <button
          type="button"
          class="optionCard"
          :class="{ active: desk.selected?.id === concept.id }"
          :aria-pressed="desk.selected?.id === concept.id"
          @click="desk.select(concept.id)"
        >
          <span class="thumb">
            <BlobImage v-if="concept.digest" :digest="concept.digest" alt="" :max-side="256" />
            <span v-else-if="isActive(concept)" class="thumbState">
              <VIcon name="clock" />
              <span class="progress"><i :style="{ width: `${progress(concept)}%` }"></i></span>
            </span>
            <span v-else class="thumbState"><VIcon name="alert" /></span>
          </span>
          <b>{{ desk.labelOf(concept) }}</b>
          <small class="origin">{{ concept.originLabel }}</small>
          <StatePill :label="concept.stateLabel" :tone="conceptTone(concept.state)" />
          <small v-if="sheetNote(concept)">{{ sheetNote(concept) }}</small>
          <small v-if="desk.isDirty(concept)" class="unsaved">Edição não salva</small>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.optionGrid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
}
.optionCard {
  width: 100%;
  height: 100%;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 5px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #1e1f26;
}
.optionCard:hover {
  background: #282933;
}
.optionCard.active {
  background: #a391ff1f;
  border-color: #7667aa;
}
.thumb {
  display: block;
  aspect-ratio: 1;
  border-radius: 7px;
  overflow: hidden;
  background: #111217;
}
.thumb :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.thumbState {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px;
  color: #8f8ca3;
}
.thumbState .progress {
  width: 80%;
  min-width: 0;
}
.origin {
  line-height: 1.25;
}
.unsaved {
  color: #edc17e;
}
</style>
