<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { describeError } from '@/bridge/errors';
import type { MaterialKey, PointKey } from '@/bridge/types';
import IconButton from '@/ui/IconButton.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatTime } from '@/ui/format';
import { pixelCoords } from './color';
import { useArtDesk } from './desk';
import { pointPx, POINT_KEYS, POINT_LABELS } from './markers';
import { derivedRows, MATERIAL_KEYS, MATERIAL_LABELS, pointRows, SHEET_LIMITS, sheetTone } from './sheet';

/**
 * Ficha do conceito: marcos, altura, cores, estimados, notas, direitos e orçamento. Medidas derivadas
 * e pendências são as que o núcleo devolveu na última gravação; a tela não recalcula regra.
 */
const desk = useArtDesk();

const root = ref<HTMLElement | null>(null);
const draft = computed(() => desk.draft);
const sheet = computed(() => desk.savedSheet);
const hexError = reactive<Partial<Record<MaterialKey, boolean>>>({});

const measures = computed(() => derivedRows(sheet.value));
const positions = computed(() => pointRows(sheet.value));
const missing = computed(() => sheet.value?.missing ?? []);
const slingshot = computed(() => desk.asset.family === 'slingshot');

/**
 * Pendências do núcleo que falam de um campo editável desta ficha aparecem também ao lado dele.
 * O texto é o do núcleo, sem reescrita; a lista completa continua em "Pendências".
 */
function issues(code: string): string[] {
  return missing.value.filter((item) => item.code === code).map((item) => item.message);
}
const inferredIssues = computed(() => issues('inferred_impractical'));
const budgetIssues = computed(() => issues('budget_unreachable'));

const status = computed(() => {
  if (desk.save.busy) return { text: 'Salvando…', tone: 'busy' };
  if (desk.dirty) return { text: 'Alterações não salvas', tone: 'dirty' };
  if (sheet.value) return { text: `Salvo · ficha r${sheet.value.revision} às ${formatTime(sheet.value.updatedAt)}`, tone: 'saved' };
  return { text: 'Ficha ainda não salva', tone: 'none' };
});

const saveReason = computed(() => {
  if (!desk.ready) return 'Escolha uma opção disponível para editar a ficha.';
  if (sheet.value && sheet.value.state !== 'superseded' && !desk.dirty) return 'Nada novo para salvar.';
  return null;
});
/** Rascunho em aberto é atualizado; ficha aprovada ou substituída nunca muda: salvar cria a revisão seguinte. */
const saveLabel = computed(() => (sheet.value && sheet.value.state !== 'draft' ? 'Salvar como nova revisão' : 'Salvar ficha'));

// ───── Marcos ─────

function armed(key: PointKey): boolean {
  const tool = desk.tool;
  return tool?.kind === 'point' && tool.key === key;
}

function toggleArm(key: PointKey) {
  if (armed(key)) desk.tool = null;
  else desk.armPoint(key);
}

function px(key: PointKey): [number, number] | null {
  const point = draft.value?.payload.points[key];
  return point && desk.frame ? pointPx(point, desk.frame) : null;
}

function onPx(key: PointKey, axis: 0 | 1, event: Event) {
  const input = event.target as HTMLInputElement;
  const current = px(key);
  const value = Number(input.value);
  if (!current || input.value.trim() === '' || !Number.isFinite(value)) return;
  current[axis] = value;
  desk.setPointPx(key, current);
  // O valor fica preso dentro da imagem: o campo mostra o que foi de fato aplicado.
  const applied = px(key);
  if (applied) input.value = String(applied[axis]);
}

const markedCount = computed(() => POINT_KEYS.filter((key) => draft.value?.payload.points[key]).length);

// ───── Altura ─────

function onHeight(event: Event) {
  const local = draft.value;
  if (!local) return;
  const text = (event.target as HTMLInputElement).value.trim();
  local.payload.heightMm = text === '' ? null : Number(text);
}

// ───── Cores ─────

function sampling(key: MaterialKey): boolean {
  const tool = desk.tool;
  return tool?.kind === 'sample' && tool.material === key;
}

