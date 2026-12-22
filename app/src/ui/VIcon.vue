<script setup lang="ts">
import { computed } from 'vue';
import { ICON_PATHS, type IconName } from './icons';

const props = defineProps<{ name: IconName; title?: string }>();
const d = computed(() => ICON_PATHS[props.name]);
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    :aria-hidden="title ? undefined : 'true'"
    :role="title ? 'img' : undefined"
    :aria-label="title"
  >
    <path :d="d" />
  </svg>
</template>
