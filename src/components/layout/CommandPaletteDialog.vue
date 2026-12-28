<script setup lang="ts">
import { useDataStore } from "@/stores/data";
import { useStatusStore } from "@/stores/status";
import { parseMusicLink } from "@/utils/link";
import { dialog } from "@/composables/useDialog";
import { useCommandPalette } from "@/composables/useCommandPalette";
import {
  useSearchCommands,
  type CommandCategoryId,
  type SearchCommandItem,
  type SearchCommandSection,
} from "@/composables/useSearchCommands";
import { useSearchResults } from "@/composables/useSearchResults";
import { setPlayerExpanded } from "@/services/playerTransition";
import IconLucideZap from "~icons/lucide/zap";
import IconLucideCommand from "~icons/lucide/command";
import IconLucideSearch from "~icons/lucide/search";

const CATEGORY_LABEL_KEYS: Record<CommandCategoryId, string> = {
  all: "nav.searchSection.all",
  playlists: "nav.searchSection.playlists",
  queue: "nav.searchSection.queue",
  devices: "nav.searchSection.devices",
  theme: "nav.searchSection.theme",
  pages: "nav.searchSection.pages",
  actions: "nav.searchSection.actions",
  settings: "settings.title",
};

const { t } = useI18n();
const router = useRouter();
const route = useRoute();
const data = useDataStore();
const status = useStatusStore();
const { open: dialogOpen, mode, close } = useCommandPalette();

const searchQuery = ref("");
const activeCategory = ref<CommandCategoryId>("all");
const inputRef = ref<{ focus: () => void } | null>(null);

const trimmedQuery = computed(() => searchQuery.value.trim());

/** 命令引擎启用条件：全局命令模式或搜索模式输入前导「/」 */
const isCommand = computed(() => mode.value === "command" || trimmedQuery.value.startsWith("/"));

/** 命令关键词：剥离前导「/」后规整为小写 */
const commandKeyword = computed(() =>
  (trimmedQuery.value.startsWith("/") ? trimmedQuery.value.slice(1) : trimmedQuery.value)
    .trim()
    .toLowerCase(),
);

const showDefaultsWhenEmpty = computed(() => mode.value === "command");

const { sections: commandSections, availableCategories } = useSearchCommands(
  commandKeyword,
  isCommand,
  close,
  {
    category: activeCategory,
    showDefaultsWhenEmpty,
  },
);

const { resultSections, playedSections, loadPlayedTracks, openResource } = useSearchResults(
  trimmedQuery,
  close,
);

/** 可用分组筛选标签列表 */
const filterCategories = computed<CommandCategoryId[]>(() => ["all", ...availableCategories.value]);

// 选中具体分组后继续输入导致该分组消失时，自动回退为全部分组防空列表锁死
watch(availableCategories, (categories) => {
  if (activeCategory.value !== "all" && !categories.includes(activeCategory.value)) {
    activeCategory.value = "all";
  }
});

/** 音乐链接检测 */
const parsedLink = computed(() => parseMusicLink(trimmedQuery.value));

/** 输入框占位文案 */
const inputPlaceholder = computed(() =>
  mode.value === "command" ? t("nav.commandPlaceholder") : t("nav.searchCommandHint"),
);

/**
 * 提交关键词并跳转搜索页，全屏播放器展开时同步收起
 * @param raw - 输入的搜索关键词
 */
const submit = (raw: string): void => {
  const word = raw.trim();
  if (!word) return;
  data.addSearchHistory(word);
  router.push({
    name: "search",
    query: {
      q: word,
      ...(route.name === "search"
        ? {
            platform: route.query.platform,
            plugin: route.query.plugin,
            source: route.query.source,
          }
        : {}),
    },
  });
  if (status.isPlayerExpanded) setPlayerExpanded(false);
  close();
};

const onSubmit = (): void => submit(trimmedQuery.value);

