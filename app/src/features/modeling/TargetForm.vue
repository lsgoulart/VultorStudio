<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue';
import { describeError } from '@/bridge/errors';
import type { AnchorRef, AssetView, InspectedObject } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { formatInteger } from '@/ui/format';
import { useAction } from '@/ui/useAction';
import { ANCHOR_EXPLANATION, ROLE_LABELS, anchorText, dimensionsText, objectTree, objectTypeLabel, sameAnchor, worldAnchor } from './production';

/**
 * Objetos da cena inspecionada e a escolha de alvo e apoio (`set_target`).
 * Só entra como alvo o objeto que a inspeção marcou como editável; os demais ficam visíveis, com o motivo.
 * O apoio é um ponto de referência medido na cena: esta tela não fala de encaixe em personagem.
 * Peça construída pelo estúdio muda pela ficha (o núcleo recusa o ajuste de escala): a tela mostra as partes e não oferece alvo.
 */
const props = defineProps<{ asset: AssetView }>();

const studio = useStudio();
const toasts = useToasts();
const uid = useId();

const inspection = computed(() => props.asset.inspection);
const tree = computed(() => objectTree(inspection.value?.objects ?? []));
const ready = computed(() => props.asset.inspectionState === 'ready' && !!inspection.value);
const built = computed(() => studio.revisionById(props.asset.head.approvedRevisionId)?.kind === 'create');

const target = ref<string | null>(null);
const anchorKind = ref<'object' | 'world'>('object');
const anchorName = ref('');
const point = reactive({ x: '', y: '', z: '', label: '' });

/** Volta o formulário para o que está salvo na peça. */
function reset() {
  const saved = props.asset.anchor;
  target.value = props.asset.target;
  anchorKind.value = saved?.kind ?? 'object';
  anchorName.value = saved?.kind === 'object' ? saved.name : (inspection.value?.anchors[0]?.name ?? '');
  const world = saved?.kind === 'world' ? saved : null;
  point.x = world ? String(world.pointMm[0]).replace('.', ',') : '';
  point.y = world ? String(world.pointMm[1]).replace('.', ',') : '';
  point.z = world ? String(world.pointMm[2]).replace('.', ',') : '';
  point.label = world?.label ?? '';
}
watch(() => [props.asset.id, props.asset.target, props.asset.anchor, props.asset.inspectionState], reset, { immediate: true, deep: true });

/** Nomes que o núcleo aceita como apoio por objeto: pontos de referência e objetos da cena. */
const anchorNames = computed(() => {
  const points = (inspection.value?.anchors ?? []).map((anchor) => anchor.name);
  const objects = (inspection.value?.objects ?? []).map((object) => object.name).filter((name) => !points.includes(name));
  return { points, objects };
});

const chosen = computed<{ anchor: AnchorRef | null; reason: string | null }>(() => {
  if (anchorKind.value === 'world') return worldAnchor([point.x, point.y, point.z], point.label);
  if (!anchorName.value) return { anchor: null, reason: 'Escolha um ponto de referência da cena.' };
  return { anchor: { kind: 'object', name: anchorName.value }, reason: null };
});

const unchanged = computed(() => !!props.asset.target && target.value === props.asset.target && sameAnchor(chosen.value.anchor, props.asset.anchor));

const reason = computed(() => {
  switch (props.asset.inspectionState) {
    case 'pending':
      return 'Aguarde a inspeção terminar para escolher o alvo.';
    case 'blocked':
      return 'A cena tem um impedimento. Resolva no Blender e inspecione de novo.';
    case 'none':
    case 'failed':
      return 'Inspecione a cena antes de escolher o alvo.';
    default:
      break;
  }
  if (!ready.value) return 'A cena desta peça ainda não foi inspecionada.';
  if (!target.value) return 'Escolha o objeto que será ajustado.';
  if (chosen.value.reason) return chosen.value.reason;
  if (unchanged.value) return 'O alvo e o apoio já estão salvos assim.';
  return null;
});

