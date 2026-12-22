<script setup lang="ts">
import { computed, ref } from 'vue';
import { describeError } from '@/bridge/errors';
import type { AssetView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import VButton from '@/ui/VButton.vue';
import { useAction } from '@/ui/useAction';

/** Formulário de peça nova. A família decide para onde o conceito aprovado segue; a regra é do núcleo. */
const emit = defineEmits<{ created: [asset: AssetView] }>();

const studio = useStudio();
const name = ref('');
const family = ref<AssetView['family']>('slingshot');
const reason = computed(() => (name.value.trim() ? null : 'Dê um nome à peça.'));

const create = useAction(async () => {
  const asset = await studio.run('create_asset', { name: name.value, family: family.value }, { silent: true });
  await studio.refresh();
  name.value = '';
  emit('created', asset);
});
</script>

<template>
  <form @submit.prevent="create.run()">
    <div class="fieldGrid">
      <label class="field">
        Nome da peça
        <input v-model="name" maxlength="80" autocomplete="off" placeholder="Por exemplo: Estilingue do gnomo" />
      </label>
      <label class="field">
        Família
        <select v-model="family">
          <option value="slingshot">Estilingue · o conceito aprovado segue para a Modelagem</option>
          <option value="generic">Outra peça · o conceito fica guardado como referência</option>
        </select>
      </label>
    </div>
    <p v-if="create.error.value" class="err" role="alert" style="margin-top: 12px">{{ describeError(create.error.value) }}</p>
    <div class="end" style="margin-top: 16px">
      <VButton variant="primary" type="submit" icon="plus" :busy="create.busy.value" :reason="reason">Criar peça</VButton>
    </div>
  </form>
</template>
