<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { bridge } from '@/bridge';
import { toStudioError } from '@/bridge/errors';
import type { ConnectorKind, ConnectorView, StudioError } from '@/bridge/types';
import ProjectSettingsDialog from '@/features/workspace/ProjectSettingsDialog.vue';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatDateTime, providerLabel } from '@/ui/format';
import { connectorTone } from '@/ui/tones';

/**
 * Conectores locais: Blender, ComfyUI e Ollama. Estado, versão, capacidades, problema e solução
 * vêm do núcleo. A tela só mostra, pede o teste e envia a configuração escolhida.
 */
const studio = useStudio();
const toasts = useToasts();

const MODEL_LABEL: Record<ConnectorKind, string> = { blender: '', comfyui: 'Checkpoint padrão', ollama: 'Modelo padrão' };

const connectors = computed<ConnectorView[]>(() => studio.snapshot?.connectors ?? []);
const address = reactive<Record<string, string>>({});
const dirty = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, StudioError>>({});
const busy = ref<string | null>(null);
const settingsOpen = ref(false);

const planner = computed(() => (studio.project ? providerLabel(studio.project.planner.mode, studio.project.planner.model) : ''));

// O campo acompanha o endereço salvo até o diretor começar a editar.
watch(
  connectors,
  (list) => {
    for (const connector of list) if (!dirty[connector.kind]) address[connector.kind] = connector.endpoint ?? '';
  },
  { immediate: true },
);

async function act(connector: ConnectorView, action: string, run: () => Promise<unknown>, done?: string) {
  if (busy.value) return;
  busy.value = `${connector.kind}:${action}`;
  delete errors[connector.kind];
  try {
    await run();
    await studio.refresh();
    if (done) toasts.info(done);
  } catch (raw) {
    // O erro fica no cartão do conector, com a ação sugerida pelo núcleo.
    errors[connector.kind] = toStudioError(raw);
  } finally {
    busy.value = null;
  }
}

function test(connector: ConnectorView) {
  return act(connector, 'test', () => studio.query('probe_connector', { kind: connector.kind, projectId: studio.projectId }, { silent: true }), `${connector.name} testado.`);
}

function configure(connector: ConnectorView, action: string, patch: { selectionToken?: string | null; baseUrl?: string | null; model?: string | null }, done: string) {
  return act(
    connector,
    action,
    () =>
      studio.run(
        'configure_connector',
        {
          kind: connector.kind,
          selectionToken: patch.selectionToken ?? null,
          baseUrl: connector.kind === 'blender' ? null : patch.baseUrl !== undefined ? patch.baseUrl : connector.endpoint,
          model: connector.kind === 'blender' ? null : patch.model !== undefined ? patch.model : connector.selectedModel,
        },
        { silent: true },
      ),
    done,
  );
}

async function chooseBlender(connector: ConnectorView) {
  if (busy.value) return;
  let token: string | null = null;
  try {
    const selection = await bridge.pick('blender_exe');
    if (!selection) return;
    token = selection.token;
  } catch (raw) {
    errors[connector.kind] = toStudioError(raw);
    return;
  }
  await configure(connector, 'pick', { selectionToken: token }, 'Executável do Blender definido.');
}

async function saveAddress(connector: ConnectorView) {
  await configure(connector, 'address', { baseUrl: (address[connector.kind] ?? '').trim() || null }, `Endereço do ${connector.name} salvo.`);
  if (errors[connector.kind]) return;
  // Salvo: o campo passa a mostrar o endereço como o núcleo gravou.
  dirty[connector.kind] = false;
  address[connector.kind] = connectors.value.find((c) => c.kind === connector.kind)?.endpoint ?? '';
}

async function restoreAddress(connector: ConnectorView) {
  dirty[connector.kind] = false;
  await configure(connector, 'default', { baseUrl: null }, `Endereço padrão do ${connector.name} restaurado.`);
}

function chooseModel(connector: ConnectorView, event: Event) {
  const model = (event.target as HTMLSelectElement).value || null;
  void configure(connector, 'model', { model }, `${MODEL_LABEL[connector.kind]} do ${connector.name}: ${model ?? 'nenhum'}.`);
}
</script>