const save = useAction(async () => {
  const anchor = chosen.value.anchor;
  if (reason.value || !target.value || !anchor) return;
  await studio.run('set_target', { assetId: props.asset.id, target: target.value, anchor }, { silent: true });
  toasts.info('Alvo e apoio salvos.', 'Os próximos pedidos de ajuste desta peça usam esta escolha.');
});

function reasonsId(index: number) {
  return `${uid}-why-${index}`;
}
function facts(object: InspectedObject): string {
  const parts = [objectTypeLabel(object.type), object.parent ? `dentro de ${object.parent}` : 'na raiz da cena'];
  if (object.type === 'MESH') parts.push(`${formatInteger(object.triangles)} triângulos`, dimensionsText(object.dimensionsMm));
  if (object.materials.length) parts.push(`materiais: ${object.materials.join(', ')}`);
  return parts.join(' · ');
}
</script>

<template>
  <section class="panel" aria-labelledby="model-target">
    <div class="between">
      <h2 id="model-target">Alvo e apoio</h2>
      <span v-if="built" class="tag wait">Muda pela ficha</span>
      <span v-else class="tag" :class="asset.target ? 'ready' : 'wait'">{{ asset.target ? 'Alvo definido' : 'Sem alvo definido' }}</span>
    </div>

    <p v-if="!inspection" class="muted">Os objetos da cena aparecem aqui depois da inspeção.</p>
    <form v-else @submit.prevent="save.run()">
      <dl v-if="!built" class="kv saved">
        <dt>Alvo salvo</dt>
        <dd>{{ asset.target ?? 'Nenhum' }}</dd>
        <dt>Apoio salvo</dt>
        <dd>{{ anchorText(asset.anchor) }}</dd>
      </dl>

      <fieldset class="group">
        <legend>Objetos da cena</legend>
        <p v-if="built" class="hint">Esta peça foi construída pelo estúdio a partir de uma ficha e não recebe ajuste de escala. Para mudar o tamanho, altere a altura na ficha em Arte e aprove uma nova revisão. Abaixo, as partes da cena como a inspeção leu.</p>
        <p v-else class="hint">Só entra como alvo o objeto que o estúdio consegue ajustar sem tocar no resto da cena. Os demais ficam protegidos, com o motivo ao lado.</p>
        <ul class="objects">
          <li v-for="({ object, depth }, index) in tree" :key="object.name" :style="{ '--depth': Math.min(depth, 3) }">
            <label class="object" :class="{ off: !object.editable, on: target === object.name }">
              <input v-model="target" type="radio" :name="`${uid}-target`" :value="object.name" :disabled="!object.editable || !ready || built" :aria-describedby="reasonsId(index)" />
              <span class="thumb">
                <BlobImage :digest="object.thumbDigest" :alt="`Miniatura de ${object.name}`" :max-side="196">
                  <template #empty><VIcon :name="object.type === 'MESH' ? 'box' : 'layers'" /></template>
                </BlobImage>
              </span>
              <span class="vgroup fill">
                <b>{{ object.name }}</b>
                <small>{{ facts(object) }}</small>
                <small :id="reasonsId(index)" class="why">
                  <template v-if="object.editable">{{ built ? 'Parte da peça, editável no Blender.' : 'Pode ser o alvo de um ajuste.' }}</template>
                  <template v-else>Fora do escopo de edição: {{ object.reasons.map((item) => item.message).join(' ') || 'o estúdio não ajusta este tipo de objeto.' }}</template>
                </small>
              </span>
              <span v-if="built && object.editable" class="tag wait">Parte da peça</span>
              <span v-else class="tag" :class="object.role === 'candidate' ? 'ready' : 'wait'">{{ ROLE_LABELS[object.role] }}</span>
            </label>
          </li>
        </ul>
      </fieldset>

      <fieldset v-if="!built" class="group">
        <legend>Apoio</legend>
        <p class="hint">{{ ANCHOR_EXPLANATION }}</p>
        <div class="kinds">
          <label class="check"><input v-model="anchorKind" type="radio" :name="`${uid}-kind`" value="object" :disabled="!ready" />Ponto de referência da cena</label>
          <label class="check"><input v-model="anchorKind" type="radio" :name="`${uid}-kind`" value="world" :disabled="!ready" />Ponto em milímetros</label>
        </div>

        <label v-if="anchorKind === 'object'" class="field">
          Ponto de referência
          <select v-model="anchorName" :disabled="!ready">
            <option value="" disabled>Escolha um ponto</option>
            <optgroup v-if="anchorNames.points.length" label="Pontos de referência da cena">
              <option v-for="name in anchorNames.points" :key="name" :value="name">{{ name }}</option>
            </optgroup>
            <optgroup v-if="anchorNames.objects.length" label="Origem de um objeto">
              <option v-for="name in anchorNames.objects" :key="name" :value="name">{{ name }}</option>
            </optgroup>
          </select>
        </label>
        <div v-else class="pointGrid">
          <label class="field">X (mm)<input v-model="point.x" inputmode="decimal" autocomplete="off" :disabled="!ready" /></label>
          <label class="field">Y (mm)<input v-model="point.y" inputmode="decimal" autocomplete="off" :disabled="!ready" /></label>
          <label class="field">Z (mm)<input v-model="point.z" inputmode="decimal" autocomplete="off" :disabled="!ready" /></label>
          <label class="field name">Nome do ponto<input v-model="point.label" maxlength="120" autocomplete="off" :disabled="!ready" /></label>
        </div>
      </fieldset>

      <p v-if="save.error.value" class="err" role="alert">{{ describeError(save.error.value) }}</p>
      <div v-if="!built" class="end">
        <VButton :disabled="save.busy.value || unchanged" @click="reset()">Desfazer mudanças</VButton>
        <VButton variant="primary" type="submit" icon="check" :busy="save.busy.value" :reason="reason">Salvar alvo e apoio</VButton>
      </div>
    </form>
  </section>
