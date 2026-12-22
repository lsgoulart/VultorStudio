<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { bridge } from '@/bridge';
import type { PilotRun } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { formatClock, formatDateTime, formatDuration, formatNumber, formatPercent } from '@/ui/format';
import { useAction } from '@/ui/useAction';

/**
 * Piloto de eficácia e diário do projeto. O cronômetro mede só a atenção ativa (iniciar, pausar, retomar);
 * pares, redução por par e mediana são calculados pelo núcleo e apenas exibidos aqui.
 */
const studio = useStudio();
const toasts = useToasts();

interface Stopwatch {
  state: 'idle' | 'running' | 'paused' | 'done';
  activeMs: number;
  resumedAt: number | null;
  startedAt: number | null;
  stoppedAt: number | null;
}

/** O cronômetro vive no estado de tela do projeto: continua contando se o diretor navegar para outra área. */
if (!studio.ui.area.pilot) studio.ui.area.pilot = { state: 'idle', activeMs: 0, resumedAt: null, startedAt: null, stoppedAt: null } satisfies Stopwatch;
const watchState = computed(() => studio.ui.area.pilot as Stopwatch);
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

const activeSeconds = computed(() => {
  const w = watchState.value;
  return Math.floor((w.activeMs + (w.state === 'running' && w.resumedAt ? now.value - w.resumedAt : 0)) / 1000);
});
const elapsedSeconds = computed(() => {
  const w = watchState.value;
  return w.startedAt ? Math.floor(((w.stoppedAt ?? now.value) - w.startedAt) / 1000) : 0;
});
const MODE_LABEL: Record<PilotRun['mode'], string> = { direto: 'Direto', estudio: 'Estúdio' };
const WATCH_LABEL: Record<Stopwatch['state'], string> = { idle: 'Parado', running: 'Contando atenção ativa', paused: 'Pausado (a espera conta só no tempo total)', done: 'Encerrado' };

function startWatch() {
  const at = Date.now();
  Object.assign(watchState.value, { state: 'running', activeMs: 0, resumedAt: at, startedAt: at, stoppedAt: null });
  now.value = at;
}
function pauseWatch() {
  const w = watchState.value;
  const at = Date.now();
  if (w.state !== 'running' || !w.resumedAt) return;
  Object.assign(w, { state: 'paused', activeMs: w.activeMs + (at - w.resumedAt), resumedAt: null });
  now.value = at;
}
function resumeWatch() {
  const at = Date.now();
  Object.assign(watchState.value, { state: 'running', resumedAt: at });
  now.value = at;
}
function finishWatch() {
  pauseWatch();
  const at = Date.now();
  Object.assign(watchState.value, { state: 'done', stoppedAt: at });
  now.value = at;
  form.activeSeconds = activeSeconds.value;
  form.elapsedSeconds = elapsedSeconds.value;
}
function resetWatch() {
  Object.assign(watchState.value, { state: 'idle', activeMs: 0, resumedAt: null, startedAt: null, stoppedAt: null });
}

onMounted(() => {
  ticker = setInterval(() => {
    if (watchState.value.state === 'running' || watchState.value.state === 'paused') now.value = Date.now();
  }, 250);
});
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker);
});

// ───── Sessões ─────
type Num = number | '';
function blank() {
  return {
    id: null as string | null,
    pairId: '',
    mode: 'estudio' as PilotRun['mode'],
    order: 'A/B',
    sourceHash: '',
    briefId: '',
    model: '',
    toolVersion: '',
    attempts: 1 as Num,
    activeSeconds: '' as Num,
    elapsedSeconds: '' as Num,
    costValue: '' as Num,
    costUnit: '',
    qa: '',
    creativeVerdict: '',
    originalUnchanged: '' as '' | 'sim' | 'nao',
    notes: '',
    synthetic: false,
  };
}
const form = reactive(blank());
const removing = ref<PilotRun | null>(null);
const showAllJournal = ref(false);
const exported = reactive<{ pilot: string; journal: string }>({ pilot: '', journal: '' });

const pilot = computed(() => studio.snapshot?.pilot ?? null);
const runs = computed(() => [...(pilot.value?.runs ?? [])].sort((a, b) => a.pairId.localeCompare(b.pairId, 'pt-BR', { numeric: true }) || a.mode.localeCompare(b.mode)));
const anySynthetic = computed(() => (pilot.value?.runs ?? []).some((run) => run.synthetic));
const journal = computed(() => [...(studio.snapshot?.journal ?? [])].sort((a, b) => b.id - a.id));
const journalRows = computed(() => (showAllJournal.value ? journal.value : journal.value.slice(0, 30)));

