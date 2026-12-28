<script setup lang="ts">
import { useCommandPalette } from "@/composables/useCommandPalette";

const { t } = useI18n();
const { openSearch } = useCommandPalette();
const recognitionOpen = ref(false);
</script>

<template>
  <!-- 搜索框触发器与听歌识曲 -->
  <div class="flex items-center gap-2 shrink-0">
    <div
      role="button"
      :aria-label="t('nav.searchPlaceholder')"
      class="app-no-drag w-60 lt-compact:w-40 lt-md:w-10 h-10 px-4 lt-md:px-0 cursor-pointer flex items-center lt-md:justify-center gap-2 rounded-full border border-solid bg-on-surface/3 border-on-surface/15 hover:bg-on-surface/10 hover:border-on-surface/25 transition-colors duration-250 select-none"
      @click="openSearch"
      @contextmenu.prevent="openSearch"
      @mousedown.prevent
    >
      <IconLucideSearch class="size-4 text-on-surface-variant/50 shrink-0" />
      <span class="flex-1 min-w-0 truncate text-base text-on-surface-variant/40 lt-md:hidden">
        {{ t("nav.searchPlaceholder") }}
      </span>
    </div>
    <SButton
      class="app-no-drag shrink-0"
      variant="tertiary"
      circle
      :size="40"
      :icon-size="20"
      @click="recognitionOpen = true"
    >
      <template #icon><IconLucideAudioWaveform /></template>
    </SButton>
  </div>
  <!-- 听歌识曲 -->
  <RecognitionDialog v-model:open="recognitionOpen" />
</template>