/** 二次确认后清空搜索历史 */
const onClearHistory = async (): Promise<void> => {
  const ok = await dialog.confirm({
    title: t("nav.searchSection.history"),
    content: t("nav.searchHistoryClearConfirm"),
    type: "warning",
  });
  if (ok) data.clearSearchHistory();
};

/** 快捷跳转：识别到的音乐链接与搜索当前关键词 */
const quickSection = computed<SearchCommandSection>(() => {
  const link = parsedLink.value;
  return {
    kind: "quick",
    icon: IconLucideZap,
    label: t("nav.searchSection.quick"),
    items: [
      ...(link
        ? [
            {
              id: "parsed-link",
              label: t(`nav.link.${link.type}`, { id: link.id }),
              arrow: true,
              action: () => openResource(link.type, link.id, link.source),
            },
          ]
        : []),
      {
        id: "quick",
        label: t("nav.searchGoto", { keyword: trimmedQuery.value }),
        arrow: true,
        action: onSubmit,
      },
    ],
  };
});

/** 列表分组：命令模式为命令引擎输出，有输入为快捷跳转与搜索结果，否则为播放记录 */
const listSections = computed<SearchCommandSection[]>(() => {
  if (isCommand.value) return commandSections.value;
  if (trimmedQuery.value) return [quickSection.value, ...resultSections.value];
  return playedSections.value;
});

/** 占位提示：命令无匹配，或搜索默认视图无播放记录 */
const placeholder = computed(() => {
  if (isCommand.value) {
    if (commandSections.value.length > 0) return null;
    return {
      icon: IconLucideCommand,
      text:
        commandKeyword.value || mode.value === "command"
          ? t("nav.commandEmpty")
          : t("nav.searchCommandTip"),
    };
  }
  if (trimmedQuery.value || playedSections.value.length > 0) return null;
  return { icon: IconLucideSearch, text: t("nav.searchCommandHint") };
});

const bodyRef = ref<HTMLElement | null>(null);
const bodyHeight = ref<number | null>(null);
let measureRafId = 0;

useResizeObserver(bodyRef, (entries) => {
  if (bodyHeight.value === null) return;
  const next = entries[0]?.borderBoxSize?.[0]?.blockSize;
  if (next != null) bodyHeight.value = next;
});

const bodyStyle = computed(() =>
  bodyHeight.value !== null ? { height: `${bodyHeight.value}px` } : undefined,
);

const activeIndex = ref(-1);

/** 键盘上下导航条目：搜索默认视图包含历史标签在前，其余为分组条目 */
const keyboardItems = computed<SearchCommandItem[]>(() => [
  ...(!isCommand.value && !trimmedQuery.value
    ? data.searchHistory.map((word) => ({
        id: `history-${word}`,
        label: word,
        action: () => submit(word),
      }))
    : []),
  ...listSections.value.flatMap((sec) => sec.items),
]);

watch(keyboardItems, () => {
  activeIndex.value = -1;
});

/** 当前高亮或首个可执行的命令项，用于判断是否展示次要按键提示 */
const activeOrFirstItem = computed(() => {
  const items = keyboardItems.value;
  if (activeIndex.value >= 0 && activeIndex.value < items.length) {
    const selected = items[activeIndex.value];
    return selected && !selected.disabled ? selected : undefined;
  }
  return isCommand.value ? items.find((item) => !item.disabled) : undefined;
});

/** 底部按键提示 */
const footerHints = computed(() => [
  { keys: "↑↓", label: t("nav.searchFooter.select") },
  { keys: "↵", label: t("nav.searchFooter.run") },
  ...(isCommand.value && availableCategories.value.length > 0
    ? [{ keys: "Tab", label: t("nav.searchFooter.filter") }]
    : []),
  ...(isCommand.value && activeOrFirstItem.value?.hasSecondaryAction
    ? [{ keys: "Shift+↵", label: t("nav.searchFooter.playPlaylist") }]
    : []),
  ...(isCommand.value ? [] : [{ keys: "/", label: t("nav.searchFooter.command") }]),
  {
    keys: "Esc",
    label: mode.value === "search" && isCommand.value ? t("common.back") : t("common.close"),
  },
]);

