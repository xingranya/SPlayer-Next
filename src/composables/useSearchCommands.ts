import type { Component, Ref } from "vue";
import type { HotkeyActionId } from "@shared/types/hotkey";
import type { Track } from "@shared/types/player";
import { HOTKEY_ACTIONS } from "@shared/defaults/hotkeys";
import { SIDEBAR_NAV_META, isNavFeatureOff } from "@/utils/sidebarNav";
import { useSettingsStore } from "@/stores/settings";
import { useSettingsDialog } from "@/settings/useSettingsDialog";
import { usePlaylistStore } from "@/stores/playlist";
import { useUserStore } from "@/stores/user";
import { useStatusStore } from "@/stores/status";
import { useThemeStore } from "@/stores/theme";
import { queue } from "@/stores/queue";
import { dispatch } from "@/core/hotkey/registry";
import { useHotkeyStore } from "@/stores/hotkey";
import { formatAccelerator } from "@shared/utils/accelerator";
import { isMac } from "@/utils/config";
import { matchCommandText } from "@/utils/pinyinMatch";
import { navigateToPlaylist } from "@/utils/navigate";
import { setPlayerExpanded } from "@/services/playerTransition";
import { fetchPlaylist } from "@/apis/playlist/netease";
import * as player from "@/core/player";
import { toast } from "@/composables/useToast";
import type { ThemeMode } from "@/types/theme";
import IconLucideListMusic from "~icons/lucide/list-music";
import IconLucideListOrdered from "~icons/lucide/list-ordered";
import IconLucideMusic from "~icons/lucide/music";
import IconLucideVolume2 from "~icons/lucide/volume-2";
import IconLucidePalette from "~icons/lucide/palette";
import IconLucideSun from "~icons/lucide/sun";
import IconLucideMoon from "~icons/lucide/moon";
import IconLucideMonitor from "~icons/lucide/monitor";
import IconLucideSettings from "~icons/lucide/settings";
import IconLucideCompass from "~icons/lucide/compass";
import IconLucideCommand from "~icons/lucide/command";

type SearchSettingsFn = typeof import("@/settings/searchSettings").searchSettings;

/** 搜索态单分组条数上限 */
const SEARCH_LIMIT = 8;
/** 设置结果条数上限 */
const SETTING_LIMIT = 8;
/** 空词预置各分组上限 */
const PLAYLIST_DEFAULT_LIMIT = 4;
const QUEUE_DEFAULT_LIMIT = 5;
const DEVICE_DEFAULT_LIMIT = 5;
const PAGE_DEFAULT_LIMIT = 4;
const ACTION_DEFAULT_LIMIT = 4;

/** 搜索窗内无意义的动作：面板本身已打开，页内搜索需要页面焦点 */
const EXCLUDED_ACTIONS = new Set<HotkeyActionId>([
  "view.openSearch",
  "view.openCommandPalette",
  "view.searchInPage",
]);

const THEME_MODES: readonly { mode: ThemeMode; icon: Component; keywords: readonly string[] }[] = [
  { mode: "light", icon: IconLucideSun, keywords: ["light", "浅色"] },
  { mode: "dark", icon: IconLucideMoon, keywords: ["dark", "深色"] },
  { mode: "system", icon: IconLucideMonitor, keywords: ["system", "跟随系统"] },
];

/** 命令项 */
export interface SearchCommandItem {
  id: string;
  label: string;
  subtitle?: string;
  icon?: Component;
  /** 已格式化的应用内快捷键 */
  shortcut?: string;
  /** 右侧精简徽章 */
  badge?: string;
  /** 是否为当前活跃状态 */
  active?: boolean;
  /** 是否不可操作 */
  disabled?: boolean;
  /** 是否为本地曲库结果 */
  local?: boolean;
  /** 右侧显示跳转箭头 */
  arrow?: boolean;
  /** 默认执行动作（Enter / 点击） */
  action: () => void;
  /** 次要执行动作（Shift+Enter） */
  secondaryAction?: () => void;
  /** 是否存在次要执行动作 */
  hasSecondaryAction?: boolean;
}

/** 命令分组标识 */
export type CommandCategoryId =
  "all" | "playlists" | "queue" | "devices" | "theme" | "pages" | "actions" | "settings";

/** 命令分组 */
export interface SearchCommandSection {
  kind: string;
  icon: Component;
  label: string;
  items: SearchCommandItem[];
}

/** 命令来源可选配置 */
export interface UseSearchCommandsOptions {
  /** 当前筛选分组，默认 "all" */
  category?: Ref<CommandCategoryId>;
  /** 空关键词时是否返回默认预置命令，默认 true */
  showDefaultsWhenEmpty?: Ref<boolean>;
}

