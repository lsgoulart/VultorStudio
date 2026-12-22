<script setup lang="ts">
import type { IconName } from './icons';
import VIcon from './VIcon.vue';

/** Estado vazio honesto: diz o que falta e oferece a próxima ação, sem dados de exemplo. */
withDefaults(defineProps<{ title: string; text?: string; icon?: IconName }>(), { text: '', icon: undefined });
</script>

<template>
  <div class="panel empty">
    <div class="stack" style="align-items: center; text-align: center; gap: 10px">
      <VIcon v-if="icon" :name="icon" style="width: 28px; height: 28px; color: #8f8ca3" />
      <h3 style="color: #e2e2ed">{{ title }}</h3>
      <p v-if="text" style="max-width: 560px">{{ text }}</p>
      <div v-if="$slots.default" class="end" style="justify-content: center"><slot /></div>
    </div>
  </div>
</template>
