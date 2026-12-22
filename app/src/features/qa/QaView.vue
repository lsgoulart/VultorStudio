<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AssetView, QaRunView } from '@/bridge/types';
import JobList from '@/features/modeling/JobList.vue';
import RetryDialog from '@/features/modeling/RetryDialog.vue';
import { REVISION_KIND_LABELS, isActiveJob, queryText, workJobs } from '@/features/modeling/production';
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
import { formatDateTime, formatDuration, shortHash, versionLabel } from '@/ui/format';
import { qaTone, revisionTone, workTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';
import { QA_MODE_LABELS, checkHeadline, failedChecks, formatCheckNumber, inconclusiveChecks, isTechnicalFailure, latestRun, pickQaRevision, qaHistory, revalidateGate, runSummary } from './report';

/**
 * Qualidade: o laudo que outro processo produziu para uma versão. A tela só mostra o que o núcleo gravou:
 * esperado, medido, limite e veredito de cada verificação. Falha técnica aparece separada de reprovação.
 */
const studio = useStudio();
const toasts = useToasts();
const route = useRoute();
const router = useRouter();

const projectId = computed(() => studio.projectId ?? '');
const vega = agentMeta('qa');

const askedRevision = computed(() => queryText(route.query.revisionId));
const askedWork = computed(() => queryText(route.query.workId));
const assetId = computed(() => {
  const param = route.params.assetId;
  if (typeof param === 'string' && param) return param;
  return studio.revisionById(askedRevision.value)?.assetId ?? studio.workById(askedWork.value)?.assetId ?? null;
});
const asset = computed(() => studio.assetById(assetId.value));
const revision = computed(() => (asset.value ? pickQaRevision(studio.snapshot, asset.value.id, { revisionId: askedRevision.value, workId: askedWork.value }) : null));
const work = computed(() => studio.workById(revision.value?.workId));
const version = computed(() => (revision.value ? versionLabel(revision.value.version) : ''));

const history = computed(() => qaHistory(studio.snapshot, revision.value));
const newest = computed(() => latestRun(studio.snapshot, revision.value));
/** Laudo exibido: o escolhido no histórico (`?run=`), se for desta versão; senão, o mais recente. */
const run = computed<QaRunView | null>(() => {
  const asked = queryText(route.query.run);
  return history.value.find((entry) => entry.run.id === asked && entry.revision.id === revision.value?.id)?.run ?? newest.value;
});
const technical = computed(() => isTechnicalFailure(run.value));
const failed = computed(() => failedChecks(run.value));
const inconclusive = computed(() => inconclusiveChecks(run.value));

/** Etapas de QA em andamento no trabalho desta versão. */
const qaJobs = computed(() => (work.value ? workJobs(studio.snapshot, work.value).filter((job) => (job.kind === 'qa_scale' || job.kind === 'qa_create') && isActiveJob(job)) : []));
const isCurrentAttempt = computed(() => !!work.value && work.value.currentRevisionId === revision.value?.id);

// ───────────────────────── Ações ─────────────────────────

const gate = computed(() => (revision.value ? revalidateGate(revision.value, qaJobs.value.length > 0) : { enabled: false, reason: null }));
const revalidate = useAction(async () => {
  if (!revision.value) return;
  try {
    await studio.run('run_qa', { revisionId: revision.value.id });
    toasts.info('Verificação na fila.', 'A mesma candidata será medida de novo, em outro processo.');
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  }
});

/** "Corrigir e revalidar" existe quando o núcleo devolve a ação no trabalho da tentativa atual. */
const retryAction = computed(() => (isCurrentAttempt.value ? (work.value?.actions.find((action) => action.command === 'retry_work') ?? null) : null));
const retryBlocked = computed(() => {
  if (!isCurrentAttempt.value || retryAction.value || work.value?.state !== 'qa_failed') return null;
  return 'As correções automáticas deste pedido já foram usadas. Rejeite esta tentativa no comparador ou faça um novo pedido ao Gestor.';
});
const retryOpen = ref(false);

function onRetried(result: { workId: string; revisionId: string | null }) {
  if (!asset.value) return;
  toasts.info('Nova tentativa na fila.', 'Ela é recalculada da base, não da candidata anterior.');
  void router.push(routeFor(projectId.value, { area: 'qualidade', assetId: asset.value.id, workId: result.workId, ...(result.revisionId ? { revisionId: result.revisionId } : {}) }));
}

const compareRoute = computed(() => {
  const item = revision.value;
  return item ? routeFor(projectId.value, { area: 'comparador', assetId: item.assetId, revisionId: item.id, ...(item.workId ? { workId: item.workId } : {}) }) : null;
});
const modelingRoute = computed(() => {
  const item = revision.value;
  if (!asset.value) return null;
  return routeFor(projectId.value, { area: 'modelagem', assetId: asset.value.id, ...(item?.workId ? { workId: item.workId } : {}) });
});

function showRun(entry: { run: QaRunView; revision: { id: string } }) {
  void router.replace({ query: { ...route.query, revisionId: entry.revision.id, run: entry.run.id } });
}

/** Frase de fechamento do laudo, sempre em texto. */
const closing = computed(() => {
  const item = run.value;
  if (!item || technical.value) return null;
  if (item.verdict === 'pass') return 'O arquivo original fica preservado. A aprovação vale só para esta versão e é sempre sua, no comparador.';
  if (item.verdict === 'fail') return 'A aprovação desta versão fica bloqueada. A candidata reprovada continua disponível no comparador para você inspecionar antes de corrigir.';
  return 'Uma verificação obrigatória inconclusiva bloqueia a aprovação. Revalide a candidata.';
});

// ───────────────────────── Lista de peças ─────────────────────────

const filterAsset = computed(() => studio.assetById(studio.ui.assetFilter));
/** Cada peça com a versão que a tela abriria e o laudo mais recente dela. */
const tiles = computed(() =>
  studio.filteredAssets.map((item: AssetView) => {
    const picked = pickQaRevision(studio.snapshot, item.id);
    return { item, version: picked ? versionLabel(picked.version) : null, run: latestRun(studio.snapshot, picked) };
  }),
);
</script>

<template>
  <div class="sectionBar">
    <RouterLink class="link as-button row" :to="areaRoute(projectId, 'mapa')"><VIcon name="network" />Mapa do estúdio</RouterLink>
    <template v-if="asset">
      <span aria-hidden="true">·</span>
      <RouterLink class="link as-button" :to="areaRoute(projectId, 'qualidade')">Todas as peças</RouterLink>
      <StatePill v-if="run" :label="`Laudo: ${run.verdictLabel}`" :tone="qaTone(run.verdict)" />
      <StatePill v-else label="Sem laudo" tone="neutral" />
    </template>
  </div>
  <div class="row areaTitle">
    <DeptMark agent="qa" />
    <div class="fill">
      <h1>Qualidade</h1>
      <small>{{ vega.name }} · {{ vega.role }}. Outro processo reabre os arquivos e mede tudo de novo.</small>
    </div>
  </div>

  <!-- Sem peça escolhida: lista do projeto. -->
  <template v-if="!assetId">
    <div v-if="filterAsset" class="info row filterNote">
      <span class="fill">Mostrando só {{ filterAsset.name }}.</span>
      <VButton variant="link" @click="studio.setAssetFilter(null)">Mostrar todas as peças</VButton>
    </div>
    <EmptyState
      v-if="!studio.assets.length"
      icon="review"
      title="Nenhuma peça para verificar"
      text="Os laudos aparecem aqui quando a Modelagem entrega uma candidata. Peça um ajuste ou uma peça nova ao Gestor, ou importe uma cena do Blender na Modelagem."
    >
      <RouterLink class="btn as-button" :to="areaRoute(projectId, 'modelagem')">Abrir a Modelagem</RouterLink>
      <VButton variant="primary" icon="chat" @click="studio.askManager()">Falar com o Gestor</VButton>
    </EmptyState>
    <ul v-else class="tiles" aria-label="Peças do projeto">
      <li v-for="{ item, version: tileVersion, run: tileRun } in tiles" :key="item.id" class="panel assetTile">
        <div class="row tileHead">
          <div class="miniProp"><BlobImage :digest="item.thumbDigest" :alt="`Miniatura de ${item.name}`" :max-side="196" /></div>
          <div class="vgroup fill">
            <b>{{ item.name }}</b>
            <template v-if="tileVersion">
              <small>Versão {{ tileVersion }}</small>
              <StatePill v-if="tileRun" :label="`Laudo: ${tileRun.verdictLabel}`" :tone="qaTone(tileRun.verdict)" />
              <StatePill v-else label="Sem laudo" tone="neutral" />
            </template>
            <small v-else>Sem versão registrada</small>
          </div>
        </div>
        <RouterLink class="btn as-button" :to="areaRoute(projectId, 'qualidade', item.id)" :aria-label="`Abrir o laudo de ${item.name}`"><VIcon name="review" />Abrir o laudo</RouterLink>
      </li>
    </ul>
  </template>

  <EmptyState v-else-if="!asset" icon="alert" title="Peça não encontrada" text="Esta peça não existe neste projeto. Ela pode ser de outro projeto ou o endereço está incompleto.">
    <RouterLink class="btn as-button" :to="areaRoute(projectId, 'qualidade')">Ver as peças do projeto</RouterLink>
  </EmptyState>

  <div v-else class="workspace">
    <div class="stack">
      <section class="panel" aria-labelledby="qa-report">
        <div class="between">
          <h2 id="qa-report">{{ asset.name }}<template v-if="revision"> · {{ version }}</template></h2>
          <span v-if="run" class="tag" :class="{ wait: !run || run.id !== newest?.id }">{{ run.id === newest?.id ? 'Laudo mais recente' : 'Laudo anterior' }} · tentativa {{ run.attempt }} de QA</span>
        </div>

        <p v-if="!revision" class="muted">Esta peça ainda não tem versão registrada. O laudo aparece quando a Modelagem entregar uma candidata.</p>

        <template v-else>
          <p class="sub">
            {{ REVISION_KIND_LABELS[revision.kind] }} · tentativa {{ revision.attempt }} ·
            <StatePill :label="revision.stateLabel" :tone="revisionTone(revision.state)" />
          </p>
          <p v-if="work && !isCurrentAttempt" class="info warn" role="status">
            Esta não é a tentativa mais recente deste trabalho.
            <RouterLink class="link" :to="routeFor(projectId, { area: 'qualidade', assetId: asset.id, workId: work.id })">Ver a tentativa atual</RouterLink>
          </p>

          <div v-if="qaJobs.length" class="running">
            <h3>Verificação em andamento</h3>
            <JobList :jobs="qaJobs" label="Etapas de verificação em andamento" />
          </div>

          <p v-if="!run" class="info" role="status">
            {{ revision.kind === 'baseline' ? 'A versão inicial é a cópia do arquivo importado. Ela não passa pelo QA.' : 'Esta versão ainda não tem laudo de QA.' }}
          </p>

          <template v-else>
            <p class="verdict" role="status">
              <StatePill :label="run.verdictLabel" :tone="qaTone(run.verdict)" />
              <span>{{ runSummary(run) }}</span>
            </p>

            <!-- Falha técnica: separada de reprovação. Nada foi medido. -->
            <div v-if="technical" class="info warn technical" role="alert">
              <b>Falha técnica, não reprovação.</b> O validador não chegou a avaliar esta candidata e nenhuma verificação foi medida.
              <template v-if="run.error"> {{ run.error.message }} {{ run.error.action }}</template>
            </div>

            <ul v-if="failed.length" class="highlights" aria-label="Verificações reprovadas">
              <li v-for="(check, index) in failed" :key="`${check.ruleId}-${index}`" class="info bad">
                <b><VIcon name="alert" />{{ checkHeadline(check) }}</b>
                <span>{{ check.mandatory ? 'Verificação obrigatória: bloqueia a aprovação.' : 'Verificação opcional.' }} {{ check.action }}</span>
              </li>
            </ul>
            <ul v-if="inconclusive.length" class="highlights" aria-label="Verificações inconclusivas">
              <li v-for="(check, index) in inconclusive" :key="`${check.ruleId}-${index}`" class="info warn">
                <b><VIcon name="clock" />{{ check.label }}: inconclusiva</b>
                <span>{{ check.mandatory ? 'Verificação obrigatória sem resultado: bloqueia a aprovação.' : 'Verificação opcional sem resultado.' }} {{ check.action }}</span>
              </li>
            </ul>

            <div v-if="run.checks.length" class="tableWrap" tabindex="0" role="region" :aria-label="`Verificações do laudo de ${asset.name} ${version}`">
              <table class="data checks">
                <caption>
                  Cada verificação com o valor esperado, o valor medido por outro processo, o limite aceito, a evidência e a ação recomendada.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Verificação</th>
                    <th scope="col">Esperado</th>
                    <th scope="col">Medido</th>
                    <th scope="col">Limite</th>
                    <th scope="col">Unidade</th>
                    <th scope="col">Veredito</th>
                  </tr>
                </thead>
                <!-- Um grupo por verificação: a linha dos números e, abaixo, evidência e ação recomendada. -->
                <tbody v-for="(check, index) in run.checks" :key="`${check.ruleId}-${index}`" :class="{ failed: check.verdict === 'fail' }">
                  <tr class="main">
                    <th scope="rowgroup">
                      {{ check.label }}
                      <small>{{ check.mandatory ? 'obrigatória' : 'opcional' }}</small>
                    </th>
                    <td class="num">{{ formatCheckNumber(check.expected, check.unit) }}</td>
                    <td class="num">
                      <b>{{ formatCheckNumber(check.measured, check.unit) }}</b>
                    </td>
                    <td class="num">{{ formatCheckNumber(check.limit, check.unit) }}</td>
                    <td>{{ check.unit || '—' }}</td>
                    <td><StatePill :label="check.verdictLabel" :tone="qaTone(check.verdict)" /></td>
                  </tr>
                  <tr class="extra">
                    <td colspan="6">
                      <dl>
                        <div>
                          <dt>Evidência</dt>
                          <dd>{{ check.evidence || '—' }}</dd>
                        </div>
                        <div>
                          <dt>Ação recomendada</dt>
                          <dd>{{ check.action || 'Nenhuma' }}</dd>
                        </div>
                      </dl>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <ul v-if="run.notes.length" class="runNotes" aria-label="Notas do laudo">
              <li v-for="note in run.notes" :key="note">{{ note }}</li>
            </ul>
            <p v-if="closing" class="info">{{ closing }}</p>
          </template>

          <div class="end">
            <VButton icon="refresh" :busy="revalidate.busy.value" :reason="gate.reason" @click="revalidate.run()">Revalidar</VButton>
            <VButton v-if="retryAction" icon="play" @click="retryOpen = true">{{ retryAction.label }}</VButton>
            <VButton v-else-if="retryBlocked" icon="play" :reason="retryBlocked">Corrigir e revalidar</VButton>
            <RouterLink v-if="compareRoute" class="primary as-button" :to="compareRoute"><VIcon name="compare" />Ver no comparador</RouterLink>
          </div>
        </template>
      </section>

      <section v-if="run && revision" class="panel" aria-labelledby="qa-files">
        <h2 id="qa-files">Arquivos e ambiente</h2>
        <dl class="kv">
          <dt>Modo</dt>
          <dd>{{ QA_MODE_LABELS[run.mode] }}</dd>
          <dt>Blender</dt>
          <dd>{{ run.blender ?? 'Versão não informada' }}</dd>
          <dt>Candidata</dt>
          <dd class="hashText" :title="run.candidateHash">{{ shortHash(run.candidateHash) }}</dd>
          <dt>Regras</dt>
          <dd class="hashText" :title="run.rulesHash">{{ shortHash(run.rulesHash) }}</dd>
          <dt>Fonte .blend</dt>
          <dd class="hashText" :title="revision.blendDigest ?? undefined">{{ shortHash(revision.blendDigest) }}</dd>
          <dt>GLB</dt>
          <dd class="hashText" :title="revision.glbDigest ?? undefined">{{ shortHash(revision.glbDigest) }}</dd>
          <dt>Duração</dt>
          <dd>{{ formatDuration(run.durationMs) }}</dd>
          <dt>Medido em</dt>
          <dd>{{ formatDateTime(run.createdAt) }}</dd>
        </dl>
      </section>

      <section class="panel" aria-labelledby="qa-history">
        <h2 id="qa-history">Histórico de tentativas de QA</h2>
        <p v-if="!history.length" class="muted">Nenhuma verificação registrada para esta versão.</p>
        <ol v-else class="historyList" aria-label="Tentativas de QA deste trabalho, da mais recente para a mais antiga">
          <li v-for="entry in history" :key="entry.run.id" class="testLine" :class="{ fail: entry.run.verdict !== 'pass' }">
            <VIcon :name="entry.run.verdict === 'pass' ? 'check' : entry.run.verdict === 'error' ? 'alert' : 'flag'" />
            <span class="vgroup fill">
              <b>{{ versionLabel(entry.revision.version) }} · tentativa {{ entry.run.attempt }} de QA · {{ entry.run.verdictLabel }}</b>
              <small>{{ formatDateTime(entry.run.createdAt) }}<template v-if="entry.revision.note"> · {{ entry.revision.note }}</template></small>
            </span>
            <span v-if="entry.run.id === run?.id" class="tag ready">Em exibição</span>
            <VButton v-else :aria-label="`Ver o laudo de ${versionLabel(entry.revision.version)}, tentativa ${entry.run.attempt} de QA`" @click="showRun(entry)">Ver laudo</VButton>
          </li>
        </ol>
      </section>
    </div>

    <section class="panel workSide" aria-labelledby="qa-side">
      <h2 id="qa-side">Especialista</h2>
      <div class="row agent">
        <BotMark agent="qa" />
        <span class="vgroup">
          <b>{{ vega.name }}</b>
          <small>{{ vega.role }}</small>
        </span>
      </div>
      <VButton icon="at" @click="studio.askManager({ assetId: asset.id, text: '@QA ' })">Levar ao Gestor</VButton>

      <h3 class="spaced">Trabalho desta versão</h3>
      <div v-if="work" class="item">
        <b>{{ work.title }}</b>
        <StatePill :label="work.stateLabel" :tone="workTone(work.state)" />
        <small>Tentativa {{ work.attempts }} · correções restantes: {{ work.correctionsLeft }} de {{ work.corrections + work.correctionsLeft }}</small>
        <small v-if="work.blockReason">{{ work.blockReason }}</small>
      </div>
      <small v-else>Esta versão não veio de um trabalho do estúdio.</small>

      <h3 class="spaced">Dependências</h3>
      <RouterLink v-if="modelingRoute" class="option as-button row" :to="modelingRoute"><DeptMark agent="modelagem" /><span class="vgroup"><b>Modelagem 3D</b><small>Trabalhos e versões desta peça</small></span></RouterLink>
      <RouterLink v-if="compareRoute" class="option as-button row" :to="compareRoute"><VIcon name="compare" /><span class="vgroup"><b>Comparador</b><small>Referência e candidata, lado a lado</small></span></RouterLink>
    </section>

    <RetryDialog v-if="work && retryAction" v-model:open="retryOpen" :work="work" :label="retryAction.label" @done="onRetried" />
  </div>
</template>

<style scoped>
.filterNote {
  margin-top: 0;
}
.assetTile .tileHead {
  gap: 14px;
  align-items: center;
}
.assetTile .miniProp {
  width: 74px;
  height: 74px;
}
.sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 0.86rem;
  color: var(--muted);
}
.verdict {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  font-size: 0.95rem;
  color: #e2e2ed;
}
.running h3 {
  font-size: 0.92rem;
  margin: 14px 0 8px;
}
.highlights {
  display: grid;
  gap: 8px;
  margin: 12px 0;
}
.highlights .info {
  margin: 0;
  display: grid;
  gap: 6px;
}
.highlights b {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 0.95rem;
}
.highlights svg {
  width: 17px;
  height: 17px;
  flex: none;
  margin-top: 2px;
}
.technical {
  margin: 12px 0;
}
.tableWrap {
  margin-top: 12px;
}
.checks {
  min-width: 520px;
}
/* Em tela estreita a tabela rola dentro da moldura; evidência e ação ficam sempre na parte visível. */
.tableWrap {
  container-type: inline-size;
}
.checks .extra dl {
  position: sticky;
  left: 12px;
  width: calc(100cqw - 24px);
  max-width: 100%;
}
.checks tbody th {
  color: #e2e2ed;
  font-size: inherit;
  font-weight: 500;
  white-space: normal;
  min-width: 150px;
  vertical-align: top;
}
.checks tbody th small {
  display: block;
  font-weight: 400;
}
.checks .main > * {
  border-bottom: 0;
  padding-bottom: 4px;
}
.checks tbody + tbody .main > * {
  border-top: 1px solid #ffffff14;
}
.checks .extra td {
  padding-top: 0;
  border-bottom: 0;
}
.checks .extra dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 18px;
  font-size: 0.82rem;
}
.checks .extra dt {
  color: var(--muted);
  font-size: 0.76rem;
}
.checks .extra dd {
  color: #c9cad6;
}
.checks .num {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.checks tbody.failed > tr > * {
  background: #ff958e0f;
}
@media (max-width: 640px) {
  .checks .extra dl {
    grid-template-columns: minmax(0, 1fr);
  }
}
.runNotes {
  list-style: disc;
  padding-left: 18px;
  margin-top: 12px;
  font-size: 0.86rem;
  color: var(--muted);
}
.historyList .testLine {
  align-items: flex-start;
}
.historyList .testLine:last-child {
  border-bottom: 0;
}
.historyList .testLine small {
  margin-left: 0;
  color: var(--muted);
}
.historyList svg {
  flex: none;
  margin-top: 2px;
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