function toggleSample(key: MaterialKey) {
  if (sampling(key)) desk.tool = null;
  else desk.armSample(key);
}

function onHex(key: MaterialKey, event: Event) {
  const input = event.target as HTMLInputElement;
  const text = input.value.trim();
  if (!text) {
    hexError[key] = false;
    desk.clearColor(key);
    return;
  }
  hexError[key] = !desk.setManualColor(key, text);
  if (!hexError[key]) input.value = draft.value?.payload.materials[key]?.color ?? text;
}

function colorNote(key: MaterialKey): string {
  const entry = draft.value?.payload.materials[key];
  if (!entry) return 'sem cor';
  if (entry.source === 'manual') return 'valor manual';
  if (!entry.at || !desk.frame) return 'amostra da imagem';
  const [x, y] = pixelCoords(entry.at, desk.frame.width, desk.frame.height);
  return `amostra do pixel x ${x} · y ${y}`;
}

watch(
  () => desk.selected?.id,
  () => {
    for (const key of MATERIAL_KEYS) hexError[key] = false;
  },
);

// ───── Características fixas e notas ─────

async function addPreserve() {
  const local = draft.value;
  if (!local) return;
  local.payload.preserve.push('');
  await nextTick();
  root.value?.querySelector<HTMLElement>(`[data-preserve="${local.payload.preserve.length - 1}"]`)?.focus();
}

function noteWhere(index: number): string {
  const at = draft.value?.payload.notes[index]?.at;
  if (!at || !desk.frame) return 'geral';
  const [x, y] = pointPx(at, desk.frame);
  return `ponto x ${x} · y ${y} px`;
}

function toggleNoteTool() {
  desk.tool = desk.tool?.kind === 'note' ? null : { kind: 'note' };
}

watch(
  () => desk.focusNote,
  async (index) => {
    if (index === null) return;
    await nextTick();
    root.value?.querySelector<HTMLElement>(`[data-note="${index}"]`)?.focus();
    desk.focusNote = null;
  },
);

const preserveFull = computed(() => (draft.value?.payload.preserve.length ?? 0) >= SHEET_LIMITS.preserve);
const notesFull = computed(() => (draft.value?.payload.notes.length ?? 0) >= SHEET_LIMITS.notes);
</script>