const isActive = (id: string): boolean =>
  activeIndex.value >= 0 && keyboardItems.value[activeIndex.value]?.id === id;

const scrollToActive = async (): Promise<void> => {
  await nextTick();
  const id = keyboardItems.value[activeIndex.value]?.id;
  if (!id) return;
  bodyRef.value
    ?.querySelector(`[data-search-id="${CSS.escape(id)}"]`)
    ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
};

/**
 * 移动高亮索引并跳过禁用条目
 * @param step - 移动方向（1 为向下，-1 为向上）
 */
const moveActiveIndex = (step: 1 | -1): void => {
  const items = keyboardItems.value;
  const count = items.length;
  if (count === 0) return;

  let next =
    activeIndex.value < 0 ? (step > 0 ? 0 : count - 1) : (activeIndex.value + step + count) % count;

  for (let i = 0; i < count; i++) {
    if (!items[next]?.disabled) {
      activeIndex.value = next;
      void scrollToActive();
      return;
    }
    next = (next + step + count) % count;
  }
};

/**
 * 切换命令分组筛选并重置高亮位置
 * @param category - 目标分组标识
 */
const selectCategory = (category: CommandCategoryId): void => {
  activeCategory.value = category;
  activeIndex.value = -1;
  void nextTick(() => inputRef.value?.focus());
};

/**
 * 点击条目时忽略禁用项并触发对应动作
 * @param entry - 命令或搜索条目
 */
const onItemClick = (entry: SearchCommandItem): void => {
  if (entry.disabled) return;
  entry.action();
};

/**
 * 在命令态下按方向循环切换分组筛选
 * @param step - 切换方向（1 为下一组，-1 为上一组）
 */
const cycleCategory = (step: 1 | -1): void => {
  const categories = filterCategories.value;
  if (categories.length <= 1) return;
  const currentIdx = categories.indexOf(activeCategory.value);
  const baseIdx = currentIdx < 0 ? 0 : currentIdx;
  activeCategory.value = categories[(baseIdx + step + categories.length) % categories.length];
  activeIndex.value = -1;
};

/**
 * 处理输入框与弹窗键盘导航
 * @param e - 键盘事件
 */
const onKeydown = (e: KeyboardEvent): void => {
  const count = keyboardItems.value.length;
  if (e.key === "Escape") {
    if (e.isComposing) return;
    if (mode.value === "search" && isCommand.value) {
      // 搜索态下输入 / 触发命令模式时，Esc 仅清空输入退回搜索态并保持输入框聚焦
      e.preventDefault();
      searchQuery.value = "";
      activeCategory.value = "all";
      void nextTick(() => inputRef.value?.focus());
      return;
    }
    e.preventDefault();
    close();
    return;
  }

  if (e.key === "Tab") {
    if (!isCommand.value) return;
    e.preventDefault();
    cycleCategory(e.shiftKey ? -1 : 1);
    return;
  }

  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    moveActiveIndex(e.key === "ArrowDown" ? 1 : -1);
    return;
  }

  if (e.key === "Enter") {
    if (e.isComposing) return;
    e.preventDefault();
    if (activeIndex.value >= 0 && activeIndex.value < count) {
      const selected = keyboardItems.value[activeIndex.value];
      if (!selected || selected.disabled) return;
      if (e.shiftKey && isCommand.value) {
        (selected.secondaryAction ?? selected.action)();
      } else {
        selected.action();
      }
    } else if (isCommand.value) {
      const firstEnabled = keyboardItems.value.find((item) => !item.disabled);
      if (!firstEnabled) return;
      if (e.shiftKey) {
        (firstEnabled.secondaryAction ?? firstEnabled.action)();
      } else {
        firstEnabled.action();
      }
    } else {
      onSubmit();
    }
  }
};

/**
 * 当焦点不在输入框但位于面板内时，搜索态的 / 命令模式按 Esc 仍回退至搜索态
 * @param e - 键盘事件
 */
