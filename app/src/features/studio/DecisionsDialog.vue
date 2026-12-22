<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import type { PendingDecision } from '@/bridge/types';
import { routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import DeptMark from '@/ui/DeptMark.vue';
import VDialog from '@/ui/VDialog.vue';
import VIcon from '@/ui/VIcon.vue';

/** Decisões que dependem do diretor, vindas do snapshot. Cada uma leva direto à tela onde se decide. */
defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const studio = useStudio();
const router = useRouter();
const decisions = computed<PendingDecision[]>(() => studio.snapshot?.decisions ?? []);

function go(decision: PendingDecision) {
  emit('update:open', false);
  if (studio.projectId) void router.push(routeFor(studio.projectId, decision.route));
}
</script>

<template>
  <VDialog :open="open" title="Decisões com você" size="detail" @update:open="emit('update:open', $event)">
    <p v-if="!decisions.length">Nenhuma decisão pendente. Quando uma peça precisar de você, ela aparece aqui e no mapa do estúdio.</p>
    <ul v-else class="stack" style="gap: 10px">
      <li v-for="decision in decisions" :key="decision.id">
        <button type="button" class="option" @click="go(decision)">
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
  </VDialog>
</template>