const num = (value: Num): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const formReason = computed(() => (form.pairId.trim() ? null : 'Informe o par desta sessão.'));

const save = useAction(async () => {
  await studio.run(
    'save_pilot_run',
    {
      run: {
        id: form.id,
        pairId: form.pairId.trim(),
        mode: form.mode,
        order: form.order,
        sourceHash: form.sourceHash.trim(),
        briefId: form.briefId.trim(),
        model: form.model.trim(),
        toolVersion: form.toolVersion.trim(),
        attempts: num(form.attempts) ?? 0,
        activeSeconds: num(form.activeSeconds),
        elapsedSeconds: num(form.elapsedSeconds),
        // Custo desconhecido fica em branco, nunca zero.
        costValue: num(form.costValue),
        costUnit: form.costUnit.trim(),
        qa: form.qa,
        creativeVerdict: form.creativeVerdict,
        originalUnchanged: form.originalUnchanged === '' ? null : form.originalUnchanged === 'sim',
        notes: form.notes.trim(),
        synthetic: form.synthetic,
      },
    },
    { silent: true },
  );
  await studio.refresh();
  toasts.info(form.id ? 'Sessão do piloto atualizada.' : 'Sessão do piloto registrada.');
  Object.assign(form, blank());
});

function edit(run: PilotRun) {
  save.error.value = null;
  Object.assign(form, {
    ...run,
    attempts: run.attempts,
    activeSeconds: run.activeSeconds ?? '',
    elapsedSeconds: run.elapsedSeconds ?? '',
    costValue: run.costValue ?? '',
    originalUnchanged: run.originalUnchanged === null ? '' : run.originalUnchanged ? 'sim' : 'nao',
  });
  document.getElementById('pilot-form')?.scrollIntoView({ block: 'start' });
  document.getElementById('pilot-pair')?.focus({ preventScroll: true });
}

function cancelEdit() {
  save.error.value = null;
  Object.assign(form, blank());
}

function askRemove(run: PilotRun) {
  remove.error.value = null;
  removing.value = run;
}

const remove = useAction(async () => {
  const run = removing.value;
  if (!run) return;
  await studio.run('delete_pilot_run', { runId: run.id }, { silent: true });
  await studio.refresh();
  if (form.id === run.id) Object.assign(form, blank());
  removing.value = null;
  toasts.info('Sessão do piloto excluída.');
});

const exportBusy = ref<string | null>(null);
async function exportCsv(kind: 'pilot' | 'journal', choose: boolean) {
  if (exportBusy.value) return;
  exportBusy.value = `${kind}:${choose}`;
  try {
    let selectionToken: string | null = null;
    if (choose) {
      const selection = await bridge.pick('csv_dir');
      if (!selection) return;
      selectionToken = selection.token;
    }
    const result = await studio.run(kind === 'pilot' ? 'export_pilot_csv' : 'export_journal_csv', { selectionToken });
    exported[kind] = `CSV salvo em ${result.destLabel} · ${result.rows} linha(s).`;
  } catch {
    // Aviso com mensagem e ação já mostrado pelo store.
    exported[kind] = '';
  } finally {
    exportBusy.value = null;
  }
}

function seconds(value: number | null): string {
  return value === null ? '—' : `${formatClock(value)} (${value} s)`;
}
function yesNo(value: boolean | null): string {
  return value === null ? 'Não conferido' : value ? 'Sim' : 'Não';
}
</script>