const onContainerEscape = (e: KeyboardEvent): void => {
  if (e.isComposing || mode.value !== "search" || !isCommand.value) return;
  e.preventDefault();
  searchQuery.value = "";
  activeCategory.value = "all";
  void nextTick(() => inputRef.value?.focus());
};

/** 复位内部状态并取消未完成的帧测量 */
const resetDialogState = (): void => {
  if (measureRafId) {
    cancelAnimationFrame(measureRafId);
    measureRafId = 0;
  }
  bodyHeight.value = null;
  activeIndex.value = -1;
  activeCategory.value = "all";
  searchQuery.value = "";
};

watch(trimmedQuery, (kw, prev) => {
  if (!kw || prev) return;
  // 从空输入切入检索时锁定起手高度，避免内容等高时 ResizeObserver 不触发
  bodyHeight.value = bodyRef.value?.offsetHeight ?? 0;
  if (measureRafId) cancelAnimationFrame(measureRafId);
  measureRafId = requestAnimationFrame(() => {
    measureRafId = 0;
    if (bodyRef.value) {
      bodyHeight.value = bodyRef.value.offsetHeight;
    }
  });
});

watch(dialogOpen, (open) => {
  if (open) {
    searchQuery.value = "";
    activeCategory.value = "all";
    activeIndex.value = -1;
    if (mode.value === "search") void loadPlayedTracks();
    void nextTick(() => inputRef.value?.focus());
  } else {
    // 兜底复位 mode，防止外部直接修改 status.searchOpen 后残留 command 状态
    mode.value = "search";
    resetDialogState();
  }
});

// 从搜索态通过快捷键切入命令态时清空输入、复位筛选并重新聚焦
watch(mode, (nextMode, prevMode) => {
  if (dialogOpen.value && nextMode === "command" && prevMode === "search") {
    searchQuery.value = "";
    activeCategory.value = "all";
    activeIndex.value = -1;
    void nextTick(() => inputRef.value?.focus());
  }
});

onBeforeUnmount(() => {
  resetDialogState();
});
</script>

