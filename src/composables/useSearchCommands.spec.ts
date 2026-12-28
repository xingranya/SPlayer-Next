import { effectScope, nextTick, ref, shallowRef } from "vue";
import { createPinia, setActivePinia } from "pinia";
import piniaPersistedstate from "pinia-plugin-persistedstate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioDevice, Track } from "@shared/types/player";
import type { PlaylistSummary } from "@shared/types/playlist";
import type { NeteaseUserPlaylist } from "@/apis/user/netease";
import { setQueue, clearQueue } from "@/stores/queue";
import { useStatusStore } from "@/stores/status";
import { useSettingsStore } from "@/stores/settings";
import { useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";
import { usePlaylistStore } from "@/stores/playlist";
import { useSearchCommands, type CommandCategoryId } from "./useSearchCommands";

const routerPushMock = vi.hoisted(() => vi.fn());
const navigateMocks = vi.hoisted(() => ({
  navigateToPlaylist: vi.fn(),
}));
const transitionMocks = vi.hoisted(() => ({
  setPlayerExpanded: vi.fn(),
}));
const playerMocks = vi.hoisted(() => ({
  playFrom: vi.fn(async () => {}),
  playAtIndex: vi.fn(async () => {}),
  switchDevice: vi.fn(async () => {}),
  refreshDevices: vi.fn(async () => {}),
}));
const fetchPlaylistMock = vi.hoisted(() => vi.fn());
const toastMocks = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  show: vi.fn(),
  loading: vi.fn(),
  remove: vi.fn(),
}));
const settingsDialogMocks = vi.hoisted(() => ({
  show: vi.fn(),
}));
const hotkeyDispatchMock = vi.hoisted(() => vi.fn(() => true));
const searchSettingsMock = vi.hoisted(() => vi.fn());

const messages: Record<string, string> = {
  "nav.searchSection.playlists": "歌单",
  "nav.searchSection.queue": "播放队列",
  "nav.searchSection.devices": "音频设备",
  "nav.searchSection.theme": "外观主题",
  "nav.searchSection.pages": "页面",
  "nav.searchSection.actions": "操作",
  "nav.commandPlaylistEmpty": "该歌单暂无歌曲",
  "nav.commandPlaylistPlayFailed": "歌单加载失败，无法播放",
  "nav.home": "首页",
  "nav.library": "音乐库",
  "nav.liked": "我喜欢的音乐",
  "nav.history": "播放历史",
  "nav.download": "下载管理",
  "nav.favorites": "我的收藏",
  "nav.cloud": "我的云盘",
  "nav.streaming": "媒体源",
  "artist.label": "歌手",
  "album.label": "专辑",
  "folder.label": "文件夹",
  "stats.label": "统计",
  "settings.title": "设置",
  "settings.outputDevice.default": "系统默认",
  "settings.themeMode.light": "浅色模式",
  "settings.themeMode.dark": "深色模式",
  "settings.themeMode.system": "跟随系统",
  "settings.hotkeys.actions.togglePlay": "播放 / 暂停",
  "settings.hotkeys.actions.next": "下一首",
  "settings.hotkeys.actions.prev": "上一首",
  "settings.hotkeys.actions.openSettings": "打开设置",
};

vi.mock("vue-i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string) => messages[key] ?? key,
      te: (key: string) => key in messages,
    }),
  };
});

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPushMock }),
}));

vi.mock("@/utils/config", () => ({ isMac: false }));
vi.mock("@/utils/color", () => ({
  generatePalette: vi.fn(() => ({})),
  applyThemeToDOM: vi.fn(),
  extractColorFromImageUrl: vi.fn(async () => null),
  DEFAULT_PRIMARY: "#3b82f6",
  SOLID_PALETTE_LIGHT: {},
  SOLID_PALETTE_DARK: {},
}));
vi.mock("@/utils/navigate", () => navigateMocks);
vi.mock("@/services/playerTransition", () => transitionMocks);
vi.mock("@/core/player", () => playerMocks);
vi.mock("@/apis/playlist/netease", () => ({ fetchPlaylist: fetchPlaylistMock }));
vi.mock("@/composables/useToast", () => ({ toast: toastMocks }));
vi.mock("@/settings/useSettingsDialog", () => ({
  useSettingsDialog: () => settingsDialogMocks,
}));
vi.mock("@/core/hotkey/registry", () => ({
  dispatch: hotkeyDispatchMock,
}));
vi.mock("@/settings/searchSettings", () => ({
  searchSettings: searchSettingsMock,
}));

