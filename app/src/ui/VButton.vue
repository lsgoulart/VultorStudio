<script setup lang="ts">
import { computed, useId } from 'vue';
import type { IconName } from './icons';
import VIcon from './VIcon.vue';

const props = withDefaults(
  defineProps<{
    variant?: 'btn' | 'primary' | 'ghost' | 'link';
    icon?: IconName;
    iconEnd?: IconName;
    type?: 'button' | 'submit';
    busy?: boolean;
    disabled?: boolean;
    /** Motivo em PT-BR quando a ação está indisponível. O botão continua focável e explica o porquê. */
    reason?: string | null;
    danger?: boolean;
  }>(),
  { variant: 'btn', type: 'button', busy: false, disabled: false, reason: null, danger: false, icon: undefined, iconEnd: undefined },
);

const emit = defineEmits<{ click: [event: MouseEvent] }>();

const reasonId = useId();
const blocked = computed(() => props.disabled || props.busy || !!props.reason);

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
    :type="type"
    :class="[variant, { danger }]"
    :disabled="(disabled || busy) && !reason"
    :aria-disabled="reason ? 'true' : undefined"
    :aria-busy="busy ? 'true' : undefined"
    :aria-describedby="reason ? reasonId : undefined"
    :title="reason ?? undefined"
    @click="onClick"
  >
    <VIcon v-if="icon" :name="icon" />
    <slot />
    <VIcon v-if="iconEnd" :name="iconEnd" />
    <span v-if="reason" :id="reasonId" class="vh">{{ reason }}</span>
  </button>
</template>