<template>
  <SDialog
    v-model:open="dialogOpen"
    :closable="false"
    :content-style="{ padding: 0 }"
    width="560px"
    top="12vh"
  >
    <div class="flex flex-col" @keydown.escape="onContainerEscape">
      <!-- 顶栏：输入框 -->
      <div class="px-4 pt-4 pb-3">
        <NavSearchInput
          ref="inputRef"
          v-model="searchQuery"
          :placeholder="inputPlaceholder"
          @keydown="onKeydown"
          @search="submit"
        />
      </div>
      <!-- 分组筛选胶囊条 -->
      <div
        v-if="isCommand && availableCategories.length > 0"
        class="px-4 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
      >
        <button
          v-for="cat in filterCategories"
          :key="cat"
          type="button"
          :data-category-pill="cat"
          :aria-pressed="activeCategory === cat"
          class="shrink-0 h-6 px-2.5 rounded-full text-xs font-medium transition-colors duration-150 cursor-pointer border-none"
          :class="
            activeCategory === cat
              ? 'bg-primary text-on-primary'
              : 'bg-on-surface/8 text-on-surface-variant hover:bg-on-surface/14 hover:text-on-surface'
          "
          @mousedown.prevent
          @click="selectCategory(cat)"
        >
          {{ t(CATEGORY_LABEL_KEYS[cat]) }}
        </button>
      </div>
      <div class="overflow-hidden transition-[height] duration-300 ease-out" :style="bodyStyle">
        <div
          ref="bodyRef"
          class="max-h-[65vh] overflow-y-auto px-4 pb-4 flex flex-col gap-4"
          @mousemove="activeIndex = -1"
        >
          <!-- 历史 -->
          <div
            v-if="!isCommand && !trimmedQuery && data.searchHistory.length > 0"
            class="flex flex-col gap-2"
          >
            <div class="px-2 flex items-center justify-between">
              <div class="flex items-center gap-1.5 text-sm font-medium text-primary">
                <IconLucideHistory class="size-4" />
                <span>{{ t("nav.searchSection.history") }}</span>
              </div>
              <SButton variant="ghost" size="tiny" circle @click="onClearHistory">
                <template #icon><IconLucideTrash2 /></template>
              </SButton>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <STag
                v-for="word in data.searchHistory"
                :key="word"
                type="default"
                round
                closable
                class="max-w-50 cursor-pointer hover:bg-on-surface/20 transition-colors duration-200"
                :class="{ 'bg-on-surface/20': isActive(`history-${word}`) }"
                :data-search-id="`history-${word}`"
                @click="submit(word)"
                @close="data.removeSearchHistory(word)"
              >
                <span class="truncate">{{ word }}</span>
              </STag>
            </div>
          </div>
          <!-- 快捷跳转与搜索结果 / 命令 / 播放记录 -->
          <div v-for="sec in listSections" :key="sec.kind" class="flex flex-col gap-1.5">
            <div class="px-2 flex items-center gap-1.5 text-sm font-medium text-primary">
              <component :is="sec.icon" class="size-4" />
              <span>{{ sec.label }}</span>
            </div>
            <div
              v-for="entry in sec.items"
              :key="entry.id"
              class="min-w-0 flex items-center gap-2.5 px-2 py-1.5 rounded-lg transition-colors duration-200"
              :class="[
                entry.disabled
                  ? 'opacity-45 cursor-not-allowed'
                  : 'cursor-pointer hover:bg-on-surface/5',
                isActive(entry.id) && !entry.disabled ? 'bg-on-surface/8' : '',
              ]"
              :data-search-id="entry.id"
              :data-disabled="entry.disabled ? 'true' : undefined"
              :data-active="entry.active ? 'true' : undefined"
              :aria-disabled="entry.disabled || undefined"
              @click="onItemClick(entry)"
            >
              <component
                :is="entry.icon"
                v-if="entry.icon"
                class="size-4 shrink-0"
                :class="entry.active ? 'text-primary' : 'text-on-surface-variant'"
              />
              <div class="flex-1 min-w-0 flex flex-col leading-tight">
                <div class="min-w-0 flex items-center gap-1.5">
                  <span
                    class="truncate text-sm"
                    :class="entry.active ? 'text-primary font-medium' : 'text-on-surface'"
                  >
                    {{ entry.label }}
                  </span>
                  <STag v-if="entry.local" size="tiny" type="default" class="shrink-0">
                    {{ t("collection.scope.local") }}
                  </STag>
                </div>
                <span v-if="entry.subtitle" class="truncate text-xs text-on-surface-variant">
                  {{ entry.subtitle }}
                </span>
              </div>
              <STag v-if="entry.badge" size="tiny" type="default" class="shrink-0 tabular-nums">
                {{ entry.badge }}
              </STag>
              <STag v-if="entry.shortcut" size="small" type="default" class="shrink-0">
                {{ entry.shortcut }}
              </STag>
              <IconLucideCheck v-if="entry.active" class="size-4 shrink-0 text-primary" />
              <IconLucideArrowRight
                v-if="entry.arrow"
                class="size-4 shrink-0 text-on-surface-variant"
              />
            </div>
          </div>
          <div v-if="placeholder" class="py-10 text-center text-on-surface-variant/50">
            <component :is="placeholder.icon" class="size-10 mx-auto mb-2 opacity-30" />
            <div class="text-sm">{{ placeholder.text }}</div>
          </div>
        </div>
      </div>
      <!-- 底部按键提示 -->
      <SDivider />
      <div class="px-4 py-2.5 flex items-center gap-4 text-xs text-on-surface-variant">
        <div v-for="hint in footerHints" :key="hint.keys" class="flex items-center gap-1.5">
          <STag size="tiny" type="default">{{ hint.keys }}</STag>
          <span>{{ hint.label }}</span>
        </div>
      </div>
    </div>
  </SDialog>
</template>
