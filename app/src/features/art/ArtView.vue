<script setup lang="ts">
import { computed, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AssetView } from '@/bridge/types';
import { areaRoute } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import BlobImage from '@/ui/BlobImage.vue';
import DeptMark from '@/ui/DeptMark.vue';
import EmptyState from '@/ui/EmptyState.vue';
import VIcon from '@/ui/VIcon.vue';
import { plural } from '@/ui/format';
import ArtNewAsset from './ArtNewAsset.vue';
import ArtWorkbench from './ArtWorkbench.vue';

/**
 * Direção de Arte. Com uma peça na rota, abre a mesa de trabalho dela (opções, ficha e aprovação).
 * Sem peça, lista as peças do projeto e permite criar uma nova.
 */
const studio = useStudio();
const route = useRoute();
const router = useRouter();

const projectId = computed(() => studio.projectId ?? '');
const assetId = computed(() => (typeof route.params.assetId === 'string' && route.params.assetId ? route.params.assetId : null));
const asset = computed(() => studio.assetById(assetId.value));

const FAMILY_LABEL: Record<AssetView['family'], string> = { slingshot: 'Estilingue', generic: 'Outra peça' };

function open(id: string) {
  void router.push(areaRoute(projectId.value, 'arte', id));
}

/** Resumo do que existe de arte para a peça, com os rótulos de estado vindos do núcleo. */
function summary(item: AssetView): string {
  const sheets = (studio.snapshot?.sheets ?? []).filter((sheet) => sheet.assetId === item.id);
  const current = sheets.find((sheet) => sheet.state === 'draft') ?? sheets.find((sheet) => sheet.id === item.head.activeSheetId);
  if (current) return `Ficha r${current.revision} · ${current.stateLabel}`;
  const count = (studio.snapshot?.concepts ?? []).filter((concept) => concept.assetId === item.id).length;
  return count ? `${plural(count, 'opção', 'opções')} de conceito` : 'Sem opções de conceito';
}

// Sem peça na rota, a peça filtrada no mapa abre direto.
watchEffect(() => {
  const filter = studio.ui.assetFilter;
  if (!assetId.value && filter && studio.assetById(filter) && projectId.value) void router.replace(areaRoute(projectId.value, 'arte', filter));
});
</script>

<template>
  <ArtWorkbench v-if="asset" :key="asset.id" :asset="asset" />

  <div v-else>
    <div class="sectionBar">
      <RouterLink class="link as-button" :to="areaRoute(projectId, 'mapa')"><VIcon name="network" style="width: 15px; height: 15px" />Mapa do estúdio</RouterLink>
    </div>
    <div class="row areaTitle">
      <DeptMark agent="arte" />
      <div class="fill">
        <h1>Direção de Arte</h1>
        <small>Iris · conceito, ficha de medidas e cores, aprovação</small>
      </div>
    </div>

    <EmptyState v-if="assetId" icon="alert" title="Peça não encontrada" text="Esta peça não existe mais neste projeto. Escolha outra peça abaixo." />

    <section class="panel" aria-labelledby="art-pieces">
      <h2 id="art-pieces">Escolha a peça</h2>
      <p v-if="!studio.assets.length" class="muted" style="margin-top: 8px">Este projeto ainda não tem peças. Crie a primeira abaixo para gerar, importar ou esboçar o conceito.</p>
      <ul v-else class="pieceGrid">
        <li v-for="item in studio.assets" :key="item.id">
          <button type="button" class="pieceCard" @click="open(item.id)">
            <span class="pieceThumb">
              <BlobImage v-if="item.thumbDigest" :digest="item.thumbDigest" alt="" :max-side="256" />
              <VIcon v-else name="image" />
            </span>
            <span class="vgroup fill">
              <b class="ellipsis">{{ item.name }}</b>
              <small>{{ FAMILY_LABEL[item.family] }}</small>
              <small>{{ summary(item) }}</small>
            </span>
            <VIcon name="next" />
          </button>
        </li>
      </ul>
    </section>

    <section class="panel" style="margin-top: 16px" aria-labelledby="art-new">
      <h2 id="art-new">Nova peça</h2>
      <ArtNewAsset @created="open($event.id)" />
    </section>
  </div>
</template>

<style scoped>
.pieceGrid {
  list-style: none;
  margin: 14px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  gap: 12px;
}
.pieceCard {
  width: 100%;
  justify-content: flex-start;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #1e1f26;
}
.pieceCard:hover {
  background: #282933;
}
.pieceThumb {
  width: 64px;
  height: 64px;
  flex: none;
  border-radius: 8px;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: #111217;
  color: #8f8ca3;
}
.pieceThumb :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
</style>