<template>
  <div v-if="pilot">
    <div class="title">
      <h1>Piloto e diário</h1>
      <p>Compare o fluxo direto com o estúdio em pares de sessões e acompanhe cada passo executado neste projeto.</p>
    </div>

    <div class="splitMain">
      <section class="panel" aria-labelledby="watch-title">
        <h2 id="watch-title">Cronômetro de atenção</h2>
        <p>Conte só o tempo em que você está de fato trabalhando no pedido. Pause enquanto espera um render: a espera entra apenas no tempo total.</p>
        <div class="row watchRow">
          <div class="vgroup">
            <span class="stopwatch" role="timer" aria-label="Tempo de atenção ativa">{{ formatClock(activeSeconds) }}</span>
            <small role="status">{{ WATCH_LABEL[watchState.state] }} · tempo total {{ formatClock(elapsedSeconds) }}</small>
          </div>
          <div class="end fill">
            <VButton v-if="watchState.state === 'idle' || watchState.state === 'done'" variant="primary" icon="play" @click="startWatch">Iniciar</VButton>
            <VButton v-if="watchState.state === 'running'" icon="pause" @click="pauseWatch">Pausar</VButton>
            <VButton v-if="watchState.state === 'paused'" variant="primary" icon="play" @click="resumeWatch">Retomar</VButton>
            <VButton v-if="watchState.state === 'running' || watchState.state === 'paused'" icon="stop" @click="finishWatch">Encerrar e preencher a sessão</VButton>
            <VButton v-if="watchState.state !== 'idle'" icon="undo" @click="resetWatch">Zerar</VButton>
          </div>
        </div>
      </section>

      <section class="panel" aria-labelledby="result-title">
        <h2 id="result-title">Resultado dos pares</h2>
        <p class="median">
          Mediana da redução:
          <b>{{ pilot.medianReductionPct === null ? 'sem pares válidos' : formatPercent(pilot.medianReductionPct, 1) }}</b>
        </p>
        <p v-if="pilot.note" class="note">{{ pilot.note }}</p>
        <p v-if="anySynthetic" class="info warn" role="note">Há sessões sintéticas (teste). Dados sintéticos não sustentam nenhuma conclusão de eficácia.</p>
        <small>A redução de cada par usa o tempo ativo: 100 × (direto − estúdio) ÷ direto. O resumo usa a mediana, nunca a média.</small>
      </section>
    </div>

    <section aria-labelledby="pairs-title" class="block">
      <div class="sectionTitle">
        <h2 id="pairs-title">Pares</h2>
      </div>
      <div v-if="!pilot.pairs.length" class="panel empty">Nenhum par ainda. Registre uma sessão no modo direto e outra no modo estúdio com o mesmo identificador de par.</div>
      <div v-else class="tableWrap" tabindex="0" role="region" aria-label="Tabela de pares do piloto">
        <table class="data">
          <thead>
            <tr>
              <th scope="col">Par</th>
              <th scope="col">Direto (ativo)</th>
              <th scope="col">Estúdio (ativo)</th>
              <th scope="col">Redução</th>
              <th scope="col">Situação</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="pair in pilot.pairs" :key="pair.pairId">
              <td>{{ pair.pairId }}</td>
              <td>{{ seconds(pair.directSeconds) }}</td>
              <td>{{ seconds(pair.studioSeconds) }}</td>
              <td>{{ pair.reductionPct === null ? '—' : formatPercent(pair.reductionPct, 1) }}</td>
              <td>
                <span v-if="pair.valid" class="tag ready">Válido</span>
                <template v-else><span class="tag bad">Inválido</span> {{ pair.reason }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section aria-labelledby="runs-title" class="block">
      <div class="sectionTitle wrapMobile">
        <h2 id="runs-title">
          Sessões <span class="count">{{ runs.length }}</span>
        </h2>
        <div class="end">
          <VButton icon="download" :busy="exportBusy === 'pilot:false'" :disabled="exportBusy !== null" @click="exportCsv('pilot', false)">Exportar CSV do piloto</VButton>
          <VButton icon="folder" :busy="exportBusy === 'pilot:true'" :disabled="exportBusy !== null" aria-label="Exportar CSV do piloto em outra pasta" @click="exportCsv('pilot', true)">Escolher pasta</VButton>
        </div>
      </div>
      <p v-if="exported.pilot" class="info good" role="status">{{ exported.pilot }}</p>
      <div v-if="!runs.length" class="panel empty">Nenhuma sessão registrada neste projeto.</div>
      <ul v-else class="list" aria-label="Sessões do piloto">
        <li v-for="run in runs" :key="run.id" class="session">
          <div class="between sessionHead">
            <div class="row sessionName">
              <b>Par {{ run.pairId }} · {{ MODE_LABEL[run.mode] }}</b>
              <span v-if="run.synthetic" class="tag test">Sintética (teste)</span>
            </div>
            <div class="acts">
              <VButton icon="edit" :aria-label="`Editar a sessão ${MODE_LABEL[run.mode]} do par ${run.pairId}`" @click="edit(run)">Editar</VButton>
              <VButton icon="trash" danger :aria-label="`Excluir a sessão ${MODE_LABEL[run.mode]} do par ${run.pairId}`" @click="askRemove(run)">Excluir</VButton>
            </div>
          </div>
          <dl class="facts">
            <div>
              <dt>Tempo ativo</dt>
              <dd>{{ seconds(run.activeSeconds) }}</dd>
            </div>
            <div>
              <dt>Tempo total</dt>
              <dd>{{ seconds(run.elapsedSeconds) }}</dd>
            </div>
            <div>
              <dt>Tentativas</dt>
              <dd>{{ run.attempts }}</dd>
            </div>
            <div>
              <dt>Ordem</dt>
              <dd>{{ run.order || '—' }}</dd>
            </div>
            <div>
              <dt>QA</dt>
              <dd>{{ run.qa || '—' }}</dd>
            </div>
            <div>
              <dt>Avaliação criativa</dt>
              <dd>{{ run.creativeVerdict || '—' }}</dd>
            </div>
            <div>
              <dt>Original intacto</dt>
              <dd>{{ yesNo(run.originalUnchanged) }}</dd>
            </div>
            <div>
              <dt>Custo</dt>
              <dd>{{ run.costValue === null ? 'desconhecido' : `${formatNumber(run.costValue, 2)} ${run.costUnit}` }}</dd>
            </div>
          </dl>
          <p v-if="run.notes">{{ run.notes }}</p>
        </li>
      </ul>
    </section>

    <section class="panel block" aria-labelledby="form-title">
      <h2 id="form-title">{{ form.id ? 'Editar sessão' : 'Registrar sessão' }}</h2>
      <form id="pilot-form" @submit.prevent="save.run()">
        <div class="fieldGrid">
          <label class="field">
            Par
            <input id="pilot-pair" v-model="form.pairId" type="text" maxlength="40" autocomplete="off" placeholder="Por exemplo: 1" />
            <small>O mesmo identificador nas duas sessões do par.</small>
          </label>
          <label class="field">
            Modo
            <select v-model="form.mode">
              <option value="direto">Direto (fluxo atual)</option>
              <option value="estudio">Estúdio (com o Gestor)</option>
            </select>
          </label>
          <label class="field">
            Ordem
            <select v-model="form.order">
              <option value="A/B">A/B</option>
              <option value="B/A">B/A</option>
            </select>
          </label>
          <label class="field">
            Tentativas
            <input v-model.number="form.attempts" type="number" min="0" step="1" inputmode="numeric" />
          </label>
          <label class="field">
            Tempo ativo (s)
            <input v-model.number="form.activeSeconds" type="number" min="0" step="1" inputmode="numeric" />
          </label>
          <label class="field">
            Tempo total (s)
            <input v-model.number="form.elapsedSeconds" type="number" min="0" step="1" inputmode="numeric" />
          </label>
          <label class="field">
            Identificador do pedido
            <input v-model="form.briefId" type="text" maxlength="80" autocomplete="off" />
          </label>
          <label class="field">
            Hash do arquivo de origem
            <input v-model="form.sourceHash" type="text" maxlength="80" autocomplete="off" spellcheck="false" />
          </label>
          <label class="field">
            Modelo
            <input v-model="form.model" type="text" maxlength="80" autocomplete="off" />
          </label>
          <label class="field">
            Versão das ferramentas
            <input v-model="form.toolVersion" type="text" maxlength="80" autocomplete="off" />
          </label>
          <label class="field">
            QA
            <select v-model="form.qa">
              <option value="">Não informado</option>
              <option value="aprovado">Aprovado</option>
              <option value="reprovado">Reprovado</option>
              <option value="falha técnica">Falha técnica</option>
              <option value="não executado">Não executado</option>
            </select>
          </label>
          <label class="field">
            Avaliação criativa
            <select v-model="form.creativeVerdict">
              <option value="">Não informada</option>
              <option value="vitória">Vitória</option>
              <option value="empate">Empate</option>
              <option value="derrota">Derrota</option>
            </select>
          </label>
          <label class="field">
            Original intacto
            <select v-model="form.originalUnchanged">
              <option value="">Não conferido</option>
              <option value="sim">Sim</option>
              <option value="nao">Não</option>
            </select>
          </label>
          <label class="field">
            Custo (em branco se desconhecido)
            <input v-model.number="form.costValue" type="number" min="0" step="any" inputmode="decimal" />
          </label>
          <label class="field">
            Unidade do custo
            <input v-model="form.costUnit" type="text" maxlength="20" autocomplete="off" placeholder="Por exemplo: R$" />
          </label>
        </div>
        <label class="field">
          Notas
          <textarea v-model="form.notes" rows="2"></textarea>
        </label>
        <label class="check">
          <input v-model="form.synthetic" type="checkbox" />
          <span>Sessão sintética (teste)<br /><small>Marque quando os tempos não vêm de trabalho real. A sessão fica rotulada na tabela e no CSV.</small></span>
        </label>
        <p v-if="save.error.value" class="err" role="alert">{{ save.error.value.message }} {{ save.error.value.action }}</p>
        <div class="end">
          <VButton v-if="form.id" :disabled="save.busy.value" @click="cancelEdit">Cancelar edição</VButton>
          <VButton variant="primary" type="submit" :busy="save.busy.value" :reason="formReason">{{ form.id ? 'Salvar sessão' : 'Registrar sessão' }}</VButton>
        </div>
      </form>
    </section>

    <section aria-labelledby="journal-title" class="block">
      <div class="sectionTitle wrapMobile">
        <h2 id="journal-title">
          Diário do projeto <span class="count">{{ journal.length }}</span>
        </h2>
        <div class="end">
          <VButton icon="download" :busy="exportBusy === 'journal:false'" :disabled="exportBusy !== null" @click="exportCsv('journal', false)">Exportar CSV do diário</VButton>
          <VButton icon="folder" :busy="exportBusy === 'journal:true'" :disabled="exportBusy !== null" aria-label="Exportar CSV do diário em outra pasta" @click="exportCsv('journal', true)">Escolher pasta</VButton>
        </div>
      </div>
      <p v-if="exported.journal" class="info good" role="status">{{ exported.journal }}</p>
      <div v-if="!journal.length" class="panel empty">O diário está vazio. Cada passo executado neste projeto aparece aqui com tentativa, resultado, duração e erro.</div>
      <div v-else class="tableWrap" tabindex="0" role="region" aria-label="Tabela do diário do projeto">
        <table class="data">
          <thead>
            <tr>
              <th scope="col">Quando</th>
              <th scope="col">Passo</th>
              <th scope="col">Tentativa</th>
              <th scope="col">Resultado</th>
              <th scope="col">Duração</th>
              <th scope="col">Consumo</th>
              <th scope="col">Erro</th>
              <th scope="col">Detalhe</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in journalRows" :key="row.id">
              <td class="nowrap">{{ formatDateTime(row.createdAt) }}</td>
              <td>{{ row.step }}</td>
              <td>{{ row.attempt }}</td>
              <td>{{ row.outcome }}</td>
              <td class="nowrap">{{ formatDuration(row.durationMs) }}</td>
              <td>{{ row.consumption || '—' }}</td>
              <td>
                <code v-if="row.errorCode">{{ row.errorCode }}</code>
                <template v-else>—</template>
              </td>
              <td class="notesCell">{{ row.detail || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <VButton v-if="journal.length > 30" style="margin-top: 10px" @click="showAllJournal = !showAllJournal">
        {{ showAllJournal ? 'Mostrar só os 30 mais recentes' : `Mostrar todos os ${journal.length} passos` }}
      </VButton>
    </section>

    <VDialog :open="removing !== null" title="Excluir sessão" :locked="remove.busy.value" @update:open="removing = null">
      <p v-if="removing">A sessão {{ removing.mode === 'direto' ? 'direta' : 'do estúdio' }} do par {{ removing.pairId }} sai do piloto e do próximo CSV. Os pares são recalculados.</p>
      <p v-if="remove.error.value" class="err" role="alert">{{ remove.error.value.message }} {{ remove.error.value.action }}</p>
      <template #actions>
        <VButton :disabled="remove.busy.value" @click="removing = null">Cancelar</VButton>
        <VButton variant="primary" icon="trash" :busy="remove.busy.value" @click="remove.run()">Excluir</VButton>
      </template>
    </VDialog>
  </div>
</template>

<style scoped>
.splitMain {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  margin-top: 0;
}
.watchRow {
  margin-top: 14px;
  flex-wrap: wrap;
  gap: 16px;
}
.median {
  margin-top: 10px;
  font-size: 1rem;
}
.median b {
  color: #f4f4f7;
  font-size: 1.2rem;
}
.note {
  margin-top: 4px;
}
.info {
  margin: 12px 0;
}
.block {
  margin-top: 28px;
}
.session {
  display: grid;
  gap: 9px;
  padding: 13px 16px;
}
.session + .session {
  border-top: 1px solid var(--line);
}
.sessionHead,
.sessionName {
  flex-wrap: wrap;
  gap: 8px 12px;
}
.sessionName b {
  color: #f4f4f7;
}
.session p {
  font-size: 0.86rem;
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 26px;
  font-size: 0.86rem;
}
.facts dt {
  color: var(--muted);
  font-size: 0.76rem;
}
.facts dd {
  color: #e2e2ed;
  font-variant-numeric: tabular-nums;
}
.acts {
  display: flex;
  gap: 6px;
}
.acts .btn {
  min-height: 31px;
  padding: 5px 10px;
  font-size: 0.82rem;
}
.notesCell {
  min-width: 160px;
}
.nowrap {
  white-space: nowrap;
}
td .tag {
  margin-left: 4px;
}
form .check {
  margin-top: 16px;
}
@media (max-width: 810px) {
  .splitMain {
    grid-template-columns: 1fr;
  }
}
</style>