</template>

<style scoped>
.saved {
  margin-bottom: 4px;
}
.group {
  border: 0;
  padding: 0;
  margin: 18px 0 0;
  min-width: 0;
}
.group legend {
  font-weight: 600;
  font-size: 0.95rem;
  padding: 0;
  margin-bottom: 4px;
}
.group .hint {
  margin: 0 0 10px;
  padding: 0;
  font-size: 0.84rem;
}
.objects {
  display: grid;
  gap: 8px;
}
.objects li {
  padding-left: calc(var(--depth, 0) * 18px);
  min-width: 0;
}
.object {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #1f2026;
  cursor: pointer;
  min-width: 0;
}
.object.on {
  border-color: #7667aa;
  background: #a391ff14;
}
.object.off {
  cursor: default;
  background: #ffffff05;
}
.object input {
  width: auto;
  flex: none;
}
.object .thumb {
  width: 56px;
  height: 56px;
  flex: none;
  border-radius: 8px;
  background: #14151a;
  display: grid;
  place-items: center;
  overflow: hidden;
  color: #8f8ca3;
}
.object .thumb :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.object .thumb :deep(svg) {
  width: 22px;
  height: 22px;
}
.object b,
.object small {
  overflow-wrap: anywhere;
}
.object .why {
  color: #c9cad6;
}
.object.off .why {
  color: #edc17e;
}
.object .tag {
  flex: none;
}
.kinds {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 22px;
  margin-bottom: 12px;
}
.pointGrid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px 12px;
}
.pointGrid .name {
  grid-column: 1 / -1;
}
@media (max-width: 640px) {
  .object {
    flex-wrap: wrap;
  }
  .object .vgroup {
    flex-basis: calc(100% - 110px);
  }
}
</style>
