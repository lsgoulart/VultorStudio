<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { ActionRef, AgentId, MapItem, PendingDecision, RouteRef, WorkView } from '@/bridge/types';
import { areaRoute, routeFor } from '@/router/areas';
import { useStudio, type MapTab } from '@/stores/studio';
import BlobImage from '@/ui/BlobImage.vue';
import BotMark from '@/ui/BotMark.vue';
import DeptMark from '@/ui/DeptMark.vue';
import IconButton from '@/ui/IconButton.vue';
import ManagerLogo from '@/ui/ManagerLogo.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import VTabs from '@/ui/VTabs.vue';
import { AGENTS, SPECIALISTS } from '@/ui/agents';
import { formatTime, plural, providerLabel, versionLabel } from '@/ui/format';
import { NODE_STATE_LABEL, nodeTone } from '@/ui/tones';
import { useMediaQuery } from '@/ui/useMediaQuery';
import JobsPanel from './JobsPanel.vue';
import { filterDecisions, projectEdges, projectNodes, wireFor, type NodeProjection } from './mapProjection';

/**
 * Mapa do estúdio: tela inicial do projeto. Tudo o que aparece aqui vem do snapshot do núcleo
 * (nós, arestas, decisões, fila e diário). A tela não calcula estado de produção.
 */
const studio = useStudio();
const router = useRouter();

const ZOOMS = [0.75, 1, 1.25, 1.5];
const TABS: { id: MapTab; label: string }[] = [
  { id: 'mapa', label: 'Mapa' },
  { id: 'lista', label: 'Lista' },
];
const ORIGIN_LABEL = { created: 'Criada no estúdio', imported: 'Importada', example: 'Exemplo' } as const;
const BLOCKER_KINDS: ReadonlySet<PendingDecision['kind']> = new Set(['blocked', 'qa_failed', 'export_pending']);
/** Ações diretas que o mapa sabe disparar a partir de um trabalho. As demais levam à área da peça. */
const DIRECT_COMMANDS = new Set(['retry_work', 'cancel_work', 'run_qa']);

const narrow = useMediaQuery('(max-width: 810px)');
const busyAction = ref<string | null>(null);
const decisionsEl = ref<HTMLElement | null>(null);

const snapshot = computed(() => studio.snapshot);
const map = computed(() => studio.ui.map);
const filter = computed(() => studio.ui.assetFilter);
const nodes = computed(() => projectNodes(snapshot.value?.nodes ?? [], filter.value));
const edges = computed(() => projectEdges(snapshot.value?.edges ?? [], filter.value));
const decisions = computed(() => filterDecisions(snapshot.value?.decisions ?? [], filter.value));
const blockers = computed(() => decisions.value.filter((d) => BLOCKER_KINDS.has(d.kind)));
const withYou = computed(() => decisions.value.filter((d) => !BLOCKER_KINDS.has(d.kind)));
const review = computed(() => decisions.value.find((d) => d.kind === 'review_revision'));

const hub = computed(() => nodes.value.find((node) => node.id === 'gestor') ?? null);
const specialists = computed(() => SPECIALISTS.map((id) => nodes.value.find((node) => node.id === id)).filter((node): node is NodeProjection => !!node));
const ordered = computed(() => (hub.value ? [hub.value, ...specialists.value] : specialists.value));
const selected = computed(() => nodes.value.find((node) => node.id === map.value.selected) ?? null);
const showGraph = computed(() => map.value.tab === 'mapa' && !narrow.value);

const wires = computed(() => edges.value.flatMap((edge) => (wireFor(edge) ? [{ edge, wire: wireFor(edge)! }] : [])));
const planner = computed(() => (studio.project ? providerLabel(studio.project.planner.mode, studio.project.planner.model) : ''));
const journal = computed(() => [...(snapshot.value?.journal ?? [])].sort((a, b) => b.id - a.id).slice(0, 6));