const makeTrack = (id: string, title: string, artist = "歌手甲"): Track => ({
  id,
  source: "local",
  title,
  artists: [{ name: artist }],
  duration: 180000,
});

const makeLocalPlaylist = (id: string, title: string, trackCount = 10): PlaylistSummary => ({
  id,
  type: "local",
  title,
  trackCount,
  createTime: 1,
  updateTime: 1,
});

const makeOnlinePlaylist = (
  id: string,
  name: string,
  subscribed: boolean,
  owner = "Tester",
): NeteaseUserPlaylist => ({
  id,
  name,
  owner,
  trackCount: 12,
  subscribed,
});

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
};

describe("useSearchCommands", () => {
  const scopes: Array<ReturnType<typeof effectScope>> = [];

  const setupCommands = (
    options?: Parameters<typeof useSearchCommands>[3],
    initialActive = true,
  ) => {
    const keyword = ref("");
    const active = ref(initialActive);
    const close = vi.fn();
    const scope = effectScope();
    scopes.push(scope);
    const result = scope.run(() =>
      options
        ? useSearchCommands(keyword, active, close, options)
        : useSearchCommands(keyword, active, close),
    )!;
    return { keyword, active, close, scope, ...result };
  };

  beforeEach(() => {
    localStorage.clear();
    const pinia = createPinia().use(piniaPersistedstate);
    setActivePinia(pinia);
    clearQueue();

    routerPushMock.mockReset();
    navigateMocks.navigateToPlaylist.mockReset();
    transitionMocks.setPlayerExpanded.mockReset();
    Object.values(playerMocks).forEach((fn) => fn.mockReset().mockResolvedValue(undefined));
    fetchPlaylistMock.mockReset();
    Object.values(toastMocks).forEach((fn) => fn.mockReset());
    settingsDialogMocks.show.mockReset();
    hotkeyDispatchMock.mockReset();
    searchSettingsMock.mockReset().mockImplementation((word: string) =>
      "主题模式".includes(word)
        ? [
            {
              categoryId: "appearance",
              itemKey: "themeMode",
              parentKeys: [],
              label: "主题模式",
              description: "",
              categoryLabel: "外观设置",
            },
          ]
        : [],
    );

    Object.assign(window, {
      api: {
        playlist: {
          list: vi.fn(async () => []),
          get: vi.fn(async () => null),
        },
        config: {
          getAll: vi.fn(async () => ({})),
        },
        desktopLyric: { onConfigChange: vi.fn(() => () => {}) },
        dynamicIsland: { onConfigChange: vi.fn(() => () => {}) },
        window: {
          onDesktopLyricVisibilityChange: vi.fn(() => () => {}),
          onDynamicIslandVisibilityChange: vi.fn(() => () => {}),
          onTaskbarLyricVisibilityChange: vi.fn(() => () => {}),
          isDesktopLyricOpen: vi.fn(async () => false),
          isDynamicIslandOpen: vi.fn(async () => false),
          isTaskbarLyricOpen: vi.fn(async () => false),
        },
      },
    });
  });

  afterEach(() => {
    for (const scope of scopes.splice(0)) {
      scope.stop();
    }
    clearQueue();
  });

  it("歌单直达合并本地与登录在线歌单并去重，Enter 导航且在全屏态收起播放器", () => {
    const playlistStore = usePlaylistStore();
    playlistStore.initialized = true;
    playlistStore.playlists = [makeLocalPlaylist("local-1", "本地最爱", 5)];

    const userStore = useUserStore();
    const status = useStatusStore();
    status.isPlayerExpanded = true;

    // 未登录时仅展示本地歌单
    const { sections, keyword, close } = setupCommands();
    let playlistSection = sections.value.find((s) => s.kind === "playlists");
    expect(playlistSection?.items.map((item) => item.id)).toEqual(["playlist-local-local-1"]);

    // 登录后展示本地 + 在线（自建与收藏按 id 去重，排除无 id 项）
    userStore.profile = { userId: 1001, nickname: "星苒", avatarUrl: "" };
    userStore.subcount = { createdPlaylistCount: 1, subPlaylistCount: 1, artistCount: 0 };
    userStore.playlists = [
      makeOnlinePlaylist("ol-1", "我喜欢的音乐", false, "星苒"),
      makeOnlinePlaylist("ol-1", "重复歌单", true, "星苒"),
      makeOnlinePlaylist("", "无 ID 歌单", true),
      makeOnlinePlaylist("ol-2", "收藏歌单", true, "好友"),
    ];

    keyword.value = "";
    playlistSection = sections.value.find((s) => s.kind === "playlists");
    expect(playlistSection?.items.map((item) => item.id)).toEqual([
      "playlist-local-local-1",
      "playlist-netease-ol-1",
      "playlist-netease-ol-2",
    ]);
    expect(playlistSection?.items[0].badge).toBe("5");
    expect(playlistSection?.items[1].hasSecondaryAction).toBe(true);

    // Enter 默认导航：全屏态下调用 setPlayerExpanded(false)
    playlistSection?.items[1].action();
    expect(close).toHaveBeenCalledOnce();
    expect(navigateMocks.navigateToPlaylist).toHaveBeenCalledWith("ol-1", {
      source: "netease",
      name: "我喜欢的音乐",
    });
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);
  });

  it("歌单 Shift+Enter 一键播放支持本地与在线，并处理中止竞态、空歌单与加载失败", async () => {
    const playlistStore = usePlaylistStore();
    playlistStore.initialized = true;
    playlistStore.playlists = [makeLocalPlaylist("local-1", "本地清单", 2)];

    const userStore = useUserStore();
    userStore.profile = { userId: 1001, nickname: "星苒", avatarUrl: "" };
    userStore.subcount = { createdPlaylistCount: 2, subPlaylistCount: 0, artistCount: 0 };
    userStore.playlists = [
      makeOnlinePlaylist("ol-1", "在线歌单A", false),
      makeOnlinePlaylist("ol-2", "在线歌单B", false),
    ];

    const status = useStatusStore();
    status.isPlayerExpanded = true;

    const getSpy = vi.spyOn(playlistStore, "get").mockResolvedValue({
      id: "local-1",
      type: "playlist",
      source: "local",
      title: "本地清单",
      tracks: [makeTrack("t1", "本地歌曲1")],
      trackCount: 1,
      createTime: 1,
      updateTime: 1,
    });

    const { sections, scope } = setupCommands();
    const items = sections.value.find((s) => s.kind === "playlists")!.items;

    // 1. 本地一键播放：不收起全屏播放器
    items[0].secondaryAction?.();
    await flushMicrotasks();
    expect(getSpy).toHaveBeenCalledWith("local-1");
    expect(playerMocks.playFrom).toHaveBeenCalledWith([expect.objectContaining({ id: "t1" })], {
      context: {
        provider: "local",
        originId: "local-1",
        originType: "playlist",
        originName: "本地清单",
      },
    });
    expect(transitionMocks.setPlayerExpanded).not.toHaveBeenCalled();

    // 2. 连续触发两次在线一键播放，前一次静默中止不误播也不误弹空歌单提示
    playerMocks.playFrom.mockClear();
    let resolveFirst!: () => void;
    let firstSignal!: AbortSignal;
    fetchPlaylistMock
      .mockImplementationOnce(
        async (_id: string, opts: { signal: AbortSignal; onBatch: (tracks: Track[]) => void }) => {
          firstSignal = opts.signal;
          await new Promise<void>((resolve) => {
            resolveFirst = resolve;
          });
          // 模拟 fetchPlaylist 在 signal.aborted 时静默 return
          if (opts.signal.aborted) return;
          opts.onBatch([makeTrack("old-1", "旧歌曲")]);
        },
      )
      .mockImplementationOnce(
        async (_id: string, opts: { signal: AbortSignal; onBatch: (tracks: Track[]) => void }) => {
          opts.onBatch([makeTrack("new-2", "新歌曲")]);
        },
      );

    items[1].secondaryAction?.();
    items[2].secondaryAction?.();
    expect(firstSignal.aborted).toBe(true);
    resolveFirst();
    await flushMicrotasks();

    expect(playerMocks.playFrom).toHaveBeenCalledTimes(1);
    expect(playerMocks.playFrom).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "new-2" })],
      expect.objectContaining({
        context: expect.objectContaining({ originId: "ol-2", provider: "netease" }),
      }),
    );
    expect(toastMocks.info).not.toHaveBeenCalled();

    // 3. 空歌单提示
    fetchPlaylistMock.mockResolvedValueOnce(undefined);
    items[1].secondaryAction?.();
    await flushMicrotasks();
    expect(toastMocks.info).toHaveBeenCalledWith("该歌单暂无歌曲");

    // 4. 非中止异常触发错误提示
    fetchPlaylistMock.mockRejectedValueOnce(new Error("network error"));
    items[1].secondaryAction?.();
    await flushMicrotasks();
    expect(toastMocks.error).toHaveBeenCalledWith("歌单加载失败，无法播放");

    // 5. scope 销毁时中止在途请求
    let pendingSignal!: AbortSignal;
    fetchPlaylistMock.mockImplementationOnce(async (_id: string, opts: { signal: AbortSignal }) => {
      pendingSignal = opts.signal;
      await new Promise(() => {});
    });
    items[1].secondaryAction?.();
    expect(pendingSignal.aborted).toBe(false);
    scope.stop();
    expect(pendingSignal.aborted).toBe(true);
  });

  it("播放队列切播准确标记当前项并在同 track.id 重复入队时传递准确索引", () => {
    const tDup1 = makeTrack("dup-id", "重复曲目");
    const tMid = makeTrack("mid-id", "中间曲目", "歌手乙");
    const tDup2 = makeTrack("dup-id", "重复曲目");
    setQueue([tDup1, tMid, tDup2]);

    const status = useStatusStore();
    status.playIndex = 2;

    const { sections } = setupCommands();
    const queueSection = sections.value.find((s) => s.kind === "queue")!;
    expect(queueSection.items).toHaveLength(3);
    expect(queueSection.items[0].active).toBe(false);
    expect(queueSection.items[2].active).toBe(true);

    queueSection.items[0].action();
    expect(playerMocks.playAtIndex).toHaveBeenCalledWith(0);

    queueSection.items[2].action();
    expect(playerMocks.playAtIndex).toHaveBeenCalledWith(2);
    expect(transitionMocks.setPlayerExpanded).not.toHaveBeenCalled();
  });

  it("音频输出设备列表包含系统默认与设备项，且 refreshDevices 仅在 watch(active) 中触发一次", async () => {
    const status = useStatusStore();
    const settings = useSettingsStore();
    settings.player.outputDevice = "dev-2";

    const devices: AudioDevice[] = [
      { id: "dev-1", name: "Built-in Speakers", isDefault: true },
      { id: "dev-2", name: "USB DAC", isDefault: false },
    ];

    // 初始 inactive：即使读取 sections 也不应触发 refreshDevices
    const { sections, active } = setupCommands(undefined, false);
    expect(sections.value).toEqual([]);
    expect(playerMocks.refreshDevices).not.toHaveBeenCalled();

    // 激活且设备列表为空时触发一次 refreshDevices
    active.value = true;
    await flushMicrotasks();
    expect(playerMocks.refreshDevices).toHaveBeenCalledTimes(1);

    // 反复关闭/打开不再重复轮询
    active.value = false;
    await flushMicrotasks();
    active.value = true;
    await flushMicrotasks();
    expect(playerMocks.refreshDevices).toHaveBeenCalledTimes(1);

    status.outputDevices = devices;
    const devSection = sections.value.find((s) => s.kind === "devices")!;
    expect(devSection.items[0].label).toBe("系统默认 (Built-in Speakers)");
    expect(devSection.items[0].active).toBe(false);
    expect(devSection.items[2].label).toBe("USB DAC");
    expect(devSection.items[2].active).toBe(true);

    devSection.items[0].action();
    expect(playerMocks.switchDevice).toHaveBeenCalledWith(null);

    devSection.items[1].action();
    expect(playerMocks.switchDevice).toHaveBeenCalledWith("dev-1");
  });

  it("外观主题切换支持 3 种模式标记 active，且图片背景模式下全部禁用并禁止修改 mode", () => {
    const theme = useThemeStore();
    theme.mode = "dark";
    theme.appearanceStyle = "solid";

    const { sections } = setupCommands();
    let themeSection = sections.value.find((s) => s.kind === "theme")!;
    expect(themeSection.items.map((item) => item.id)).toEqual([
      "theme-light",
      "theme-dark",
      "theme-system",
    ]);
    expect(themeSection.items[1].active).toBe(true);
    expect(themeSection.items.every((item) => item.disabled === false)).toBe(true);

    themeSection.items[0].action();
    expect(theme.mode).toBe("light");

    // 图片背景模式下禁用主题切换
    theme.appearanceStyle = "image";
    themeSection = sections.value.find((s) => s.kind === "theme")!;
    expect(themeSection.items.every((item) => item.disabled === true)).toBe(true);

    themeSection.items[1].action();
    expect(theme.mode).toBe("light");
  });

  it("支持拼音过滤、上限截断、分组筛选、页面导航收起全屏与旧 3 参签名兼容", async () => {
    const playlistStore = usePlaylistStore();
    playlistStore.initialized = true;
    playlistStore.playlists = Array.from({ length: 12 }, (_, idx) =>
      makeLocalPlaylist(`pl-${idx}`, idx === 10 ? "我喜欢的音乐" : `歌单${idx}`),
    );

    const status = useStatusStore();
    status.isPlayerExpanded = true;

    const category = shallowRef<CommandCategoryId>("all");
    const { keyword, sections, availableCategories } = setupCommands({ category });

    // 空词预置上限：歌单 4 条
    expect(sections.value.find((s) => s.kind === "playlists")?.items).toHaveLength(4);
    expect(availableCategories.value).toContain("playlists");
    expect(availableCategories.value).toContain("theme");
    expect(availableCategories.value).toContain("pages");
    expect(availableCategories.value).toContain("actions");

    // 拼音模糊匹配："wxh" 命中「我喜欢的音乐」与页面「我喜欢的音乐」
    keyword.value = "wxh";
    const plMatches = sections.value.find((s) => s.kind === "playlists")!.items;
    expect(plMatches.map((item) => item.label)).toContain("我喜欢的音乐");

    // 搜索态单分组上限 8 条
    keyword.value = "歌单";
    expect(sections.value.find((s) => s.kind === "playlists")!.items).toHaveLength(8);

    // 分组筛选生效
    keyword.value = "";
    category.value = "pages";
    expect(sections.value.map((s) => s.kind)).toEqual(["pages"]);

    // pages 导航且在全屏态收起播放器
    keyword.value = "sy";
    const pageItem = sections.value[0].items.find((item) => item.id === "page-/");
    expect(pageItem).toBeDefined();
    pageItem!.action();
    expect(routerPushMock).toHaveBeenCalledWith("/");
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    // actions 排除 view.openSearch / view.openCommandPalette / view.searchInPage
    category.value = "actions";
    keyword.value = "view.";
    const actionIds = sections.value.flatMap((s) => s.items.map((item) => item.id));
    expect(actionIds).not.toContain("action-view.openSearch");
    expect(actionIds).not.toContain("action-view.openCommandPalette");
    expect(actionIds).not.toContain("action-view.searchInPage");

    // 设置项仅在有关键词时出现
    category.value = "all";
    keyword.value = "主题模式";
    await vi.waitFor(() => {
      expect(sections.value.some((s) => s.kind === "settings")).toBe(true);
    });

    // 旧 3 参签名调用依然兼容
    const legacy = useSearchCommands(ref("ssms"), ref(true), vi.fn());
    expect(legacy.sections.value.some((s) => s.kind === "theme")).toBe(true);
  });
});
