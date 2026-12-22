<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId } from 'vue';
import { describeError } from '@/bridge/errors';
import type { AssetView, Region, RevisionView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import VIcon from '@/ui/VIcon.vue';
import { shortHash, versionLabel } from '@/ui/format';
import { revisionTone } from '@/ui/tones';
import { useAction } from '@/ui/useAction';
import { MAX_COMMENT, acknowledgeGate, approveGate, decisionGate } from './decision';

/**
 * Decisão do diretor sobre uma versão: pendências, avisos a reconhecer, aprovar, pedir ajuste e rejeitar.
 * A tela não decide regra: "Aprovar" segue `canApprove`, os motivos vêm de `blockers` e o núcleo confere tudo de novo.
 */
const props = defineProps<{
  revision: RevisionView;
  asset: AssetView;
  /** Região marcada na imagem, enviada junto do pedido de ajuste. */
  region: Region | null;
  /** A mesma região em texto. */
  regionSummary: string | null;
}>();

const emit = defineEmits<{ approved: []; decided: [kind: 'request_changes' | 'reject'] }>();

const studio = useStudio();
const toasts = useToasts();
const headingId = useId();

const version = computed(() => versionLabel(props.revision.version));
const approval = computed(() => approveGate(props.revision));
const deciding = computed(() => decisionGate(props.revision));
const acknowledging = computed(() => acknowledgeGate(props.revision));
const pendingWarnings = computed(() => props.revision.warnings.filter((warning) => !props.revision.acknowledged.includes(warning.code)));

const approve = useAction(async () => {
  // `expectedRevision` é a trava da peça como esta tela a leu. Se mudou, o núcleo recusa com conflito.
  await studio.run('approve_revision', { revisionId: props.revision.id, expectedRevision: props.asset.head.lockVersion });
  emit('approved');
});

const acknowledgingCode = ref<string | null>(null);
const acknowledge = useAction(async (code: string) => {
  acknowledgingCode.value = code;
  try {
    await studio.run('acknowledge_warning', { revisionId: props.revision.id, code });
  } finally {
    acknowledgingCode.value = null;
  }
});

type DialogKind = 'changes' | 'reject';
const dialog = reactive<{ kind: DialogKind | null; comment: string }>({ kind: null, comment: '' });
const commentInput = ref<HTMLTextAreaElement | null>(null);
// O núcleo exige o texto do ajuste pedido; o motivo da rejeição é opcional.
const commentReason = computed(() => (dialog.kind === 'changes' && !dialog.comment.trim() ? 'Descreva o ajuste que você quer.' : null));

function openDialog(kind: DialogKind) {
  send.error.value = null;
  dialog.comment = '';
  dialog.kind = kind;
  void nextTick(() => commentInput.value?.focus());
}

const send = useAction(async () => {
  const comment = dialog.comment.trim();
  if (dialog.kind === 'changes') {
    // Cópia simples: o que vai ao núcleo é dado puro, não o objeto reativo da tela.
    await studio.run('request_changes', { revisionId: props.revision.id, comment, region: props.region ? { ...props.region } : null }, { silent: true });
    dialog.kind = null;
    toasts.info('Pedido de ajuste registrado.', 'A tentativa foi encerrada. A próxima sai da base intacta.');
    emit('decided', 'request_changes');
  } else if (dialog.kind === 'reject') {
    await studio.run('reject_revision', { revisionId: props.revision.id, comment }, { silent: true });
    dialog.kind = null;
    toasts.info('Versão rejeitada.', 'A versão aprovada anterior continua valendo.');
    emit('decided', 'reject');
  }
});
</script>

<template>
  <section class="panel decision" :aria-labelledby="headingId">
    <h2 :id="headingId">Decisão do diretor</h2>

    <dl class="kv">
      <dt>Versão exata</dt>
      <dd>{{ version }} · tentativa {{ revision.attempt }}</dd>
      <dt>Estado</dt>
      <dd><StatePill :label="revision.stateLabel" :tone="revisionTone(revision.state)" /></dd>
      <dt>Manifesto</dt>
      <dd class="hashText" :title="revision.manifestHash ?? undefined">{{ shortHash(revision.manifestHash) }}</dd>
    </dl>

    <h3>Pendências</h3>
    <ul v-if="revision.blockers.length" class="pendList" aria-label="Pendências desta versão">
      <li v-for="blocker in revision.blockers" :key="blocker"><VIcon name="alert" />{{ blocker }}</li>
    </ul>
    <p v-else-if="revision.canApprove" class="info good" role="status">Sem pendências. A decisão é sua.</p>
    <p v-else class="muted note">{{ approval.reason }}</p>

    <template v-if="revision.warnings.length">
      <h3>Avisos</h3>
      <ul class="warnList" aria-label="Avisos desta versão">
        <li v-for="warning in revision.warnings" :key="warning.code" class="info warn">
          <p>{{ warning.message }}</p>
          <span v-if="revision.acknowledged.includes(warning.code)" class="tag ready"><VIcon name="check" />Reconhecido</span>
          <VButton v-else :busy="acknowledgingCode === warning.code" :disabled="acknowledge.busy.value" :reason="acknowledging.reason" @click="acknowledge.run(warning.code)">Li e entendi</VButton>
        </li>
      </ul>
      <p v-if="pendingWarnings.length && acknowledging.enabled" class="muted note" role="status">
        {{ pendingWarnings.length === 1 ? 'Falta reconhecer 1 aviso.' : `Falta reconhecer ${pendingWarnings.length} avisos.` }}
      </p>
    </template>

    <p v-if="regionSummary" class="info regionNote">{{ regionSummary }}. Ela segue junto se você pedir ajuste.</p>

    <div class="end actions">
      <VButton danger :reason="deciding.reason" @click="openDialog('reject')">Rejeitar</VButton>
      <VButton icon="chat" :reason="deciding.reason" @click="openDialog('changes')">Pedir ajuste</VButton>
      <VButton variant="primary" icon="check" :busy="approve.busy.value" :reason="approval.reason" @click="approve.run()">Aprovar versão {{ version }}</VButton>
    </div>
    <p class="muted note">A aprovação é sempre sua. Aprovar torna esta a versão da biblioteca. Exportar é uma ação separada.</p>

    <VDialog :open="dialog.kind !== null" :title="dialog.kind === 'reject' ? `Rejeitar ${version}` : `Pedir ajuste em ${version}`" size="detail" :locked="send.busy.value" @update:open="dialog.kind = null">
      <form :id="`${headingId}-form`" @submit.prevent="send.run()">
        <p v-if="dialog.kind === 'reject'">
          A versão {{ version }} de {{ asset.name }} fica no histórico como rejeitada e não pode mais ser aprovada. A versão aprovada anterior continua valendo.
        </p>
        <p v-else>Diga o que precisa mudar em {{ asset.name }}. A tentativa atual é encerrada e a próxima sai da base intacta, nunca desta candidata.</p>
        <label class="field">
          {{ dialog.kind === 'reject' ? 'Motivo da rejeição (opcional)' : 'O que precisa mudar' }}
          <textarea ref="commentInput" v-model="dialog.comment" rows="4" :maxlength="MAX_COMMENT"></textarea>
        </label>
        <p v-if="dialog.kind === 'changes'" class="muted note">
          {{ regionSummary ? `${regionSummary}.` : 'Nenhuma região marcada. Para apontar um trecho da imagem, feche este diálogo e use "Marcar região".' }}
        </p>
        <p v-if="send.error.value" class="err" role="alert">{{ describeError(send.error.value) }}</p>
      </form>
      <template #actions>
        <VButton :disabled="send.busy.value" @click="dialog.kind = null">Cancelar</VButton>
        <VButton variant="primary" type="submit" :form="`${headingId}-form`" :busy="send.busy.value" :reason="commentReason" :danger="dialog.kind === 'reject'">
          {{ dialog.kind === 'reject' ? 'Rejeitar versão' : 'Enviar pedido de ajuste' }}
        </VButton>
      </template>
    </VDialog>
  </section>
</template>

<style scoped>
.decision h3 {
  margin: 18px 0 8px;
  font-size: 0.92rem;
}
.pendList,
.warnList {
  display: grid;
  gap: 8px;
}
.pendList li {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 0.89rem;
  color: #ffb3a6;
}
.pendList svg {
  width: 16px;
  height: 16px;
  margin-top: 2px;
}
.warnList .info {
  margin: 0;
  display: grid;
  gap: 10px;
  justify-items: start;
}
.warnList p {
  margin: 0;
  color: inherit;
  font-size: 0.89rem;
}
.note {
  font-size: 0.84rem;
  margin: 10px 0 0;
}
.regionNote {
  margin: 14px 0 0;
}
.actions {
  margin-top: 18px;
}
</style>