const zoomIndex = computed(() => Math.max(0, ZOOMS.indexOf(map.value.zoom)));
const innerStyle = computed(() => {
  const zoom = map.value.zoom;
  if (zoom === 1) return {};
  // Abaixo de 100% o quadro cresce na mesma proporção, para o fluxo continuar ocupando a largura toda.
  const size = zoom < 1 ? `${100 / zoom}%` : '100%';
  return { zoom: String(zoom), width: size, height: size };
});

function setZoom(step: number) {
  map.value.zoom = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, zoomIndex.value + step))] ?? 1;
}

function select(id: AgentId) {
  map.value.selected = map.value.selected === id ? null : id;
}

function go(route: RouteRef) {
  if (studio.projectId) void router.push(routeFor(studio.projectId, route));
}

function openItems(node: NodeProjection): number {
  return node.items.filter((item) => item.state !== 'done' && item.state !== 'idle').length;
}

function nodeLabel(node: NodeProjection): string {
  return `${node.role}, ${node.name}: ${node.stateLabel}. ${node.activity}`;
}

function dependencies(id: AgentId): string[] {
  const lines: string[] = [];
  for (const edge of edges.value) {
    if (edge.to === id) lines.push(`Recebe de ${AGENTS[edge.from].department}: ${edge.label}`);
    if (edge.from === id) lines.push(`Entrega para ${AGENTS[edge.to].department}: ${edge.label}`);
  }
  return lines;
}

function workOf(item: MapItem): WorkView | null {
  return studio.workById(item.workId);
}

function actionReason(action: ActionRef): string | null {
  if (!action.command || DIRECT_COMMANDS.has(action.command) || action.route) return null;
  return 'Esta ação fica na área da peça. Use "Abrir" ao lado.';
}

async function runAction(work: WorkView, action: ActionRef) {
  if (busyAction.value) return;
  if (action.command && DIRECT_COMMANDS.has(action.command)) {
    busyAction.value = `${work.id}:${action.label}`;
    try {
      if (action.command === 'retry_work') await studio.run('retry_work', { workId: work.id, reason: '' });
      else if (action.command === 'cancel_work') await studio.run('cancel_work', { workId: work.id });
      else if (work.currentRevisionId) await studio.run('run_qa', { revisionId: work.currentRevisionId });
    } catch {
      // Aviso e releitura do estado já foram feitos pelo store. Sem navegação quando a ação falha.
      return;
    } finally {
      busyAction.value = null;
    }
  }
  if (action.route) go(action.route);
}

function showDecisions() {
  decisionsEl.value?.scrollIntoView({ block: 'start', behavior: 'auto' });
  decisionsEl.value?.focus({ preventScroll: true });
}

function currentVersion(assetId: string): string {
  const revision = studio.revisionById(studio.assetById(assetId)?.head.approvedRevisionId);
  return revision ? `versão atual ${versionLabel(revision.version)}` : 'sem versão aprovada';
}

function assetWork(assetId: string): string {
  const open = (snapshot.value?.works ?? []).filter((work) => work.assetId === assetId && !['approved', 'rejected', 'cancelled'].includes(work.state));
  const last = open[open.length - 1];
  return last ? `${last.title} · ${last.stateLabel}` : 'Sem trabalho em curso.';
}
</script>

