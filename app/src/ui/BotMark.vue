<script setup lang="ts">
import { computed } from 'vue';
import type { AgentId } from '@/bridge/types';
import { AGENTS } from './agents';

const SHAPES = [
  'M7 1h2v3h4v2h2v7h-2v2H3v-2H1V6h2V4h4z',
  'M1 2h2v2h2v1h6V4h2V2h2v11h-2v2H3v-2H1z',
  'M5 2h6v2h2v3h3v5h-3v2H3v-2H0V7h3V4h2z',
  'M4 2h8v2h2v2h1v9h-2v-2h-2v2H9v-2H7v2H5v-2H3v2H1V6h1V4h2z',
];

const props = defineProps<{ agent: AgentId }>();
const meta = computed(() => AGENTS[props.agent]);
const shape = computed(() => SHAPES[meta.value.bot % SHAPES.length]);
</script>

<template>
  <span class="bot" :style="{ background: meta.color + '1e', color: meta.color }" aria-hidden="true">
    <svg viewBox="0 0 16 16" fill="currentColor">
      <path :d="shape" />
      <rect x="3" y="6" width="10" height="6" rx="2" fill="#191924" />
      <path d="M5 7h2v3H5zm4 0h2v3H9z" />
    </svg>
  </span>
</template>
