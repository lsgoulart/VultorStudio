<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import { bridge } from '@/bridge';
import type { ConnectorView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { connectorTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';

/** Ajustes do projeto aberto: estilo, exclusões, planejador do Gestor, checkpoint e pasta de exportação. */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const studio = useStudio();
const toasts = useToasts();

const form = reactive({ style: '', exclusions: '', mode: 'guided' as 'guided' | 'ollama', model: '', checkpoint: '' });

function connector(kind: ConnectorView['kind']): ConnectorView | null {
  return studio.snapshot?.connectors.find((c) => c.kind === kind) ?? null;
}
const ollama = computed(() => connector('ollama'));
const comfy = computed(() => connector('comfyui'));

/** Opções instaladas mais a escolha atual, para ela nunca sumir da lista em silêncio. */
function withCurrent(list: string[] | undefined, current: string): string[] {
  const options = [...(list ?? [])];
  if (current && !options.includes(current)) options.unshift(current);
  return options;
}
const modelOptions = computed(() => withCurrent(ollama.value?.models, form.model));
const checkpointOptions = computed(() => withCurrent(comfy.value?.models, form.checkpoint));

watch(
  () => props.open,
  (open) => {
    const project = studio.project;
    if (!open || !project) return;
    form.style = project.style;
    form.exclusions = project.exclusions;
    form.mode = project.planner.mode;
    form.model = project.planner.model ?? '';
    form.checkpoint = project.checkpoint ?? '';
    save.error.value = null;
    pickFolder.error.value = null;
  },
);

const save = useAction(async () => {
  const project = studio.project;
  if (!project) return;
  await studio.run(
    'update_project',
    {
      expectedRevision: project.lockVersion,
      style: form.style,
      exclusions: form.exclusions,
      planner: { mode: form.mode, model: form.model || null },
      checkpoint: form.checkpoint || null,
    },
    { silent: true },
  );
  await studio.refresh();
  emit('update:open', false);
  toasts.info('Ajustes do projeto salvos.');
});

const pickFolder = useAction(async () => {
  const selection = await bridge.pick('export_dir');
  if (!selection) return;
  await studio.run('set_export_dir', { selectionToken: selection.token }, { silent: true });
  await studio.refresh();
});

const busy = computed(() => save.busy.value || pickFolder.busy.value);
</script>

<template>
  <VDialog :open="open" title="Ajustes do projeto" size="detail" :locked="busy" @update:open="emit('update:open', $event)">
    <form id="project-settings" @submit.prevent="save.run()">
      <label class="field" style="margin-top: 0">
        Estilo do projeto
        <textarea v-model="form.style" rows="3" placeholder="Por exemplo: fantasia estilizada, formas simples, cores quentes."></textarea>
        <small>Entra nos pedidos de conceito feitos neste projeto.</small>
      </label>
      <label class="field">
        O que evitar
        <textarea v-model="form.exclusions" rows="2" placeholder="Por exemplo: texto, marcas, fotorrealismo."></textarea>
      </label>

      <fieldset class="field">
        <legend>Planejador do Gestor</legend>
        <label class="check">
          <input v-model="form.mode" type="radio" name="planner" value="guided" />
          <span>Modo guiado (sem LLM)<br /><small>Entende os pedidos previstos do MVP por regras fixas.</small></span>
        </label>
        <label class="check">
          <input v-model="form.mode" type="radio" name="planner" value="ollama" />
          <span>
            Ollama local<br />
            <small v-if="ollama">Conector: <StatePill :label="ollama.statusLabel" :tone="connectorTone(ollama.status)" /></small>
            <small v-else>O conector Ollama não foi informado pelo aplicativo.</small>
          </span>
        </label>
      </fieldset>

      <div class="fieldGrid">
        <label class="field">
          Modelo do Ollama
          <select v-model="form.model">
            <option value="">Nenhum</option>
            <option v-for="model in modelOptions" :key="model" :value="model">{{ model }}</option>
          </select>
          <small>{{ modelOptions.length ? 'Usado só no modo Ollama local.' : 'Nenhum modelo instalado foi encontrado. Teste o conector em Conectores.' }}</small>
        </label>
        <label class="field">
          Checkpoint do ComfyUI
          <select v-model="form.checkpoint">
            <option value="">Padrão do conector</option>
            <option v-for="checkpoint in checkpointOptions" :key="checkpoint" :value="checkpoint">{{ checkpoint }}</option>
          </select>
          <small>{{ checkpointOptions.length ? 'Usado ao gerar conceitos neste projeto.' : 'Nenhum checkpoint foi encontrado. Teste o conector em Conectores.' }}</small>
        </label>
      </div>

      <div class="field">
        Pasta de exportação
        <div class="row wrapMobile">
          <span class="fill hashText">{{ studio.project?.exportDirLabel ?? 'Pasta padrão de exportações do aplicativo' }}</span>
          <VButton icon="folder" :busy="pickFolder.busy.value" @click="pickFolder.run()">Escolher pasta</VButton>
        </div>
        <small>Cada exportação cria uma subpasta nova. Nada é sobrescrito.</small>
      </div>

      <p v-if="pickFolder.error.value" class="err" role="alert">{{ pickFolder.error.value.message }} {{ pickFolder.error.value.action }}</p>
      <p v-if="save.error.value" class="err" role="alert">{{ save.error.value.message }} {{ save.error.value.action }}</p>
    </form>
    <template #actions>
      <VButton :disabled="busy" @click="emit('update:open', false)">Cancelar</VButton>
      <VButton variant="primary" type="submit" form="project-settings" :busy="save.busy.value">Salvar ajustes</VButton>
    </template>
  </VDialog>
</template>