<template>
  <div v-if="snapshot && studio.project">
    <section class="panorama" aria-label="Resumo do projeto">
      <div class="vgroup">
        <RouterLink class="projectName row as-button" :to="{ name: 'projetos' }" :aria-label="`Projeto ${studio.project.name}. Trocar de projeto`">
          <span class="ellipsis">{{ studio.project.name }}</span>
          <VIcon name="swap" />
        </RouterLink>
        <div class="row counters">
          <button v-if="withYou.length" type="button" class="counter" @click="showDecisions">
            <VIcon name="review" /> {{ plural(withYou.length, 'decisão com você', 'decisões com você') }}
          </button>
          <span v-else class="tag">Nenhuma decisão pendente</span>
          <button v-if="blockers.length" type="button" class="counter amber" @click="showDecisions">
            <VIcon name="alert" /> {{ plural(blockers.length, 'bloqueio', 'bloqueios') }}
          </button>
          <span v-else class="tag ready">Sem bloqueios</span>
        </div>
      </div>
      <button v-if="review" type="button" class="frost row" @click="go(review.route)"><VIcon name="compare" /> Comparar versões</button>
      <button v-else type="button" class="frost row" @click="studio.askManager()"><VIcon name="chat" /> Falar com o Gestor</button>
    </section>

    <div class="mapHeading between">
      <h1 class="mapTitle">Fluxo de produção</h1>
      <div class="row mapTools">
        <select
          class="assetFilter"
          aria-label="Filtrar o mapa por peça"
          :value="filter ?? ''"
          @change="studio.setAssetFilter(($event.target as HTMLSelectElement).value || null)"
        >
          <option value="">Todas as peças</option>
          <option v-for="asset in studio.assets" :key="asset.id" :value="asset.id">{{ asset.name }}</option>
        </select>
        <div v-if="showGraph" class="zoomBar" role="group" aria-label="Zoom do mapa">
          <IconButton icon="minus" label="Reduzir o zoom do mapa" :reason="zoomIndex === 0 ? 'O zoom já está no mínimo.' : null" @click="setZoom(-1)" />
          <output aria-live="polite">{{ Math.round(map.zoom * 100) }}%</output>
          <IconButton icon="plus" label="Aumentar o zoom do mapa" :reason="zoomIndex === ZOOMS.length - 1 ? 'O zoom já está no máximo.' : null" @click="setZoom(1)" />
        </div>
        <VTabs v-model="map.tab" :items="TABS" label="Forma de ver o fluxo" />
      </div>
    </div>

    <section v-if="showGraph" class="network pipeline" aria-label="Mapa do fluxo de produção" tabindex="0">
      <div class="networkInner" :style="innerStyle">
        <svg class="wires" viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">
          <template v-for="{ edge, wire } in wires" :key="wire.key">
            <path :d="wire.d" :stroke="AGENTS[edge.to].color" :class="{ dashed: wire.dashed }" />
            <path v-if="edge.active" class="signal" :d="wire.d" :stroke="AGENTS[edge.to].color" />
          </template>
        </svg>
        <template v-for="{ edge, wire } in wires" :key="`label-${wire.key}`">
          <span v-if="wire.label" class="wireLabel" :class="{ live: edge.active }" :style="{ left: `${wire.label.x}%`, top: `${wire.label.y}%` }">{{ edge.label }}</span>
        </template>

        <button v-if="hub" type="button" class="hub" :class="{ sel: map.selected === 'gestor' }" :aria-pressed="map.selected === 'gestor'" :aria-label="nodeLabel(hub)" @click="select('gestor')">
          <ManagerLogo />
          <b>{{ hub.name }}</b>
          <small>{{ planner }}</small>
          <StatePill :label="hub.stateLabel" :tone="nodeTone(hub.state)" />
        </button>

        <button
          v-for="node in specialists"
          :key="node.id"
          type="button"
          class="node"
          :class="[`n-${node.id}`, { sel: map.selected === node.id }]"
          :aria-pressed="map.selected === node.id"
          :aria-label="nodeLabel(node)"
          @click="select(node.id)"
        >
          <div class="row nodeHead">
            <DeptMark :agent="node.id" />
            <div class="vgroup fill">
              <b>{{ node.role }}</b>
              <StatePill :label="node.stateLabel" :tone="nodeTone(node.state)" />
            </div>
            <VIcon name="next" class="nodeNext" />
          </div>
          <div class="nodeTask ellipsis">{{ node.activity }}</div>
          <div class="nodeFoot">
            <BotMark :agent="node.id" /> {{ node.name }}
            <small>{{ openItems(node) }} em aberto</small>
          </div>
        </button>
      </div>
    </section>

    <ul v-else class="directory" aria-label="Áreas do fluxo de produção">
      <li v-for="node in ordered" :key="node.id">
        <button type="button" class="deptRow" :class="{ sel: map.selected === node.id }" :aria-pressed="map.selected === node.id" :aria-label="nodeLabel(node)" @click="select(node.id)">
          <ManagerLogo v-if="node.id === 'gestor'" />
          <DeptMark v-else :agent="node.id" />
          <span class="vgroup fill">
            <b>{{ node.id === 'gestor' ? node.name : node.role }}</b>
            <small>{{ node.id === 'gestor' ? planner : node.name }} · {{ node.activity }}</small>
          </span>
          <StatePill :label="node.stateLabel" :tone="nodeTone(node.state)" />
          <VIcon name="next" />
        </button>
      </li>
    </ul>

    <section v-if="selected" class="panel nodeDetail" aria-live="polite" :aria-label="`Detalhes de ${selected.role}`">
      <div class="between wrapMobile">
        <div class="row">
          <ManagerLogo v-if="selected.id === 'gestor'" />
          <DeptMark v-else :agent="selected.id" />
          <div class="vgroup">
            <h2>{{ selected.id === 'gestor' ? selected.name : `${selected.role} · ${selected.name}` }}</h2>
            <StatePill :label="selected.stateLabel" :tone="nodeTone(selected.state)" />
          </div>
        </div>
        <div class="row">
          <RouterLink class="primary as-button" :to="areaRoute(studio.projectId ?? '', AGENTS[selected.id].area, filter)">
            {{ selected.id === 'gestor' ? 'Abrir conversa' : `Abrir ${selected.role}` }}
            <VIcon name="next" />
          </RouterLink>
          <IconButton icon="close" label="Fechar os detalhes" @click="map.selected = null" />
        </div>
      </div>
      <p>{{ selected.activity }}</p>
      <ul v-if="dependencies(selected.id).length" class="chips deps" aria-label="Dependências">
        <li v-for="line in dependencies(selected.id)" :key="line" class="tag">{{ line }}</li>
      </ul>
      <ul v-if="selected.items.length" class="items" aria-label="Peças nesta área">
        <li v-for="item in selected.items" :key="`${item.workId}-${item.assetId}`" class="item">
          <div class="between wrapMobile">
            <span class="vgroup fill">
              <b>{{ studio.assetById(item.assetId)?.name ?? 'Peça' }}</b>
              <small>{{ item.label }}</small>
            </span>
            <StatePill :label="NODE_STATE_LABEL[item.state]" :tone="nodeTone(item.state)" />
          </div>
          <p v-if="item.blockReason" class="info warn">Motivo: {{ item.blockReason }}</p>
          <div class="end">
            <template v-if="workOf(item)">
              <VButton
                v-for="action in workOf(item)!.actions"
                :key="action.label"
                :busy="busyAction === `${item.workId}:${action.label}`"
                :reason="actionReason(action)"
                @click="runAction(workOf(item)!, action)"
              >
                {{ action.label }}
              </VButton>
            </template>
            <VButton variant="primary" icon-end="next" :aria-label="`Abrir ${studio.assetById(item.assetId)?.name ?? 'peça'}: ${item.label}`" @click="go(item.route)">Abrir</VButton>
          </div>
        </li>
      </ul>
      <p v-else class="hint">Nenhuma peça nesta área agora.</p>
    </section>
    <p v-else class="hint">Selecione uma área para ver as peças, as dependências e o motivo de cada bloqueio.</p>

    <div class="splitMain">
      <div class="stack" style="gap: 28px">
        <section ref="decisionsEl" tabindex="-1" aria-labelledby="decisions-title">
          <div class="sectionTitle">
            <h2 id="decisions-title">
              Decisões com você <span class="count">{{ decisions.length }}</span>
            </h2>
          </div>
          <div v-if="!decisions.length" class="panel empty">Nenhuma decisão pendente. Quando uma peça precisar de você, ela aparece aqui.</div>
          <ul v-else class="stack" style="gap: 10px">
            <li v-for="decision in decisions" :key="decision.id">
              <button type="button" class="option" @click="go(decision.route)">
                <DeptMark :agent="decision.agent" />
                <span class="vgroup fill">
                  <b>{{ decision.title }}</b>
                  <small>
                    <template v-if="studio.assetById(decision.assetId)">{{ studio.assetById(decision.assetId)?.name }} · </template>{{ decision.detail }}
                  </small>
                </span>
                <VIcon name="next" />
              </button>
            </li>
          </ul>
        </section>

        <section aria-labelledby="assets-title">
          <div class="sectionTitle">
            <h2 id="assets-title">
              Peças <span class="count">{{ studio.filteredAssets.length }}</span>
            </h2>
            <VButton v-if="filter" icon="close" @click="studio.setAssetFilter(null)">Mostrar todas</VButton>
          </div>
          <div v-if="!studio.assets.length" class="panel empty">
            Este projeto ainda não tem peças. Peça uma peça nova ao Gestor ou importe uma cena do Blender na Modelagem 3D.
          </div>
          <article v-for="asset in studio.filteredAssets" :key="asset.id" class="deliverable">
            <div class="miniProp"><BlobImage :digest="asset.thumbDigest" :alt="`Miniatura de ${asset.name}`" :max-side="196" /></div>
            <div class="fill">
              <small>{{ ORIGIN_LABEL[asset.origin] }} · {{ currentVersion(asset.id) }}</small>
              <h3>{{ asset.name }}</h3>
              <p>{{ assetWork(asset.id) }}</p>
            </div>
            <div class="stack assetActs">
              <VButton icon="chat" :aria-label="`Pedir ao Gestor sobre ${asset.name}`" @click="studio.askManager({ assetId: asset.id })">Pedir ao Gestor</VButton>
              <RouterLink class="btn as-button" :to="{ name: 'biblioteca', params: { projectId: studio.projectId ?? '' }, query: { assetId: asset.id } }" :aria-label="`Versões de ${asset.name}`">
                <VIcon name="layers" /> Versões
              </RouterLink>
            </div>
          </article>
        </section>
      </div>

      <div class="stack" style="gap: 28px">
        <JobsPanel :asset-filter="filter" />

        <section aria-labelledby="activity-title">
          <div class="sectionTitle">
            <h2 id="activity-title">Atividade recente</h2>
            <RouterLink class="link" :to="areaRoute(studio.projectId ?? '', 'piloto')">Ver diário</RouterLink>
          </div>
          <div v-if="!journal.length" class="panel empty">Sem atividade registrada neste projeto.</div>
          <ul v-else class="list" aria-label="Últimos passos do diário">
            <li v-for="row in journal" :key="row.id" class="log row">
              <VIcon :name="row.errorCode ? 'alert' : 'check'" />
              <span class="fill">{{ row.step }} · {{ row.outcome }}</span>
              <time :datetime="row.createdAt">{{ formatTime(row.createdAt) }}</time>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mapTitle {
  font-size: 1.16rem;
  font-weight: 600;
  letter-spacing: -0.03em;
}
.mapTools {
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.assetFilter {
  width: auto;
  max-width: 230px;
  padding: 7px 32px 7px 11px;
  font-size: 0.84rem;
}
.projectName {
  justify-content: flex-start;
  gap: 10px;
}
.hub .state {
  margin-top: 4px;
}
.nodeDetail {
  margin-top: 14px;
}
.nodeDetail > p {
  margin-top: 12px;
}
.deps {
  margin-top: 10px;
}
.deps .tag {
  white-space: normal;
}
.items {
  margin-top: 14px;
}
.items .info {
  margin: 0;
}
.hint {
  padding-inline: 2px;
}
.deliverable + .deliverable {
  margin-top: 10px;
}
.deliverable {
  margin-top: 0;
}
.assetActs {
  gap: 7px;
}
.assetActs .btn {
  justify-content: flex-start;
  min-height: 33px;
  padding: 6px 11px;
  font-size: 0.84rem;
}
.option {
  text-align: left;
}
/* Com quatro colunas no fluxo, a seta do cartão dá lugar ao nome da área em telas médias. */
@media (max-width: 1400px) {
  .nodeNext {
    display: none;
  }
}
@media (max-width: 640px) {
  .assetFilter {
    max-width: 150px;
  }
  .assetActs {
    flex-direction: row;
    width: 100%;
  }
  .assetActs .btn {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
    justify-content: center;
  }
}
</style>