interface PlaylistCandidate {
  id: string;
  title: string;
  owner?: string;
  trackCount?: number;
  source: "local" | "netease";
}

interface ScoredCandidate<T> {
  item: T;
  targets: readonly (string | undefined)[];
}

/**
 * 按关键词对候选命令做拼音/子串匹配、降序排序并截断上限
 * @param candidates - 候选条目与匹配字段
 * @param word - 已规整的命令关键词
 * @param defaultLimit - 空关键词预置上限
 * @param searchLimit - 有关键词时上限
 * @returns 排序与截断后的命令条目
 */
const rankCandidates = <T>(
  candidates: readonly ScoredCandidate<T>[],
  word: string,
  defaultLimit: number,
  searchLimit: number,
): T[] => {
  if (!word) return candidates.slice(0, defaultLimit).map((entry) => entry.item);

  const matched: { item: T; score: number }[] = [];
  for (const entry of candidates) {
    const res = matchCommandText(word, entry.targets);
    if (res.matched && res.score > 0) {
      matched.push({ item: entry.item, score: res.score });
    }
  }
  matched.sort((a, b) => b.score - a.score);
  return matched.slice(0, searchLimit).map((entry) => entry.item);
};

/**
 * 全局命令面板命令源：歌单、播放队列、音频设备、外观主题、页面、操作与设置
 * @param keyword - 去掉前缀「/」并转小写后的命令关键词
 * @param active - 是否处于命令模式
 * @param close - 关闭命令面板
 * @param options - 分组筛选与空词预置配置
 * @returns 过滤后的命令分组与当前可用分组列表
 */
