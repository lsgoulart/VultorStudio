<script setup lang="ts">
import { computed } from 'vue';
import type { IconName } from './icons';
import VIcon from './VIcon.vue';

const props = withDefaults(
  defineProps<{
    icon: IconName;
    /** Nome acessível e dica do botão. Obrigatório: botão só com ícone precisa de rótulo. */
    label: string;
    disabled?: boolean;
    reason?: string | null;
    busy?: boolean;
  }>(),
  { disabled: false, reason: null, busy: false },
);

const emit = defineEmits<{ click: [event: MouseEvent] }>();
const blocked = computed(() => props.disabled || props.busy || !!props.reason);
const tip = computed(() => (props.reason ? `${props.label}. ${props.reason}` : props.label));

function onClick(event: MouseEvent) {
  if (blocked.value) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  emit('click', event);
}
</script>

<template>
  <button
    type="button"
    class="ico"
    :aria-label="tip"
    :title="tip"
    :disabled="(disabled || busy) && !reason"
    :aria-disabled="reason ? 'true' : undefined"
    :aria-busy="busy ? 'true' : undefined"
    @click="onClick"
  >
    <VIcon :name="icon" />
  </button>
</template>
