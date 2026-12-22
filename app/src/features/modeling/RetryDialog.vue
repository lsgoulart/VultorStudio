<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { describeError } from '@/bridge/errors';
import type { WorkView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { useAction } from '@/ui/useAction';

/**
 * Nova tentativa de um trabalho (`retry_work`). Depois de uma reprovação do QA ela é uma correção:
 * sai da base intacta, conta no limite de correções e pede um motivo diferente dos anteriores.
 * O núcleo confere o estado, o limite e o motivo; aqui só se explica e se envia.
 */
const props = defineProps<{
  open: boolean;
  work: WorkView;
  /** Rótulo da ação como o núcleo devolveu, por exemplo "Corrigir e revalidar". */
  label: string;
}>();

const emit = defineEmits<{ 'update:open': [value: boolean]; done: [result: { workId: string; revisionId: string | null }] }>();

/** Limite de caracteres do motivo no núcleo. */
const MAX_REASON = 300;

const studio = useStudio();
const formId = useId();
const reason = ref('');
const input = ref<HTMLTextAreaElement | null>(null);

const correction = computed(() => props.work.state === 'qa_failed');
const totalCorrections = computed(() => props.work.corrections + props.work.correctionsLeft);
const source = computed(() => (props.work.kind === 'scale' ? 'da base intacta' : 'da ficha aprovada'));

const send = useAction(async () => {
  const result = await studio.run('retry_work', { workId: props.work.id, reason: reason.value.trim() }, { silent: true });
  emit('update:open', false);
  emit('done', result);
});

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    reason.value = '';
    send.error.value = null;
    void nextTick(() => input.value?.focus());
  },
);
</script>

<template>
  <VDialog :open="open" :title="`${label}: ${work.title}`" size="detail" :locked="send.busy.value" @update:open="emit('update:open', $event)">
    <form :id="formId" @submit.prevent="send.run()">
      <p v-if="correction">
        A correção é recalculada {{ source }}, nunca da candidata reprovada. Ela gera uma nova tentativa, com versão própria. A candidata reprovada continua no histórico.
      </p>
      <p v-else>A nova tentativa é recalculada {{ source }}, com os mesmos parâmetros do pedido. A tentativa anterior continua no histórico.</p>
      <p v-if="correction" class="info" role="status">
        <b>Correções restantes: {{ work.correctionsLeft }} de {{ totalCorrections }}.</b> Quando acabarem, a decisão volta para você: rejeitar ou fazer um novo pedido.
      </p>
      <label class="field">
        {{ correction ? 'Motivo da correção (opcional)' : 'Motivo da nova tentativa (opcional)' }}
        <textarea ref="input" v-model="reason" rows="3" :maxlength="MAX_REASON"></textarea>
      </label>
      <p v-if="correction" class="muted note">Sem motivo escrito, o estúdio registra as verificações reprovadas no laudo. Cada correção precisa de um motivo diferente das anteriores.</p>
      <p v-if="send.error.value" class="err" role="alert">{{ describeError(send.error.value) }}</p>
    </form>
    <template #actions>
      <VButton :disabled="send.busy.value" @click="emit('update:open', false)">Cancelar</VButton>
      <VButton variant="primary" type="submit" icon="play" :form="formId" :busy="send.busy.value">{{ label }}</VButton>
    </template>
  </VDialog>
</template>

<style scoped>
.note {
  font-size: 0.84rem;
  margin: 10px 0 0;
}
</style>