export const useSearchCommands = (
  keyword: Ref<string>,
  active: Ref<boolean>,
  close: () => void,
  options?: UseSearchCommandsOptions,
) => {
  const { t, te } = useI18n();
  const router = useRouter();
  const settingsDialog = useSettingsDialog();
  const hotkey = useHotkeyStore();
  const settings = useSettingsStore();
  const playlistStore = usePlaylistStore();
  const userStore = useUserStore();
  const status = useStatusStore();
  const theme = useThemeStore();

  const category = options?.category ?? ref<CommandCategoryId>("all");
  const showDefaultsWhenEmpty = options?.showDefaultsWhenEmpty ?? ref(true);

  /**
   * 动作当前的应用内快捷键
   * @param id - 动作 ID
   * @returns 格式化后的快捷键，未绑定为空串
   */
  const shortcutOf = (id: HotkeyActionId): string =>
    formatAccelerator(hotkey.bindings[id]?.inApp ?? null, isMac);

  const searchSettings = shallowRef<SearchSettingsFn | null>(null);
  let settingsLoadInFlight = false;
  let playlistLoadRequested = false;
  let deviceRefreshAttempted = false;
  let playlistPlayAbort: AbortController | null = null;
  let playlistPlayRequestId = 0;

  if (getCurrentScope()) {
    onScopeDispose(() => {
      playlistPlayAbort?.abort();
      playlistPlayAbort = null;
    });
  }

  // 异步数据按需在进入命令态时拉取，并做去重防反复轮询
  watch(
    active,
    (isActive) => {
      if (!isActive) return;

      if (!searchSettings.value && !settingsLoadInFlight) {
        settingsLoadInFlight = true;
        import("@/settings/searchSettings")
          .then((mod) => {
            searchSettings.value = mod.searchSettings;
          })
          .catch(() => {})
          .finally(() => {
            settingsLoadInFlight = false;
          });
      }

      if (!playlistStore.initialized && !playlistLoadRequested) {
        playlistLoadRequested = true;
        playlistStore.load().catch(() => {});
      }

      if (status.outputDevices.length === 0 && !deviceRefreshAttempted) {
        deviceRefreshAttempted = true;
        player.refreshDevices().catch(() => {});
      }
    },
    { immediate: true },
  );

  /**
   * 关闭面板后执行动作
   * @param run - 要执行的动作
   * @returns 包装后的点击回调
   */
  const closeThen = (run: () => void) => (): void => {
    close();
    run();
  };

  /**
   * 一键播放指定歌单，连续触发时中止旧请求避免竞态误播
   * @param pl - 目标歌单候选项
   */
  const playPlaylist = async (pl: PlaylistCandidate): Promise<void> => {
    playlistPlayAbort?.abort();
    const controller = new AbortController();
    playlistPlayAbort = controller;
    const requestId = ++playlistPlayRequestId;

    try {
      let tracks: Track[] = [];
      if (pl.source === "local") {
        const detail = await playlistStore.get(pl.id);
        if (controller.signal.aborted || requestId !== playlistPlayRequestId) return;
        tracks = detail?.tracks ?? [];
      } else {
        const accumulated: Track[] = [];
        await fetchPlaylist(pl.id, {
          signal: controller.signal,
          onBatch: (batch) => {
            if (controller.signal.aborted || requestId !== playlistPlayRequestId) return;
            accumulated.push(...batch);
          },
        });
        if (controller.signal.aborted || requestId !== playlistPlayRequestId) return;
        tracks = accumulated;
      }

      if (tracks.length === 0) {
        toast.info(t("nav.commandPlaylistEmpty"));
        return;
      }

      await player.playFrom(tracks, {
        context: {
          provider: pl.source,
          originId: pl.id,
          originType: "playlist",
          originName: pl.title,
        },
      });
    } catch (err) {
      if (controller.signal.aborted || requestId !== playlistPlayRequestId) return;
      console.warn("[CommandPalette] play playlist failed:", err);
      toast.error(t("nav.commandPlaylistPlayFailed"));
    } finally {
      if (playlistPlayAbort === controller) {
        playlistPlayAbort = null;
      }
    }
  };

  const allSections = computed<SearchCommandSection[]>(() => {
    const word = keyword.value.trim().toLowerCase();
    if (!active.value) return [];
    if (!word && !showDefaultsWhenEmpty.value) return [];

    // 1. 歌单（本地 + 登录态自建/收藏去重）
    const playlistList: PlaylistCandidate[] = playlistStore.playlists.map((pl) => ({
      id: pl.id,
      title: pl.title,
      trackCount: pl.trackCount,
      source: "local",
    }));
    if (userStore.isLoggedIn) {
      const seenIds = new Set<string>();
      for (const pl of [...userStore.createdPlaylists, ...userStore.subscribedPlaylists]) {
        if (!pl.id || seenIds.has(pl.id)) continue;
        seenIds.add(pl.id);
        playlistList.push({
          id: pl.id,
          title: pl.name,
          owner: pl.owner,
          trackCount: pl.trackCount,
          source: "netease",
        });
      }
    }
    const playlistItems = rankCandidates(
      playlistList.map<ScoredCandidate<SearchCommandItem>>((pl) => ({
        targets: [pl.title, pl.owner],
        item: {
          id: `playlist-${pl.source}-${pl.id}`,
          label: pl.title,
          subtitle: pl.owner || undefined,
          icon: IconLucideListMusic,
          badge: typeof pl.trackCount === "number" ? String(pl.trackCount) : undefined,
          local: pl.source === "local",
          arrow: true,
          hasSecondaryAction: true,
          action: closeThen(() => {
            navigateToPlaylist(pl.id, { source: pl.source, name: pl.title });
            if (status.isPlayerExpanded) setPlayerExpanded(false);
          }),
          secondaryAction: closeThen(() => {
            void playPlaylist(pl);
          }),
        },
      })),
      word,
      PLAYLIST_DEFAULT_LIMIT,
      SEARCH_LIMIT,
    );

    // 2. 播放队列
    const queueCandidates = queue.value.map<ScoredCandidate<SearchCommandItem>>((track, index) => {
      const artists = track.artists.map((artist) => artist.name).join(" / ");
      return {
        targets: [track.title, artists, track.album?.name],
        item: {
          id: `queue-${index}-${track.id}`,
          label: track.title,
          subtitle: artists || undefined,
          icon: IconLucideMusic,
          active: index === status.currentIndex,
          action: closeThen(() => {
            void player.playAtIndex(index);
          }),
        },
      };
    });
    const queueItems = word
      ? rankCandidates(queueCandidates, word, QUEUE_DEFAULT_LIMIT, SEARCH_LIMIT)
      : (() => {
          const anchor = Math.max(0, status.currentIndex);
          const start = Math.max(
            0,
            Math.min(anchor, Math.max(0, queueCandidates.length - QUEUE_DEFAULT_LIMIT)),
          );
          return queueCandidates
            .slice(start, start + QUEUE_DEFAULT_LIMIT)
            .map((entry) => entry.item);
        })();

    // 3. 音频设备
    const defaultDevice = status.outputDevices.find((device) => device.isDefault);
    const defaultDeviceLabel = defaultDevice
      ? `${t("settings.outputDevice.default")} (${defaultDevice.name})`
      : t("settings.outputDevice.default");
    const deviceCandidates: ScoredCandidate<SearchCommandItem>[] = [
      {
        targets: [defaultDeviceLabel, defaultDevice?.name, "系统默认", "default"],
        item: {
          id: "device-default",
          label: defaultDeviceLabel,
          icon: IconLucideVolume2,
          active: settings.player.outputDevice === null,
          action: closeThen(() => {
            void player.switchDevice(null);
          }),
        },
      },
      ...status.outputDevices.map<ScoredCandidate<SearchCommandItem>>((device) => ({
        targets: [device.name],
        item: {
          id: `device-${device.id}`,
          label: device.name,
          icon: IconLucideVolume2,
          active: settings.player.outputDevice === device.id,
          action: closeThen(() => {
            void player.switchDevice(device.id);
          }),
        },
      })),
    ];
    const deviceItems = rankCandidates(deviceCandidates, word, DEVICE_DEFAULT_LIMIT, SEARCH_LIMIT);

    // 4. 外观主题
    const themeLocked = theme.appearanceStyle === "image";
    const themeItems = rankCandidates(
      THEME_MODES.map<ScoredCandidate<SearchCommandItem>>((entry) => {
        const label = t(`settings.themeMode.${entry.mode}`);
        return {
          targets: [label, ...entry.keywords],
          item: {
            id: `theme-${entry.mode}`,
            label,
            icon: entry.icon,
            active: theme.mode === entry.mode,
            disabled: themeLocked,
            action: () => {
              if (theme.appearanceStyle === "image") return;
              close();
              theme.mode = entry.mode;
            },
          },
        };
      }),
      word,
      THEME_MODES.length,
      THEME_MODES.length,
    );

    // 5. 页面跳转
    const pageItems = rankCandidates(
      Object.values(SIDEBAR_NAV_META)
        .filter((entry) => !isNavFeatureOff(entry, settings.system))
        .map<ScoredCandidate<SearchCommandItem>>((entry) => {
          const label = t(entry.labelKey);
          return {
            targets: [label, entry.key],
            item: {
              id: `page-${entry.key}`,
              label,
              subtitle: entry.key,
              icon: entry.icon,
              arrow: true,
              action: closeThen(() => {
                router.push(entry.key);
                if (status.isPlayerExpanded) setPlayerExpanded(false);
              }),
            },
          };
        }),
      word,
      PAGE_DEFAULT_LIMIT,
      SEARCH_LIMIT,
    );

    // 6. 操作动作
    const actionItems = rankCandidates(
      HOTKEY_ACTIONS.filter((meta) => !EXCLUDED_ACTIONS.has(meta.id)).map<
        ScoredCandidate<SearchCommandItem>
      >((meta) => {
        const label = t(meta.labelKey);
        return {
          targets: [label, meta.id],
          item: {
            id: `action-${meta.id}`,
            label,
            shortcut: shortcutOf(meta.id),
            action: closeThen(() => dispatch(meta.id)),
          },
        };
      }),
      word,
      ACTION_DEFAULT_LIMIT,
      SEARCH_LIMIT,
    );

    // 7. 设置项（仅在输入关键词时展示）
    const settingItems =
      word && searchSettings.value
        ? searchSettings
            .value(
              word,
              (key) => t(key),
              (key) => te(key),
            )
            .slice(0, SETTING_LIMIT)
            .map<SearchCommandItem>((result) => ({
              id: `setting-${result.categoryId}-${result.itemKey}`,
              label: result.label,
              subtitle: result.categoryLabel,
              action: closeThen(() =>
                settingsDialog.show(result.categoryId, result.itemKey, result.parentKeys),
              ),
            }))
        : [];

    return [
      {
        kind: "playlists",
        icon: IconLucideListMusic,
        label: t("nav.searchSection.playlists"),
        items: playlistItems,
      },
      {
        kind: "queue",
        icon: IconLucideListOrdered,
        label: t("nav.searchSection.queue"),
        items: queueItems,
      },
      {
        kind: "devices",
        icon: IconLucideVolume2,
        label: t("nav.searchSection.devices"),
        items: deviceItems,
      },
      {
        kind: "theme",
        icon: IconLucidePalette,
        label: t("nav.searchSection.theme"),
        items: themeItems,
      },
      {
        kind: "pages",
        icon: IconLucideCompass,
        label: t("nav.searchSection.pages"),
        items: pageItems,
      },
      {
        kind: "actions",
        icon: IconLucideCommand,
        label: t("nav.searchSection.actions"),
        items: actionItems,
      },
      {
        kind: "settings",
        icon: IconLucideSettings,
        label: t("settings.title"),
        items: settingItems,
      },
    ].filter((section) => section.items.length > 0);
  });

  const availableCategories = computed<CommandCategoryId[]>(() =>
    allSections.value.map((section) => section.kind as CommandCategoryId),
  );

  const sections = computed<SearchCommandSection[]>(() => {
    const selected = category.value;
    if (selected === "all") return allSections.value;
    return allSections.value.filter((section) => section.kind === selected);
  });

  return { sections, availableCategories };
};