<template>
  <section ref="root" class="panel artSheet" aria-labelledby="art-sheet">
    <div class="sheetHead">
      <h2 id="art-sheet">Ficha do conceito</h2>
      <template v-if="sheet">
        <span class="tag">r{{ sheet.revision }}</span>
        <StatePill :label="sheet.stateLabel" :tone="sheetTone(sheet.state)" />
      </template>
    </div>

    <p v-if="!draft" class="muted" style="margin: 0">A ficha fica disponível quando a opção escolhida tem imagem pronta.</p>

    <template v-else>
      <p class="lead">
        {{ desk.selected ? desk.labelOf(desk.selected) : '' }} · quadro de {{ desk.frame?.width }} × {{ desk.frame?.height }} px.
        <template v-if="!slingshot">Peça fora da família estilingue: marcos, altura e cores são opcionais e a ficha fica como referência.</template>
      </p>
      <p v-if="sheet && sheet.state === 'approved'" class="info" style="margin: 0 0 4px">
        Esta revisão está aprovada e não muda. Editar e salvar cria a revisão seguinte; a aprovada continua valendo até a nova ser aprovada.
      </p>

      <!-- Marcos -->
      <div class="block">
        <div class="between">
          <h3>Marcos</h3>
          <small>{{ markedCount }} de {{ POINT_KEYS.length }}</small>
        </div>
        <VButton icon="flag" :reason="markedCount === POINT_KEYS.length ? 'Os seis marcos já estão na imagem. Use “Marcar” para refazer um deles.' : null" @click="desk.armNextPoint()">
          Marcar os pontos na imagem
        </VButton>
        <ol class="markerList">
          <li v-for="(key, index) in POINT_KEYS" :key="key" :class="{ active: desk.activePoint === key }">
            <span class="num" aria-hidden="true">{{ index + 1 }}</span>
            <div class="fill">
              <b>{{ POINT_LABELS[key] }}</b>
              <small v-if="!px(key)">não marcado</small>
            </div>
            <button type="button" class="btn mini" :class="{ on: armed(key) }" :aria-pressed="armed(key)" :aria-label="`Marcar ${POINT_LABELS[key]} com um clique na imagem`" @click="toggleArm(key)">Marcar</button>
            <button type="button" class="btn mini" :aria-label="`Colocar ${POINT_LABELS[key]} no centro da imagem e ajustar pelas setas`" @click="desk.centerPoint(key)">No centro</button>
            <div v-if="px(key)" class="coords">
              <label>
                x
                <input type="number" inputmode="numeric" min="0" :max="desk.frame?.width" step="1" :value="px(key)?.[0]" :aria-label="`${POINT_LABELS[key]}: x em pixels`" @change="onPx(key, 0, $event)" />
              </label>
              <label>
                y
                <input type="number" inputmode="numeric" min="0" :max="desk.frame?.height" step="1" :value="px(key)?.[1]" :aria-label="`${POINT_LABELS[key]}: y em pixels`" @change="onPx(key, 1, $event)" />
              </label>
              <span class="unit">px</span>
              <IconButton icon="trash" :label="`Remover o marco ${POINT_LABELS[key]}`" @click="desk.removePoint(key)" />
            </div>
          </li>
        </ol>
        <small class="note">Com o marco em foco na imagem, as setas movem 1 px e Shift + seta move 10 px. Delete remove.</small>
      </div>

      <!-- Altura -->
      <div class="block">
        <label class="field">
          Altura da peça (mm)
          <input type="number" inputmode="decimal" min="1" step="0.1" :value="draft.payload.heightMm ?? ''" placeholder="Do topo à base" aria-describedby="art-height-hint" @input="onHeight" />
        </label>
        <small id="art-height-hint" class="note fieldHint">A escala em mm por pixel sai desta altura e dos marcos de topo e base.</small>
      </div>

      <!-- Cores -->
      <div class="block">
        <h3>Cores dos materiais</h3>
        <ul class="materialList">
          <li v-for="key in MATERIAL_KEYS" :key="key">
            <span class="chip" :class="{ unset: !draft.payload.materials[key] }" :style="{ background: draft.payload.materials[key]?.color }" aria-hidden="true"></span>
            <div class="fill">
              <b>{{ MATERIAL_LABELS[key] }}</b>
              <small>{{ colorNote(key) }}</small>
            </div>
            <input
              class="hex"
              autocomplete="off"
              spellcheck="false"
              maxlength="7"
              placeholder="#RRGGBB"
              :value="draft.payload.materials[key]?.color ?? ''"
              :aria-label="`Cor de ${MATERIAL_LABELS[key]} em #RRGGBB`"
              :aria-invalid="hexError[key] ? 'true' : undefined"
              @change="onHex(key, $event)"
            />
            <button type="button" class="btn mini" :class="{ on: sampling(key) }" :aria-pressed="sampling(key)" :aria-label="`Conta-gotas para ${MATERIAL_LABELS[key]}`" @click="toggleSample(key)">Conta-gotas</button>
            <small v-if="hexError[key]" class="err full" role="alert">Use o formato #RRGGBB, por exemplo #99542D.</small>
          </li>
        </ul>
        <small class="note">O conta-gotas lê o pixel real da imagem em tamanho original. O valor digitado fica registrado como manual.</small>
      </div>

      <!-- Estimados -->
      <div class="block">
        <h3>Valores estimados</h3>
        <div class="pair">
          <label class="field">
            Raio da pega (estimado, mm)
            <input
              v-model.number="draft.payload.inferred.gripRadiusMm"
              type="number"
              inputmode="decimal"
              :min="SHEET_LIMITS.gripRadiusMm.min"
              :max="SHEET_LIMITS.gripRadiusMm.max"
              step="0.5"
              :aria-describedby="inferredIssues.length ? 'art-inferred-issues' : undefined"
            />
          </label>
          <label class="field">
            Profundidade da bolsa (estimada, mm)
            <input
              v-model.number="draft.payload.inferred.pouchDepthMm"
              type="number"
              inputmode="decimal"
              :min="SHEET_LIMITS.pouchDepthMm.min"
              :max="SHEET_LIMITS.pouchDepthMm.max"
              step="0.5"
              :aria-describedby="inferredIssues.length ? 'art-inferred-issues' : undefined"
            />
          </label>
        </div>
        <template v-if="inferredIssues.length">
          <ul id="art-inferred-issues" class="missingList" aria-label="Pendências dos valores estimados">
            <li v-for="(message, index) in inferredIssues" :key="index">{{ message }}</li>
          </ul>
          <small v-if="desk.dirty" class="note warn">Aviso da última gravação. Salve para conferir de novo.</small>
        </template>
        <small class="note">Estimados: a vista frontal não mostra profundidade. Não são medidos na imagem e seguem para a Modelagem com esse rótulo.</small>
      </div>

      <!-- Características fixas -->
      <div class="block">
        <h3>Características fixas</h3>
        <p v-if="!draft.payload.preserve.length" class="muted small">O que a Modelagem não pode mudar. Nenhuma ainda.</p>
        <ul v-else class="lineList">
          <li v-for="(_, index) in draft.payload.preserve" :key="index">
            <input v-model="draft.payload.preserve[index]" :data-preserve="index" :maxlength="SHEET_LIMITS.text" :aria-label="`Característica fixa ${index + 1}`" placeholder="Por exemplo: forquilha em Y simétrica" />
            <IconButton icon="trash" :label="`Remover a característica ${index + 1}`" @click="draft.payload.preserve.splice(index, 1)" />
          </li>
        </ul>
        <VButton icon="plus" :reason="preserveFull ? `A ficha aceita até ${SHEET_LIMITS.preserve} características.` : null" @click="addPreserve">Adicionar característica</VButton>
      </div>

      <!-- Notas -->
      <div class="block">
        <h3>Notas</h3>
        <p v-if="!draft.payload.notes.length" class="muted small">Observações por região da imagem ou gerais. Nenhuma ainda.</p>
        <ul v-else class="noteList">
          <li v-for="(note, index) in draft.payload.notes" :key="index">
            <div class="between">
              <label :for="`art-note-${index}`">Nota {{ index + 1 }} · {{ noteWhere(index) }}</label>
              <IconButton icon="trash" :label="`Remover a nota ${index + 1}`" @click="draft.payload.notes.splice(index, 1)" />
            </div>
            <textarea :id="`art-note-${index}`" v-model="note.text" :data-note="index" :maxlength="SHEET_LIMITS.text" rows="2" placeholder="O que observar neste ponto"></textarea>
          </li>
        </ul>
        <div class="actions">
          <button type="button" class="btn" :class="{ on: desk.tool?.kind === 'note' }" :aria-pressed="desk.tool?.kind === 'note'" :disabled="notesFull" @click="toggleNoteTool">Nota em um ponto da imagem</button>
          <VButton :reason="notesFull ? `A ficha aceita até ${SHEET_LIMITS.notes} notas.` : null" @click="desk.addNote(null)">Nota geral</VButton>
        </div>
        <small class="note">Nota sem texto não é gravada.</small>
      </div>

      <!-- Direitos -->
      <div class="block">
        <label class="field">
          Direitos e origem
          <textarea v-model="draft.payload.rights" :maxlength="SHEET_LIMITS.rights" rows="3" placeholder="De onde veio a imagem e com que direito ela pode ser usada" aria-describedby="art-rights-hint"></textarea>
        </label>
        <small id="art-rights-hint" class="note fieldHint">Origem registrada desta opção: {{ desk.selected?.originLabel }}.</small>
      </div>

      <!-- Orçamento -->
      <div class="block">
        <h3>Orçamento do modelo</h3>
        <div class="pair">
          <label class="field">
            Triângulos (até {{ SHEET_LIMITS.triangles.max.toLocaleString('pt-BR') }})
            <input v-model.number="draft.payload.budget.triangles" type="number" inputmode="numeric" :min="SHEET_LIMITS.triangles.min" :max="SHEET_LIMITS.triangles.max" step="100" />
          </label>
          <label class="field">
            Materiais (até {{ SHEET_LIMITS.slots.max }})
            <input
              v-model.number="draft.payload.budget.slots"
              type="number"
              inputmode="numeric"
              :min="SHEET_LIMITS.slots.min"
              :max="SHEET_LIMITS.slots.max"
              step="1"
              :aria-describedby="budgetIssues.length ? 'art-budget-issues' : undefined"
            />
          </label>
        </div>
        <template v-if="budgetIssues.length">
          <ul id="art-budget-issues" class="missingList" aria-label="Pendências do orçamento">
            <li v-for="(message, index) in budgetIssues" :key="index">{{ message }}</li>
          </ul>
          <small v-if="desk.dirty" class="note warn">Aviso da última gravação. Salve para conferir de novo.</small>
        </template>
      </div>

      <!-- Medidas derivadas -->
      <div class="block">
        <h3>Medidas derivadas</h3>
        <template v-if="measures.length">
          <dl class="kv">
            <template v-for="row in measures" :key="row.label">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </template>
          </dl>
          <details v-if="positions.length">
            <summary>Posição dos marcos em mm</summary>
            <table class="mmTable">
              <caption class="vh">
                Posição de cada marco em milímetros, a partir da empunhadura
              </caption>
              <thead>
                <tr>
                  <th scope="col">Marco</th>
                  <th scope="col">x</th>
                  <th scope="col">y</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in positions" :key="row.key">
                  <th scope="row">{{ row.label }}</th>
                  <td>{{ row.x }}</td>
                  <td>{{ row.y }}</td>
                </tr>
              </tbody>
            </table>
            <small class="note">Origem na empunhadura, x para a direita e y para cima.</small>
          </details>
          <small v-if="desk.dirty" class="note warn">Medidas da última gravação. Salve para o estúdio recalcular.</small>
        </template>
        <p v-else class="muted small">{{ sheet ? 'O estúdio calcula as medidas quando os seis marcos e a altura estiverem gravados, com a base abaixo do topo.' : 'Salve a ficha para o estúdio calcular as medidas.' }}</p>
      </div>

      <!-- Pendências -->
      <div class="block">
        <h3>Pendências</h3>
        <div role="status" aria-label="Pendências da ficha">
          <p v-if="!sheet" class="muted small">Salve a ficha para o estúdio listar o que falta.</p>
          <p v-else-if="!missing.length" class="okLine">Nenhuma pendência na ficha gravada.</p>
          <ul v-else class="missingList">
            <li v-for="(item, index) in missing" :key="index">{{ item.message }}</li>
          </ul>
          <small v-if="sheet && desk.dirty" class="note warn">Lista da última gravação. Salve para conferir de novo.</small>
        </div>
      </div>

      <div class="saveBar">
        <div v-if="desk.conflict" class="info warn" role="alert">
          <p>
            <b>{{ desk.save.error?.code === 'conflict' ? desk.save.error.message : 'A ficha mudou fora desta tela.' }}</b>
            Sua edição continua aqui. Escolha qual versão vale.
          </p>
          <div class="actions">
            <VButton @click="desk.discardEdits()">Usar a ficha gravada</VButton>
            <VButton variant="primary" :busy="desk.save.busy" @click="desk.save.run(true)">Gravar a minha edição</VButton>
          </div>
        </div>
        <p v-else-if="desk.save.error" class="err" role="alert">{{ describeError(desk.save.error) }}</p>
        <div class="saveRow">
          <span class="saveStatus" :class="status.tone" role="status">{{ status.text }}</span>
          <VButton variant="primary" icon="check" :busy="desk.save.busy" :reason="saveReason" @click="desk.save.run()">{{ saveLabel }}</VButton>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.artSheet {
  padding: 16px 16px 0;
  overflow: visible;
}
.artSheet:not(:has(.saveBar)) {
  padding-bottom: 16px;
}
.sheetHead {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.sheetHead h2 {
  margin: 0 auto 0 0;
}
.lead {
  margin: 0 0 8px;
  font-size: 0.86rem;
}
.block {
  padding: 14px 0;
  border-top: 1px solid var(--line);
  display: grid;
  gap: 10px;
}
.block h3 {
  font-size: 0.95rem;
  margin: 0;
}
.block .field {
  margin-top: 0;
}
.block > .btn,
.block > .primary {
  justify-self: start;
}
.small {
  font-size: 0.86rem;
  margin: 0;
}
.note {
  display: block;
  line-height: 1.4;
}
.note.warn {
  color: #edc17e;
}
/* Dica de um campo: fica colada nele, fora do rótulo, para não entrar no nome acessível. */
.note.fieldHint {
  margin-top: -4px;
}
.artSheet input,
.artSheet textarea {
  padding: 8px 10px;
}
.artSheet textarea {
  min-height: 60px;
}
.mini {
  min-height: 30px;
  padding: 5px 9px;
  font-size: 0.8rem;
}
.btn.on {
  background: #a391ff2e;
  border-color: #7667aa;
  color: #dcd3ff;
}
.markerList,
.materialList,
.lineList,
.noteList,
.missingList {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.markerList li,
.materialList li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding: 8px;
  border-radius: 9px;
  background: #1e1f26;
  border: 1px solid transparent;
}
.markerList li.active {
  border-color: #7667aa;
}
.markerList .fill,
.materialList .fill {
  display: grid;
  min-width: 70px;
}
.num {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  flex: none;
  font-size: 0.74rem;
  font-weight: 700;
  background: #b4a2ff;
  color: #19142d;
}
.coords {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 30px;
}
.coords label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.84rem;
  color: var(--muted);
  flex: 1;
  min-width: 0;
}
.coords input {
  min-width: 0;
}
.unit {
  font-size: 0.8rem;
  color: var(--muted);
}
.chip {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  flex: none;
  border: 1px solid #ffffff40;
}
.chip.unset {
  background: repeating-linear-gradient(45deg, #2a2b31 0 5px, #1b1c22 5px 10px);
}
.hex {
  width: 104px !important;
  flex: none;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.84rem !important;
  text-transform: uppercase;
}
.hex[aria-invalid='true'] {
  border-color: #c96a5e;
}
.err.full {
  flex-basis: 100%;
}
.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr));
  gap: 10px;
  align-items: end;
}
.lineList li {
  display: flex;
  align-items: center;
  gap: 6px;
}
.noteList li {
  display: grid;
  gap: 4px;
}
.noteList label {
  font-size: 0.86rem;
  color: #c5c6d0;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.kv {
  margin-top: 0;
}
.kv dd {
  margin: 0;
}
details summary {
  cursor: pointer;
  font-size: 0.86rem;
  color: var(--accent);
}
.mmTable {
  width: 100%;
  margin-top: 8px;
  border-collapse: collapse;
  font-size: 0.84rem;
}
.mmTable th,
.mmTable td {
  padding: 4px 6px;
  text-align: right;
  border-bottom: 1px solid var(--line);
  font-weight: 400;
}
.mmTable th:first-child {
  text-align: left;
}
.mmTable thead th {
  color: var(--muted);
}
.missingList li {
  padding: 8px 10px;
  border-radius: 8px;
  background: #f1bd6014;
  color: #edc17e;
  font-size: 0.88rem;
}
.okLine {
  margin: 0;
  color: #8fe3c6;
  font-size: 0.88rem;
}
.saveBar {
  position: sticky;
  bottom: 0;
  margin: 0 -16px;
  padding: 12px 16px;
  background: var(--panel);
  border-top: 1px solid var(--line);
  border-radius: 0 0 12px 12px;
  display: grid;
  gap: 10px;
  z-index: 1;
}
.saveBar .info {
  margin: 0;
}
.saveBar .info p {
  margin: 0 0 8px;
}
.saveBar .err {
  margin: 0;
}
.saveRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.saveStatus {
  font-size: 0.84rem;
  color: var(--muted);
}
.saveStatus.saved {
  color: #8fe3c6;
}
.saveStatus.dirty {
  color: #edc17e;
}
/* No estreito a ficha rola com a página: o rodapé para acima do atalho do Gestor. */
@media (max-width: 810px) {
  .saveBar {
    bottom: var(--foot);
  }
}
</style>
