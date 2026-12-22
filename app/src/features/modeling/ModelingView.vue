<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { bridge } from '@/bridge';
import { describeError } from '@/bridge/errors';
import type { AssetView, RevisionView, Selection } from '@/bridge/types';
import { areaRoute, routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import BotMark from '@/ui/BotMark.vue';
import DeptMark from '@/ui/DeptMark.vue';
import EmptyState from '@/ui/EmptyState.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { agentMeta } from '@/ui/agents';
import { plural, shortHash, versionLabel } from '@/ui/format';
import { workTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';
import ImportDialog from './ImportDialog.vue';
import InspectionPanel from './InspectionPanel.vue';
import SheetPanel from './SheetPanel.vue';
import TargetForm from './TargetForm.vue';
import VersionCard from './VersionCard.vue';
import WorkCard from './WorkCard.vue';
import { INSPECTION_LABELS, ORIGIN_LABELS, REVISION_KIND_LABELS, anchorText, assetRevisions, assetWorks, inspectionTone, isOpenWork, queryText } from './production';

/**
 * Modelagem 3D: a peça como o estúdio a enxerga. Origem e arquivo, inspeção da cena, alvo e apoio,
 * ficha de referência, trabalhos com plano e fila, e as versões com as vistas renderizadas.
 * Tudo vem do núcleo: a tela não cria peça, medida nem imagem de exemplo.
 */
const studio = useStudio();
const toasts = useToasts();
const route = useRoute();
const router = useRouter();

const projectId = computed(() => studio.projectId ?? '');
const atlas = agentMeta('modelagem');

const askedRevision = computed(() => queryText(route.query.revisionId));
const askedWork = computed(() => queryText(route.query.workId));
const assetId = computed(() => {
  const param = route.params.assetId;
  if (typeof param === 'string' && param) return param;
  return studio.revisionById(askedRevision.value)?.assetId ?? studio.workById(askedWork.value)?.assetId ?? null;
});
const asset = computed(() => studio.assetById(assetId.value));

const works = computed(() => assetWorks(studio.snapshot, asset.value?.id));
const openWorks = computed(() => works.value.filter(isOpenWork));
const revisions = computed(() => assetRevisions(studio.snapshot, asset.value?.id));
const current = computed(() => studio.revisionById(asset.value?.head.approvedRevisionId));

/** Versão exibida: a pedida no endereço, a tentativa atual do trabalho pedido ou em curso, ou a mais nova. */
const revision = computed<RevisionView | null>(() => {
  const list = revisions.value;
  const byId = (id: string | null | undefined) => (id ? (list.find((item) => item.id === id) ?? null) : null);
  return byId(askedRevision.value) ?? byId(studio.workById(askedWork.value)?.currentRevisionId) ?? byId(openWorks.value[0]?.currentRevisionId) ?? list[0] ?? null;
});

function revisionOption(item: RevisionView): string {
  return `${versionLabel(item.version)} · ${REVISION_KIND_LABELS[item.kind]} · ${item.stateLabel}${item.isCurrent ? ' · vale na biblioteca' : ''}`;
}
function showRevision(event: Event) {
  void router.replace({ query: { ...route.query, revisionId: (event.target as HTMLSelectElement).value } });
}

const showSheet = computed(() => !!asset.value && (asset.value.origin === 'created' || !!asset.value.head.activeSheetId));

// ───────────────────────── Importar cena ─────────────────────────

const importOpen = ref(false);
const picked = ref<Selection | null>(null);
const pick = useAction(async () => {
  const selection = await bridge.pick('blend');
  if (!selection) return;
  picked.value = selection;
  importOpen.value = true;
});

function onImported(result: { assetId: string; jobId: string }) {
  toasts.info('Cena importada.', 'A inspeção começou. O arquivo original não foi alterado.');
  void router.push(areaRoute(projectId.value, 'modelagem', result.assetId));
}

// ───────────────────────── Lista de peças ─────────────────────────

const filterAsset = computed(() => studio.assetById(studio.ui.assetFilter));
const tiles = computed(() =>
  studio.filteredAssets.map((item: AssetView) => {
    const approved = studio.revisionById(item.head.approvedRevisionId);
    const open = assetWorks(studio.snapshot, item.id).filter(isOpenWork);
    return { item, version: approved ? versionLabel(approved.version) : null, open };
  }),
);
</script>

<template>
  <div class="sectionBar">
    <RouterLink class="link as-button row" :to="areaRoute(projectId, 'mapa')"><VIcon name="network" />Mapa do estúdio</RouterLink>
    <template v-if="asset">
      <span aria-hidden="true">·</span>
      <RouterLink class="link as-button" :to="areaRoute(projectId, 'modelagem')">Todas as peças</RouterLink>
      <StatePill :label="INSPECTION_LABELS[asset.inspectionState]" :tone="inspectionTone(asset.inspectionState)" />
    </template>
  </div>
  <div class="row areaTitle">
    <DeptMark agent="modelagem" />
    <div class="fill">
      <h1>Modelagem 3D</h1>
      <small>{{ atlas.name }} · {{ atlas.role }}. Trabalha sempre em cópias: o arquivo original nunca é alterado.</small>
    </div>
  </div>

  <!-- Sem peça escolhida: lista do projeto. -->
  <template v-if="!assetId">
    <div v-if="filterAsset" class="info row filterNote">
      <span class="fill">Mostrando só {{ filterAsset.name }}.</span>
      <VButton variant="link" @click="studio.setAssetFilter(null)">Mostrar todas as peças</VButton>
    </div>
    <div class="between listHead">
      <h2>Peças do projeto</h2>
      <VButton icon="download" :busy="pick.busy.value" @click="pick.run()">Importar cena do Blender</VButton>
    </div>
    <p v-if="pick.error.value" class="err" role="alert">{{ describeError(pick.error.value) }}</p>
    <EmptyState
      v-if="!studio.assets.length"
      icon="box"
      title="Nenhuma peça na Modelagem"
      text="Importe uma cena do Blender para ajustar uma peça que já existe, ou peça uma peça nova ao Gestor: ela chega aqui quando o conceito for aprovado em Arte."
    >
      <VButton variant="primary" icon="chat" @click="studio.askManager()">Falar com o Gestor</VButton>
    </EmptyState>
    <ul v-else class="tiles" aria-label="Peças do projeto">
      <li v-for="{ item, version, open } in tiles" :key="item.id" class="panel assetTile">
        <div class="row tileHead">
          <div class="miniProp"><BlobImage :digest="item.thumbDigest" :alt="`Miniatura de ${item.name}`" :max-side="196" /></div>
          <div class="vgroup fill">
            <b>{{ item.name }}</b>
            <small>{{ ORIGIN_LABELS[item.origin] }} · {{ version ? `versão atual ${version}` : 'sem versão aprovada' }}</small>
            <StatePill :label="INSPECTION_LABELS[item.inspectionState]" :tone="inspectionTone(item.inspectionState)" />
            <small v-if="open.length">{{ plural(open.length, 'trabalho aberto', 'trabalhos abertos') }}: {{ open[0]?.stateLabel }}</small>
          </div>
        </div>
        <RouterLink class="btn as-button" :to="areaRoute(projectId, 'modelagem', item.id)" :aria-label="`Abrir ${item.name} na Modelagem`"><VIcon name="box" />Abrir a peça</RouterLink>
      </li>
    </ul>
    <ImportDialog v-model:open="importOpen" :selection="picked" @done="onImported" />
  </template>

  <EmptyState v-else-if="!asset" icon="alert" title="Peça não encontrada" text="Esta peça não existe neste projeto. Ela pode ser de outro projeto ou o endereço está incompleto.">
    <RouterLink class="btn as-button" :to="areaRoute(projectId, 'modelagem')">Ver as peças do projeto</RouterLink>
  </EmptyState>

  <div v-else class="workspace">
    <div class="stack">
      <section class="panel" aria-labelledby="model-asset">
        <div class="between">
          <h2 id="model-asset">{{ asset.name }}</h2>
          <span class="tag">{{ ORIGIN_LABELS[asset.origin] }}</span>
        </div>
        <dl class="kv">
          <dt>Arquivo de origem</dt>
          <dd>{{ asset.sourceName ?? 'Sem arquivo: a cena nasce quando a Modelagem constrói a peça.' }}</dd>
          <template v-if="asset.sourceDigest">
            <dt>Hash do arquivo</dt>
            <dd class="hashText" :title="asset.sourceDigest">{{ shortHash(asset.sourceDigest) }}</dd>
          </template>
          <dt>Origem e direitos</dt>
          <dd>{{ asset.originNote || 'Não informado' }}</dd>
          <dt>Versão atual</dt>
          <dd>{{ current ? `${versionLabel(current.version)} · ${REVISION_KIND_LABELS[current.kind]}` : 'Nenhuma versão aprovada ainda' }}</dd>
          <dt>Alvo</dt>
          <dd>{{ asset.target ?? 'Não definido' }}</dd>
          <dt>Apoio</dt>
          <dd>{{ anchorText(asset.anchor) }}</dd>
        </dl>
        <p class="versionNote">O arquivo original fica intacto. Cada trabalho gera uma versão nova, que só passa a valer depois da sua aprovação no comparador.</p>
      </section>

      <SheetPanel v-if="showSheet" :asset="asset" />

      <section class="group" aria-labelledby="model-works">
        <h2 id="model-works">Trabalhos desta peça</h2>
        <div v-if="!works.length" class="panel">
          <p class="muted">Nenhum trabalho de modelagem para esta peça. Peça um ajuste ao Gestor, por exemplo: “@Modelagem reduza em 10% mantendo o apoio”.</p>
          <div class="end">
            <VButton icon="at" @click="studio.askManager({ assetId: asset.id, text: '@Modelagem ' })">Pedir ao Gestor</VButton>
          </div>
        </div>
        <WorkCard v-for="work in works" :key="work.id" :work="work" :class="{ asked: work.id === askedWork }" />
      </section>

      <section class="group" aria-labelledby="model-versions">
        <div class="between">
          <h2 id="model-versions">Versões</h2>
          <label v-if="revisions.length > 1" class="versionPick">
            <span>Versão exibida</span>
            <select :value="revision?.id" @change="showRevision">
              <option v-for="item in revisions" :key="item.id" :value="item.id">{{ revisionOption(item) }}</option>
            </select>
          </label>
        </div>
        <VersionCard v-if="revision" :key="revision.id" :revision="revision" :asset="asset" />
        <div v-else class="panel"><p class="muted">Esta peça ainda não tem versão. A primeira nasce quando a Modelagem constrói a peça ou quando uma cena é importada.</p></div>
      </section>

      <InspectionPanel :asset="asset" />
      <TargetForm :asset="asset" />
    </div>

    <section class="panel workSide" aria-labelledby="model-side">
      <h2 id="model-side">Especialista</h2>
      <div class="row agent">
        <BotMark agent="modelagem" />
        <span class="vgroup">
          <b>{{ atlas.name }}</b>
          <small>{{ atlas.role }}</small>
        </span>
      </div>
      <VButton icon="at" @click="studio.askManager({ assetId: asset.id, text: '@Modelagem ' })">Levar ao Gestor</VButton>

      <h3 class="spaced">Entregas em curso</h3>
      <small v-if="!openWorks.length">Nenhum trabalho aberto para esta peça.</small>
      <div v-for="work in openWorks" :key="work.id" class="item">
        <b>{{ work.title }}</b>
        <StatePill :label="work.stateLabel" :tone="workTone(work.state)" />
        <small>Tentativa {{ work.attempts }} · correções restantes: {{ work.correctionsLeft }} de {{ work.corrections + work.correctionsLeft }}</small>
      </div>

      <h3 class="spaced">Dependências</h3>
      <RouterLink class="option as-button row" :to="routeFor(projectId, { area: 'arte', assetId: asset.id })"><DeptMark agent="arte" /><span class="vgroup"><b>Direção de Arte</b><small>Conceito e ficha da peça</small></span></RouterLink>
      <RouterLink class="option as-button row" :to="routeFor(projectId, { area: 'qualidade', assetId: asset.id })"><DeptMark agent="qa" /><span class="vgroup"><b>Qualidade</b><small>Laudos das versões</small></span></RouterLink>
      <RouterLink v-if="revision" class="option as-button row" :to="routeFor(projectId, { area: 'comparador', assetId: asset.id, revisionId: revision.id })"><VIcon name="compare" /><span class="vgroup"><b>Comparador</b><small>Referência e versão, lado a lado</small></span></RouterLink>
    </section>
  </div>
</template>

<style scoped>
.filterNote {
  margin-top: 0;
}
.listHead {
  margin: 4px 0 14px;
  flex-wrap: wrap;
  gap: 10px;
}
.assetTile .tileHead {
  gap: 14px;
  align-items: center;
}
.assetTile .miniProp {
  width: 74px;
  height: 74px;
}
.group {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.group > h2,
.group > .between > h2 {
  font-size: 1.05rem;
}
.group > .between {
  flex-wrap: wrap;
  gap: 8px 14px;
}
.versionPick {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  color: #c5c6d0;
  min-width: 0;
}
.versionPick select {
  width: auto;
  max-width: 100%;
  min-width: 0;
  padding: 7px 32px 7px 11px;
}
.asked {
  border-color: #7667aa;
}
.workSide .option {
  margin-top: 10px;
  gap: 12px;
}
.workSide .option > svg {
  width: 22px;
  height: 22px;
  margin: 0 9px;
  color: #c1adfd;
  flex: none;
}
</style>
