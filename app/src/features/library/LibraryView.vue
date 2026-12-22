<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { bridge } from '@/bridge';
import { toStudioError } from '@/bridge/errors';
import type { AssetView, ExportView, RevisionView, Selection } from '@/bridge/types';
import { areaRoute } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import EmptyState from '@/ui/EmptyState.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import VIcon from '@/ui/VIcon.vue';
import { formatDateTime, shortHash, versionLabel } from '@/ui/format';
import { exportTone, revisionTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';

/**
 * Biblioteca: histórico imutável de versões por peça, marcador da versão atual, restauração,
 * exportação para pasta e origem de cada peça. Restaurar só muda qual versão é a atual.
 */
const studio = useStudio();
const toasts = useToasts();
const route = useRoute();

const KIND_LABEL: Record<RevisionView['kind'], string> = { baseline: 'Versão inicial', create: 'Criação', scale: 'Ajuste de escala' };
const ORIGIN_LABEL: Record<AssetView['origin'], string> = { created: 'Criada no estúdio', imported: 'Importada', example: 'Exemplo que acompanha o aplicativo' };

const restoring = ref<{ assetId: string; revisionId: string } | null>(null);
const exporting = reactive<{ asset: AssetView | null; revision: RevisionView | null; other: boolean; selection: Selection | null }>({ asset: null, revision: null, other: false, selection: null });
const busyExport = ref<string | null>(null);

const snapshot = computed(() => studio.snapshot);
const defaultDest = computed(() => studio.project?.exportDirLabel ?? 'Pasta padrão de exportações do aplicativo');

function revisionsOf(asset: AssetView): RevisionView[] {
  return (snapshot.value?.revisions ?? []).filter((r) => r.assetId === asset.id).sort((a, b) => b.version - a.version || b.attempt - a.attempt);
}

function exportsOf(asset: AssetView): { item: ExportView; revision: RevisionView }[] {
  const revisions = revisionsOf(asset);
  return (snapshot.value?.exports ?? [])
    .flatMap((item) => {
      const revision = revisions.find((r) => r.id === item.revisionId);
      return revision ? [{ item, revision }] : [];
    })
    .sort((a, b) => b.item.createdAt.localeCompare(a.item.createdAt));
}

function historyOf(asset: AssetView) {
  return (snapshot.value?.history ?? []).filter((d) => d.assetId === asset.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function versionOf(revisionId: string | null): string {
  const revision = studio.revisionById(revisionId);
  return revision ? versionLabel(revision.version) : '—';
}

/**
 * Peça e versão do diálogo, lidas do snapshot atual: depois de uma recusa do núcleo a tela relê o
 * estado, e o diálogo passa a mostrar (e a enviar) a versão de bloqueio nova.
 */
const restoreTarget = computed(() => {
  const asset = studio.assetById(restoring.value?.assetId);
  const revision = studio.revisionById(restoring.value?.revisionId ?? null);
  return asset && revision ? { asset, revision } : null;
});

const restore = useAction(async () => {
  const target = restoreTarget.value;
  if (!target) return;
  // `expectedRevision` é a versão de bloqueio da peça exibida: se ela mudou, o núcleo recusa.
  await studio.run('restore_revision', { assetId: target.asset.id, revisionId: target.revision.id, expectedRevision: target.asset.head.lockVersion }, { silent: true });
  await studio.refresh();
  restoring.value = null;
  toasts.info(`${target.asset.name}: ${versionLabel(target.revision.version)} voltou a ser a versão atual.`);
});

function askRestore(asset: AssetView, revision: RevisionView) {
  restore.error.value = null;
  restoring.value = { assetId: asset.id, revisionId: revision.id };
}

function askExport(asset: AssetView, revision: RevisionView) {
  startExport.error.value = null;
  pickFolder.error.value = null;
  Object.assign(exporting, { asset, revision, other: false, selection: null });
}

const pickFolder = useAction(async () => {
  const selection = await bridge.pick('export_dir');
  if (selection) Object.assign(exporting, { selection, other: true });
});

const exportReason = computed(() => (exporting.other && !exporting.selection ? 'Escolha a pasta de destino.' : null));

const startExport = useAction(async () => {
  const { asset, revision } = exporting;
  if (!asset || !revision) return;
  const result = await studio.run('export_release', { revisionId: revision.id, selectionToken: exporting.other ? (exporting.selection?.token ?? null) : null }, { silent: true });
  await studio.refresh();
  exporting.revision = null;
  // A cópia termina dentro do próprio comando: o aviso diz o que aconteceu, não que algo começou.
  const label = `${asset.name} ${versionLabel(revision.version)}`;
  if (result.state === 'failed') toasts.info(`A cópia de ${label} não terminou.`, 'A versão aprovada continua na biblioteca. Use "Repetir cópia" na lista de exportações.');
  else if (result.state === 'done') toasts.info(`Exportação de ${label} concluída.`, result.destLabel);
  else toasts.info(`Exportação de ${label} em andamento.`);
});

async function retryExport(item: ExportView) {
  if (busyExport.value) return;
  busyExport.value = item.id;
  try {
    await studio.run('retry_export', { exportId: item.id });
  } catch {
    // Aviso e releitura já feitos pelo store.
  } finally {
    busyExport.value = null;
  }
}

async function reveal(item: ExportView) {
  if (!studio.projectId) return;
  try {
    await bridge.reveal(studio.projectId, item.id);
  } catch (raw) {
    toasts.error(toStudioError(raw));
  }
}

// Vindo do mapa ou de uma decisão pendente: a biblioteca mostra a peça indicada na rota,
// também quando a biblioteca já está aberta e só a consulta muda.
watch(
  () => route.query.assetId,
  (assetId) => {
    if (typeof assetId === 'string') studio.setAssetFilter(assetId);
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="snapshot">
    <div class="title between wrapMobile">
      <div>
        <h1>Biblioteca</h1>
        <p>Histórico de versões de cada peça. Nenhuma versão é apagada: restaurar só muda qual delas é a atual.</p>
      </div>
      <select
        v-if="studio.assets.length > 1"
        class="assetFilter"
        aria-label="Filtrar a biblioteca por peça"
        :value="studio.ui.assetFilter ?? ''"
        @change="studio.setAssetFilter(($event.target as HTMLSelectElement).value || null)"
      >
        <option value="">Todas as peças</option>
        <option v-for="asset in studio.assets" :key="asset.id" :value="asset.id">{{ asset.name }}</option>
      </select>
    </div>

    <EmptyState
      v-if="!studio.assets.length"
      icon="layers"
      title="Nenhuma peça neste projeto"
      text="As versões aparecem aqui depois que uma peça é criada pelo Gestor ou importada na Modelagem 3D."
    >
      <RouterLink class="btn as-button" :to="areaRoute(studio.projectId ?? '', 'modelagem')">Abrir Modelagem 3D</RouterLink>
      <VButton variant="primary" icon="chat" @click="studio.askManager()">Falar com o Gestor</VButton>
    </EmptyState>

    <section v-for="asset in studio.filteredAssets" :key="asset.id" class="panel assetBlock" :aria-label="`Versões de ${asset.name}`">
      <div class="row assetHead">
        <div class="miniProp"><BlobImage :digest="asset.thumbDigest" :alt="`Miniatura de ${asset.name}`" :max-side="196" /></div>
        <div class="fill">
          <h2>{{ asset.name }}</h2>
          <p>
            Versão atual: <b>{{ versionOf(asset.head.approvedRevisionId) }}</b>
            <template v-if="!asset.head.approvedRevisionId"> (nenhuma versão aprovada ainda)</template>
          </p>
          <dl class="kv">
            <dt>Origem</dt>
            <dd>{{ ORIGIN_LABEL[asset.origin] }}</dd>
            <template v-if="asset.originNote">
              <dt>Origem e licença</dt>
              <dd>{{ asset.originNote }}</dd>
            </template>
            <template v-if="asset.sourceName">
              <dt>Arquivo de origem</dt>
              <dd>
                {{ asset.sourceName }}
                <span v-if="asset.sourceDigest" class="hashText" :title="asset.sourceDigest"> · hash {{ shortHash(asset.sourceDigest) }}</span>
              </dd>
            </template>
          </dl>
        </div>
      </div>

      <h3>Versões</h3>
      <p v-if="!revisionsOf(asset).length" class="hint">Esta peça ainda não tem versão registrada.</p>
      <ol v-else class="list" :aria-label="`Histórico de versões de ${asset.name}`">
        <li v-for="revision in revisionsOf(asset)" :key="revision.id" class="version" :class="{ current: revision.isCurrent }">
          <div class="between versionHead">
            <div class="row versionName">
              <b>{{ versionLabel(revision.version) }}</b>
              <span v-if="revision.isCurrent" class="tag ready">Atual</span>
              <StatePill :label="revision.stateLabel" :tone="revisionTone(revision.state)" />
            </div>
            <div class="acts">
              <VButton
                v-if="revision.state === 'approved' && !revision.isCurrent"
                icon="undo"
                :aria-label="`Restaurar ${asset.name} ${versionLabel(revision.version)}`"
                @click="askRestore(asset, revision)"
              >
                Restaurar
              </VButton>
              <VButton v-if="revision.state === 'approved'" icon="download" :aria-label="`Exportar ${asset.name} ${versionLabel(revision.version)}`" @click="askExport(asset, revision)">
                Exportar
              </VButton>
              <RouterLink
                v-if="revision.kind !== 'baseline'"
                class="btn as-button"
                :to="areaRoute(studio.projectId ?? '', 'comparador', revision.id)"
                :aria-label="`Comparar ${asset.name} ${versionLabel(revision.version)} com a base`"
              >
                <VIcon name="compare" /> Comparar
              </RouterLink>
            </div>
          </div>
          <p v-if="revision.note">{{ revision.note }}</p>
          <small>
            {{ KIND_LABEL[revision.kind] }}<template v-if="revision.attempt > 1"> · tentativa {{ revision.attempt }}</template> ·
            {{ revision.approvedAt ? `aprovada em ${formatDateTime(revision.approvedAt)}` : `registrada em ${formatDateTime(revision.createdAt)}` }}
            <template v-if="revision.manifestHash">
              · manifesto <span class="hashText" :title="revision.manifestHash">{{ shortHash(revision.manifestHash) }}</span>
            </template>
          </small>
        </li>
      </ol>

      <template v-if="exportsOf(asset).length">
        <h3>Exportações</h3>
        <ul class="list" :aria-label="`Exportações de ${asset.name}`">
          <li v-for="{ item, revision } in exportsOf(asset)" :key="item.id" class="jobRow">
            <VIcon name="folder" />
            <div class="vgroup">
              <b>{{ versionLabel(revision.version) }} · {{ item.destLabel }}</b>
              <small>
                {{ formatDateTime(item.finishedAt ?? item.createdAt) }}
                <template v-if="item.manifestHash">
                  · manifesto <span class="hashText" :title="item.manifestHash">{{ shortHash(item.manifestHash) }}</span>
                </template>
              </small>
              <small v-if="item.error" class="err">{{ item.error.message }} {{ item.error.action }}</small>
            </div>
            <div class="acts">
              <StatePill :label="item.stateLabel" :tone="exportTone(item.state)" />
              <VButton v-if="item.state === 'failed'" icon="refresh" :busy="busyExport === item.id" :aria-label="`Repetir cópia de ${versionLabel(revision.version)}`" @click="retryExport(item)">
                Repetir cópia
              </VButton>
              <VButton v-if="item.state === 'done'" icon="folder" :aria-label="`Abrir pasta da exportação de ${versionLabel(revision.version)}`" @click="reveal(item)">Abrir pasta</VButton>
            </div>
          </li>
        </ul>
      </template>

      <template v-if="historyOf(asset).length">
        <h3>Decisões registradas</h3>
        <ul class="list" :aria-label="`Decisões sobre ${asset.name}`">
          <li v-for="decision in historyOf(asset)" :key="decision.id" class="log row">
            <VIcon name="flag" />
            <span class="fill">
              <b>{{ decision.kindLabel }}</b>
              <template v-if="decision.revisionId"> · {{ versionOf(decision.revisionId) }}</template>
              <template v-if="decision.comment"> · {{ decision.comment }}</template>
              <small> · {{ decision.actor }}</small>
            </span>
            <time :datetime="decision.createdAt">{{ formatDateTime(decision.createdAt) }}</time>
          </li>
        </ul>
      </template>
    </section>

    <VDialog :open="restoreTarget !== null" title="Restaurar versão" :locked="restore.busy.value" @update:open="restoring = null">
      <template v-if="restoreTarget">
        <p>
          <b>{{ restoreTarget.asset.name }}</b>: {{ versionLabel(restoreTarget.revision.version) }} volta a ser a versão atual. A versão atual de agora
          ({{ versionOf(restoreTarget.asset.head.approvedRevisionId) }}) continua guardada no histórico.
        </p>
        <p v-if="restore.error.value" class="err" role="alert">{{ restore.error.value.message }} {{ restore.error.value.action }}</p>
      </template>
      <template #actions>
        <VButton :disabled="restore.busy.value" @click="restoring = null">Cancelar</VButton>
        <VButton variant="primary" icon="undo" :busy="restore.busy.value" @click="restore.run()">Restaurar</VButton>
      </template>
    </VDialog>

    <VDialog :open="exporting.revision !== null" title="Exportar versão" :locked="startExport.busy.value || pickFolder.busy.value" @update:open="exporting.revision = null">
      <template v-if="exporting.asset && exporting.revision">
        <p>
          <b>{{ exporting.asset.name }} {{ versionLabel(exporting.revision.version) }}</b> será copiada para uma subpasta nova, com o manifesto. Nada é sobrescrito e o arquivo original não muda.
        </p>
        <fieldset class="field">
          <legend>Destino</legend>
          <label class="check">
            <input v-model="exporting.other" type="radio" name="export-dest" :value="false" />
            <span>Pasta do projeto<br /><small class="hashText">{{ defaultDest }}</small></span>
          </label>
          <label class="check">
            <input v-model="exporting.other" type="radio" name="export-dest" :value="true" />
            <span>Outra pasta<br /><small class="hashText">{{ exporting.selection?.label ?? 'Nenhuma pasta escolhida' }}</small></span>
          </label>
          <VButton icon="folder" :busy="pickFolder.busy.value" style="margin-top: 10px" @click="pickFolder.run()">Escolher pasta</VButton>
        </fieldset>
        <p v-if="pickFolder.error.value" class="err" role="alert">{{ pickFolder.error.value.message }} {{ pickFolder.error.value.action }}</p>
        <p v-if="startExport.error.value" class="err" role="alert">{{ startExport.error.value.message }} {{ startExport.error.value.action }}</p>
      </template>
      <template #actions>
        <VButton :disabled="startExport.busy.value" @click="exporting.revision = null">Cancelar</VButton>
        <VButton variant="primary" icon="download" :busy="startExport.busy.value" :reason="exportReason" @click="startExport.run()">Exportar</VButton>
      </template>
    </VDialog>
  </div>
</template>

<style scoped>
.assetFilter {
  width: auto;
  max-width: 260px;
}
.assetBlock + .assetBlock {
  margin-top: 18px;
}
.assetHead {
  align-items: flex-start;
  gap: 18px;
}
.assetBlock h3 {
  margin: 22px 0 10px;
}
.version {
  display: grid;
  gap: 6px;
  padding: 13px 16px;
}
.version + .version {
  border-top: 1px solid var(--line);
}
.version.current {
  background: #b7a3ff0d;
}
.versionHead {
  flex-wrap: wrap;
  gap: 8px 12px;
}
.versionName {
  flex-wrap: wrap;
  gap: 8px;
}
.versionName b {
  font-size: 1rem;
  color: #f4f4f7;
}
.version p {
  font-size: 0.9rem;
  color: #d6d7e0;
}
.acts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.acts .btn {
  min-height: 31px;
  padding: 5px 10px;
  font-size: 0.82rem;
}
.jobRow .acts {
  align-items: center;
  justify-content: flex-end;
}
@media (max-width: 640px) {
  .assetHead {
    flex-wrap: wrap;
  }
}
</style>