<template>
  <div v-if="studio.snapshot && studio.project">
    <div class="title">
      <h1>Conectores</h1>
      <p>Programas deste computador que o estúdio usa. Nenhum pedido, imagem ou arquivo sai da máquina: só endereços locais são aceitos.</p>
    </div>

    <div v-if="!connectors.length" class="panel empty">O aplicativo não informou nenhum conector.</div>

    <div class="tiles">
      <article v-for="connector in connectors" :key="connector.kind" class="panel" :aria-labelledby="`connector-${connector.kind}`">
        <div class="between">
          <h2 :id="`connector-${connector.kind}`">{{ connector.name }}</h2>
          <StatePill :label="connector.statusLabel" :tone="connectorTone(connector.status)" />
        </div>

        <dl class="kv">
          <dt>Versão</dt>
          <dd>{{ connector.version ?? '—' }}</dd>
          <dt>{{ connector.kind === 'blender' ? 'Executável' : 'Endereço' }}</dt>
          <dd class="hashText">{{ connector.endpoint ?? '—' }}</dd>
          <dt>Último teste</dt>
          <dd>{{ connector.lastTestAt ? formatDateTime(connector.lastTestAt) : 'Ainda não testado' }}</dd>
        </dl>

        <div v-if="connector.capabilities.length">
          <h3>O que faz</h3>
          <ul class="chips" :aria-label="`Capacidades do ${connector.name}`">
            <li v-for="capability in connector.capabilities" :key="capability" class="tag">{{ capability }}</li>
          </ul>
        </div>

        <p v-if="connector.problem" class="info warn" role="note">
          <b>Problema:</b> {{ connector.problem }}
          <template v-if="connector.solution"><br /><b>Como resolver:</b> {{ connector.solution }}</template>
        </p>
        <p v-if="connector.fallbacks.length && connector.status !== 'ok'" class="fallbacks">Sem este conector continua disponível: {{ connector.fallbacks.join('; ') }}.</p>

        <template v-if="connector.kind !== 'blender'">
          <label class="field">
            {{ MODEL_LABEL[connector.kind] }}
            <select :value="connector.selectedModel ?? ''" :disabled="!connector.models.length || busy !== null" @change="chooseModel(connector, $event)">
              <option value="">{{ connector.models.length ? 'Nenhum' : 'Nenhum modelo encontrado' }}</option>
              <option v-for="model in connector.models" :key="model" :value="model">{{ model }}</option>
            </select>
            <small v-if="!connector.models.length">A lista aparece depois de um teste bem-sucedido.</small>
          </label>
          <label class="field">
            Endereço neste computador
            <input v-model="address[connector.kind]" type="text" inputmode="url" spellcheck="false" autocomplete="off" @input="dirty[connector.kind] = true" />
            <small>Só 127.0.0.1 ou localhost.</small>
          </label>
        </template>

        <p v-if="errors[connector.kind]" class="err" role="alert">{{ errors[connector.kind]!.message }} {{ errors[connector.kind]!.action }}</p>

        <div class="end acts">
          <template v-if="connector.kind === 'blender'">
            <VButton icon="folder" :busy="busy === 'blender:pick'" :disabled="busy !== null" @click="chooseBlender(connector)">Escolher executável</VButton>
            <VButton :busy="busy === 'blender:default'" :disabled="busy !== null" @click="configure(connector, 'default', { selectionToken: null }, 'Detecção automática do Blender ativada.')">
              Detectar automaticamente
            </VButton>
          </template>
          <template v-else>
            <VButton :busy="busy === `${connector.kind}:address`" :disabled="busy !== null" :aria-label="`Salvar endereço do ${connector.name}`" @click="saveAddress(connector)">Salvar endereço</VButton>
            <VButton :busy="busy === `${connector.kind}:default`" :disabled="busy !== null" :aria-label="`Restaurar endereço padrão do ${connector.name}`" @click="restoreAddress(connector)">
              Restaurar padrão
            </VButton>
          </template>
          <VButton variant="primary" icon="refresh" :busy="busy === `${connector.kind}:test`" :disabled="busy !== null" :aria-label="`Testar ${connector.name}`" @click="test(connector)">Testar</VButton>
        </div>
      </article>
    </div>

    <section class="panel projectUse" aria-labelledby="project-use">
      <div class="between wrapMobile">
        <div>
          <h2 id="project-use">Neste projeto</h2>
          <p>O planejador do Gestor e o checkpoint de imagens valem só para {{ studio.project.name }}.</p>
        </div>
        <VButton icon="settings" @click="settingsOpen = true">Alterar nos ajustes do projeto</VButton>
      </div>
      <dl class="kv">
        <dt>Planejador do Gestor</dt>
        <dd>{{ planner }}</dd>
        <dt>Checkpoint do ComfyUI</dt>
        <dd>{{ studio.project.checkpoint ?? 'Padrão do conector' }}</dd>
      </dl>
    </section>

    <ProjectSettingsDialog v-model:open="settingsOpen" />
  </div>
</template>

<style scoped>
h3 {
  font-size: 0.8rem;
  color: #9d9eac;
  margin-bottom: 7px;
}
.info {
  margin: 0;
}
.fallbacks {
  font-size: 0.86rem;
}
.field {
  margin-top: 4px;
}
.acts {
  margin-top: auto;
  gap: 8px;
}
.projectUse {
  margin-top: 18px;
}
</style>
