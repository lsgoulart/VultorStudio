<script setup lang="ts">
import { computed } from 'vue';
import type { AgentId } from '@/bridge/types';
import { AGENTS } from './agents';
import VIcon from './VIcon.vue';

const props = defineProps<{ agent: AgentId }>();
const meta = computed(() => AGENTS[props.agent]);
</script>

<template>
  <span class="deptMark" :style="{ '--hue': meta.color }" aria-hidden="true"><VIcon :name="meta.icon" /></span>
</template>
