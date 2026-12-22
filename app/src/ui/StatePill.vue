<script setup lang="ts">
import type { Tone } from './tones';

/** Estado sempre em texto, com o ponto colorido como reforço. Nunca só cor. */
withDefaults(defineProps<{ label: string; tone?: Tone }>(), { tone: 'neutral' });
</script>

<template>
  <span class="state" :class="`t-${tone}`"><i aria-hidden="true"></i>{{ label }}</span>
</template>
