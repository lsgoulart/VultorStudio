<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { bridge } from '@/bridge';
import { describeError } from '@/bridge/errors';
import type { Selection } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { formatBytes } from '@/ui/format';
import { useAction } from '@/ui/useAction';

/**
 * Importa uma cena do Blender (`import_asset`). O arquivo é escolhido pela caixa do sistema: a tela só
 * recebe o nome e um código de uso único, nunca o caminho. O original é copiado e nunca alterado.
 */
const props = defineProps<{
  open: boolean;
  /** Arquivo escolhido antes de abrir o diálogo. */
  selection: Selection | null;
}>();

const emit = defineEmits<{ 'update:open': [value: boolean]; done: [result: { assetId: string; jobId: string }] }>();

/** Limites do núcleo para nome e origem. */
const MAX_NAME = 80;
const MAX_NOTE = 600;

const studio = useStudio();
const formId = useId();
const file = ref<Selection | null>(null);
/** O código de seleção vale uma vez: depois de uma tentativa, é preciso escolher o arquivo de novo. */
const spent = ref(false);
const name = ref('');
const originNote = ref('');
const nameInput = ref<HTMLInputElement | null>(null);

const stem = computed(() => (file.value ? file.value.label.replace(/\.[^.]+$/, '') : ''));

const choose = useAction(async () => {
  const selection = await bridge.pick('blend');
  if (!selection) return;
  file.value = selection;
  spent.value = false;
  send.error.value = null;
});

const send = useAction(async () => {
  // Enter no formulário chega aqui mesmo com o botão indisponível.
  if (!file.value || spent.value) return;
  spent.value = true;
  const result = await studio.run('import_asset', { selectionToken: file.value.token, name: name.value.trim() || null, originNote: originNote.value.trim() }, { silent: true });
  emit('update:open', false);
  emit('done', result);
});

const reason = computed(() => {
  if (!file.value) return 'Escolha um arquivo .blend.';
  if (spent.value && !send.busy.value) return 'A seleção anterior já foi usada. Escolha o arquivo de novo.';
  return null;
});
const fileNote = computed(() => (file.value && spent.value && !send.busy.value ? 'Esta seleção já foi usada. Escolha o arquivo de novo para tentar outra vez.' : null));

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    file.value = props.selection;
    spent.value = false;
    name.value = '';
    originNote.value = '';
    send.error.value = null;
    choose.error.value = null;
    void nextTick(() => nameInput.value?.focus());
  },
);
</script>

<template>
  <VDialog :open="open" title="Importar cena do Blender" size="detail" :locked="send.busy.value" @update:open="emit('update:open', $event)">
    <form :id="formId" @submit.prevent="send.run()">
      <p>O arquivo é copiado para dentro do projeto e inspecionado. O original é só lido: nada é gravado nele.</p>
      <div class="fileRow">
        <span class="vgroup fill">
          <small>Arquivo escolhido</small>
          <b v-if="file">{{ file.label }}</b>
          <b v-else>Nenhum arquivo escolhido</b>
          <small v-if="file">{{ formatBytes(file.bytes) }}</small>
          <small v-if="fileNote" class="spent">{{ fileNote }}</small>
        </span>
        <VButton icon="folder" :busy="choose.busy.value" :disabled="send.busy.value" @click="choose.run()">{{ file ? 'Escolher outro arquivo' : 'Escolher arquivo .blend' }}</VButton>
      </div>
      <p v-if="choose.error.value" class="err" role="alert">{{ describeError(choose.error.value) }}</p>
      <label class="field">
        Nome da peça (opcional)
        <input ref="nameInput" v-model="name" :maxlength="MAX_NAME" :placeholder="stem" autocomplete="off" />
        <small>Sem nome, a peça usa o nome do arquivo.</small>
      </label>
      <label class="field">
        Origem e direitos de uso (opcional)
        <textarea v-model="originNote" rows="3" :maxlength="MAX_NOTE" placeholder="Quem fez, de onde veio e o que você pode fazer com este arquivo."></textarea>
        <small>Este texto acompanha a peça na biblioteca e na exportação.</small>
      </label>
      <p v-if="send.error.value" class="err" role="alert">{{ describeError(send.error.value) }}</p>
    </form>
    <template #actions>
      <VButton :disabled="send.busy.value" @click="emit('update:open', false)">Cancelar</VButton>
      <VButton variant="primary" type="submit" icon="download" :form="formId" :busy="send.busy.value" :reason="reason">Importar cena</VButton>
    </template>
  </VDialog>
</template>

<style scoped>
.fileRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #1f2026;
}
.fileRow b {
  overflow-wrap: anywhere;
}
.fileRow .spent {
  color: #edc17e;
}
.err {
  margin-top: 10px;
}
</style>
