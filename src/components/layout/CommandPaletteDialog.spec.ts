import { defineComponent, h, nextTick, ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import piniaPersistedstate from "pinia-plugin-persistedstate";
import { createI18n } from "vue-i18n";
import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCN from "@/i18n/locales/zh-CN.json";
import enUS from "@/i18n/locales/en-US.json";
import { useCommandPalette } from "@/composables/useCommandPalette";
import { useSearchResults } from "@/composables/useSearchResults";
import { useDataStore } from "@/stores/data";
import { usePlaylistStore } from "@/stores/playlist";
import { useStatusStore } from "@/stores/status";
import { useThemeStore } from "@/stores/theme";
import SDialog from "@/components/ui/SDialog.vue";
import SInput from "@/components/ui/SInput.vue";
import STag from "@/components/ui/STag.vue";
import SButton from "@/components/ui/SButton.vue";
import NavSearch from "./NavSearch.vue";
import NavSearchInput from "./NavSearchInput.vue";
import CommandPaletteDialog from "./CommandPaletteDialog.vue";
import MainLayout from "@/layouts/MainLayout.vue";
import type { Track } from "@shared/types/player";

const routerPushMock = vi.hoisted(() => vi.fn());
const currentRoute = vi.hoisted(() => ({
  name: "home",
  path: "/",
  fullPath: "/",
  query: {} as Record<string, string>,
  matched: [] as Array<{ path: string }>,
}));

const navigateMocks = vi.hoisted(() => ({
  navigateToPlaylist: vi.fn(),
  navigateToArtist: vi.fn(),
  navigateToAlbum: vi.fn(),
}));

const transitionMocks = vi.hoisted(() => ({
  setPlayerExpanded: vi.fn(),
  fullPlayerReady: { value: false },
  playerTransitionActive: { value: false },
  cancelPlayerTransition: vi.fn(),
}));

const coverTransitionMocks = vi.hoisted(() => ({
  coverTransitionActive: { value: false },
  installCoverTransitions: vi.fn(() => () => {}),
}));

const playerMocks = vi.hoisted(() => ({
  playNow: vi.fn(async () => {}),
  playFrom: vi.fn(async () => {}),
  playAtIndex: vi.fn(async () => {}),
  switchDevice: vi.fn(async () => {}),
  refreshDevices: vi.fn(async () => {}),
}));

const fetchPlaylistMock = vi.hoisted(() => vi.fn());
const getSearchSuggestMock = vi.hoisted(() =>
  vi.fn(async () => ({ songs: [], albums: [], artists: [], playlists: [] })),
);
const songsByIdsMock = vi.hoisted(() => vi.fn(async (): Promise<Track[]> => []));
const toastMocks = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  show: vi.fn(),
  loading: vi.fn(),
  remove: vi.fn(),
}));
const settingsDialogMocks = vi.hoisted(() => ({ show: vi.fn() }));
const dialogConfirmMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPushMock }),
  useRoute: () => currentRoute,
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
vi.mock("@/services/playerTransition", async () => {
  const { shallowRef, computed } = await import("vue");
  const fullPlayerReady = shallowRef(false);
  const playerTransitionActive = computed(() => false);
  return {
    fullPlayerReady,
    playerTransitionActive,
    setPlayerExpanded: transitionMocks.setPlayerExpanded,
    cancelPlayerTransition: transitionMocks.cancelPlayerTransition,
  };
});
vi.mock("@/services/coverTransition", async () => {
  const { shallowRef } = await import("vue");
  return {
    coverTransitionActive: shallowRef(false),
    installCoverTransitions: coverTransitionMocks.installCoverTransitions,
  };
});
vi.mock("@/core/player", () => playerMocks);
vi.mock("@/apis/playlist/netease", () => ({ fetchPlaylist: fetchPlaylistMock }));
vi.mock("@/apis/search/suggest", () => ({ getSearchSuggest: getSearchSuggestMock }));
vi.mock("@/apis/song/netease", () => ({ songsByIds: songsByIdsMock }));
vi.mock("@/composables/useToast", () => ({ toast: toastMocks }));
vi.mock("@/composables/useDialog", () => ({ dialog: { confirm: dialogConfirmMock } }));
vi.mock("@/composables/useCopyText", () => ({ useCopyText: () => ({ copy: vi.fn() }) }));
vi.mock("@/composables/useOrpheusProtocol", () => ({ useOrpheusProtocol: vi.fn() }));
vi.mock("@/composables/useExternalFileHandler", () => ({ useExternalFileHandler: vi.fn() }));
vi.mock("@/composables/useResponsiveLayout", async () => {
  const { ref } = await import("vue");
  return { useResponsiveLayout: () => ({ sidebarCollapsed: ref(false) }) };
});
vi.mock("@/composables/useRouteScrollMemory", () => ({
  useRouteScrollMemory: () => ({
    getSavedScrollTop: vi.fn(() => 0),
    saveScrollTop: vi.fn(),
  }),
}));
vi.mock("@/settings/useSettingsDialog", () => ({
  useSettingsDialog: () => settingsDialogMocks,
}));
vi.mock("@/core/hotkey/registry", () => ({
  dispatch: vi.fn(() => true),
}));

const makeTrack = (id: string, title: string): Track => ({
  id,
  source: "local",
  title,
  artists: [{ name: "测试歌手" }],
  duration: 180000,
});

const IconStub = defineComponent({
  name: "IconStub",
  render: () => h("span", { class: "icon-stub" }),
});

const SimpleWrapStub = defineComponent({
  name: "SimpleWrapStub",
  render() {
    return h("div", this.$slots.default?.());
  },
});

const DialogRootStub = defineComponent({
  name: "DialogRootStub",
  props: { open: Boolean, modal: Boolean },
  emits: ["update:open"],
  render() {
    return h("div", { "data-dialog-root": "" }, this.$slots.default?.());
  },
});

const flushAsync = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
  await nextTick();
};

const createTestI18n = () =>
  createI18n({
    legacy: false,
    locale: "zh-CN",
    messages: { "zh-CN": zhCN, "en-US": enUS },
    missingWarn: false,
    fallbackWarn: false,
  });

const mountPalette = () => {
  const i18n = createTestI18n();
  const wrapper = mount(CommandPaletteDialog, {
    attachTo: document.body,
    global: {
      plugins: [i18n],
      components: {
        SDialog,
        NavSearchInput,
        SInput,
        STag,
        SButton,
      },
      stubs: {
        SDivider: { template: "<hr />" },
        SLoading: { template: "<span />" },
        SContextMenu: SimpleWrapStub,
        DialogRoot: DialogRootStub,
        DialogPortal: SimpleWrapStub,
        DialogOverlay: { template: "<div data-dialog-overlay><slot /></div>" },
        DialogContent: {
          inheritAttrs: true,
          template: '<div data-dialog-content v-bind="$attrs"><slot /></div>',
        },
        DialogTitle: SimpleWrapStub,
        DialogDescription: SimpleWrapStub,
        DialogClose: SimpleWrapStub,
        DialogTrigger: SimpleWrapStub,
        IconLucideSearch: IconStub,
        IconLucideHistory: IconStub,
        IconLucideTrash2: IconStub,
        IconLucideCheck: IconStub,
        IconLucideArrowRight: IconStub,
        IconLucideX: IconStub,
      },
    },
  });
  return wrapper;
};

describe("CommandPaletteDialog", () => {
  const wrappers: VueWrapper[] = [];
  let pinia: ReturnType<typeof createPinia>;

  const trackWrapper = (w: VueWrapper) => {
    wrappers.push(w);
    return w;
  };

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    pinia = createPinia().use(piniaPersistedstate);
    setActivePinia(pinia);

    routerPushMock.mockReset();
    navigateMocks.navigateToPlaylist.mockReset();
    navigateMocks.navigateToArtist.mockReset();
    navigateMocks.navigateToAlbum.mockReset();
    transitionMocks.setPlayerExpanded.mockReset();
    Object.values(playerMocks).forEach((fn) => fn.mockReset().mockResolvedValue(undefined));
    fetchPlaylistMock.mockReset();
    getSearchSuggestMock.mockReset().mockResolvedValue({
      songs: [],
      albums: [],
      artists: [],
      playlists: [],
    });
    songsByIdsMock.mockReset().mockResolvedValue([]);
    Object.values(toastMocks).forEach((fn) => fn.mockReset());
    dialogConfirmMock.mockReset().mockResolvedValue(true);

    Object.assign(window, {
      api: {
        stats: {
          getRecentTracks: vi.fn(async () => [makeTrack("recent-1", "最近播放歌曲")]),
          getTopTracks: vi.fn(async () => [
            { track: makeTrack("repeat-1", "反复聆听歌曲"), playCount: 4 },
          ]),
        },
        library: {
          quickSearch: vi.fn(async () => ({
            success: true,
            data: { tracks: [], albums: [], artists: [] },
          })),
        },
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
          setPlayerExpanded: vi.fn(),
          onDesktopLyricVisibilityChange: vi.fn(() => () => {}),
          onDynamicIslandVisibilityChange: vi.fn(() => () => {}),
          onTaskbarLyricVisibilityChange: vi.fn(() => () => {}),
          isDesktopLyricOpen: vi.fn(async () => false),
          isDynamicIslandOpen: vi.fn(async () => false),
          isTaskbarLyricOpen: vi.fn(async () => false),
        },
      },
    });

    const playlistStore = usePlaylistStore();
    playlistStore.initialized = true;
    playlistStore.playlists = [
      {
        id: "pl-1",
        type: "local",
        title: "我喜欢的歌单",
        trackCount: 8,
        createTime: 1,
        updateTime: 1,
      },
    ];

    useCommandPalette().close();
  });

  afterEach(() => {
    for (const w of wrappers.splice(0)) {
      w.unmount();
    }
    useCommandPalette().close();
    document.body.innerHTML = "";
  });

  it("区分搜索态与命令态，支持 / 与 Esc 退回、前导 / 剥离、切态清空与外部关窗复位", async () => {
    const palette = useCommandPalette();
    const status = useStatusStore();
    const data = useDataStore();
    data.addSearchHistory("周杰伦");

    const wrapper = trackWrapper(mountPalette());

    // 1. openSearch() 进入搜索态，空输入展示历史与播放记录
    palette.openSearch();
    await flushAsync();

    const input = wrapper.get("input");
    expect(input.attributes("placeholder")).toBe(zhCN.nav.searchCommandHint);
    expect(wrapper.text()).toContain("周杰伦");
    expect(wrapper.text()).toContain("最近播放歌曲");
    expect(wrapper.text()).toContain("反复聆听歌曲");

    // 2. 搜索态输入 / 临时进入命令态，按 Esc 清空退回搜索态并保留焦点
    await input.setValue("/ssms");
    await flushAsync();
    expect(wrapper.text()).toContain(zhCN.settings.themeMode.dark);

    await input.trigger("keydown", { key: "Escape" });
    await flushAsync();
    expect(status.searchOpen).toBe(true);
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(input.element);
    expect(wrapper.text()).toContain("周杰伦");

    // 3. 搜索态输入文字后调用 toggleCommandPalette() 切入命令态，清空输入并聚焦
    await input.setValue("临时搜索词");
    await flushAsync();
    palette.toggleCommandPalette();
    await flushAsync();
    expect(palette.mode.value).toBe("command");
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(input.attributes("placeholder")).toBe(zhCN.nav.commandPlaceholder);
    expect(document.activeElement).toBe(input.element);

    // 4. 直接打开命令态无需 / 即展示预置命令分组；误输入前导 / 自动剥离匹配
    palette.close();
    await flushAsync();
    palette.openCommandPalette();
    await flushAsync();
    expect(wrapper.text()).toContain(zhCN.nav.searchSection.playlists);
    expect(wrapper.text()).toContain(zhCN.nav.searchSection.theme);

    await input.setValue("/wxh");
    await flushAsync();
    expect(wrapper.text()).toContain("我喜欢的歌单");

    // 5. 命令态按 Esc 直接关闭，且外部直接置 status.searchOpen = false 也复位 mode
    await input.trigger("keydown", { key: "Escape" });
    await flushAsync();
    expect(status.searchOpen).toBe(false);
    expect(palette.mode.value).toBe("search");

    palette.openCommandPalette();
    await flushAsync();
    expect(palette.mode.value).toBe("command");
    status.searchOpen = false;
    await flushAsync();
    expect(palette.mode.value).toBe("search");
  });

  it("支持 ↑↓ 跳过禁用项、Tab 循环分组与空洞自动回退 all、Enter/Shift+Enter 分发", async () => {
    const palette = useCommandPalette();
    const theme = useThemeStore();
    const playlistStore = usePlaylistStore();

    theme.mode = "light";
    theme.appearanceStyle = "image"; // 使 theme 3 项均禁用
    vi.spyOn(playlistStore, "get").mockResolvedValue({
      id: "pl-1",
      type: "playlist",
      source: "local",
      title: "我喜欢的歌单",
      tracks: [makeTrack("t-1", "歌单曲目")],
      trackCount: 1,
      createTime: 1,
      updateTime: 1,
    });

    const wrapper = trackWrapper(mountPalette());
    palette.openCommandPalette();
    await flushAsync();

    const input = wrapper.get("input");

    // 1. Tab / Shift+Tab 循环分组筛选，且空洞分类在输入变化后自动回退 "all"
    const playlistsPill = wrapper.get('[data-category-pill="playlists"]');
    expect(playlistsPill.attributes("aria-pressed")).toBe("false");

    await input.trigger("keydown", { key: "Tab" });
    await flushAsync();
    expect(wrapper.get('[data-category-pill="playlists"]').attributes("aria-pressed")).toBe("true");

    await input.trigger("keydown", { key: "Tab", shiftKey: true });
    await flushAsync();
    expect(wrapper.get('[data-category-pill="all"]').attributes("aria-pressed")).toBe("true");

    // 切到 theme 分组并校验 ↑↓ 跳过全部禁用项；再输入歌单关键词导致 theme 从可用分组消失并自动回退 all
    await wrapper.get('[data-category-pill="theme"]').trigger("click");
    await flushAsync();
    expect(wrapper.get('[data-category-pill="theme"]').attributes("aria-pressed")).toBe("true");

    await input.trigger("keydown", { key: "ArrowDown" });
    await flushAsync();
    expect(wrapper.find('[data-search-id="theme-light"]').attributes("data-disabled")).toBe("true");
    expect(wrapper.find('[data-search-id="theme-light"]').classes()).not.toContain(
      "bg-on-surface/8",
    );

    await input.setValue("我喜欢的歌单");
    await flushAsync();
    expect(wrapper.get('[data-category-pill="all"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.text()).toContain("我喜欢的歌单");

    // 2. 在全部分组下输入 "theme" 后，恢复 solid 让主题项可用并混合禁用：验证 ↑↓ 跳过禁用项
    theme.appearanceStyle = "solid";
    await input.setValue("");
    await flushAsync();
    await wrapper.get('[data-category-pill="playlists"]').trigger("click");
    await flushAsync();

    // 命令态未选中时 Shift+Enter 对首个可用歌单项执行 secondaryAction（一键播放）
    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    await flushAsync();
    expect(playerMocks.playFrom).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "t-1" })],
      expect.objectContaining({ context: expect.objectContaining({ originId: "pl-1" }) }),
    );

    // 3. 混合启用项与禁用项时 ↑↓ 跳过 disabled 项
    theme.appearanceStyle = "image";
    palette.openCommandPalette();
    await flushAsync();
    // 选中最后一项 pages/actions 前后的 theme 禁用项，验证 ArrowDown 不会停在 theme-*
    await input.setValue("深色");
    await flushAsync();
    // 此时只有 theme-dark (disabled) -> 重新清空筛选到 all 后从第一项往下找不会停在 disabled 项
    await input.setValue("");
    await flushAsync();
    const allDomItems = wrapper.findAll("[data-search-id]");
    const firstNonDisabled = allDomItems.find((el) => el.attributes("data-disabled") !== "true")!;
    await input.trigger("keydown", { key: "ArrowDown" });
    await flushAsync();
    expect(firstNonDisabled.classes()).toContain("bg-on-surface/8");

    // ArrowUp 从首项回绕至最后一项非禁用项
    const enabledItems = allDomItems.filter((el) => el.attributes("data-disabled") !== "true");
    const lastNonDisabled = enabledItems[enabledItems.length - 1];
    await input.trigger("keydown", { key: "ArrowUp" });
    await flushAsync();
    expect(lastNonDisabled.classes()).toContain("bg-on-surface/8");

    // 命令态选中条目后按 Enter 执行其 action
    await input.setValue("首页");
    await flushAsync();
    await input.trigger("keydown", { key: "ArrowDown" });
    await flushAsync();
    await input.trigger("keydown", { key: "Enter" });
    await flushAsync();
    expect(routerPushMock).toHaveBeenCalledWith("/");

    // 命令态无 secondaryAction 的条目按 Shift+Enter 回退为 action
    routerPushMock.mockClear();
    palette.openCommandPalette();
    await flushAsync();
    await input.setValue("首页");
    await flushAsync();
    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    await flushAsync();
    expect(routerPushMock).toHaveBeenCalledWith("/");
  });

  it("NavSearchInput 在 IME 组合态按 Escape 时不触发失焦与关窗", async () => {
    const palette = useCommandPalette();
    const status = useStatusStore();
    const wrapper = trackWrapper(mountPalette());

    palette.openSearch();
    await flushAsync();

    const inputEl = wrapper.get("input").element as HTMLInputElement;
    inputEl.focus();
    const blurSpy = vi.spyOn(inputEl, "blur");

    // 直接派发带 isComposing: true 的真实 KeyboardEvent 经过捕获监听
    const composingEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    inputEl.dispatchEvent(composingEsc);
    await flushAsync();

    expect(blurSpy).not.toHaveBeenCalled();
    expect(status.searchOpen).toBe(true);
    expect(document.activeElement).toBe(inputEl);
  });

  it("在 MainLayout 全局层级挂载并获取高于 FullPlayer(z-200) 的 zIndex，导航后收起全屏且卸载清理", async () => {
    // 1. 验证真实 SDialog 通过 usePopupZIndex 获得 >= 301 层级（高于 FullPlayer 的 z-200）
    const palette = useCommandPalette();
    const status = useStatusStore();
    status.isPlayerExpanded = true;

    const paletteWrapper = trackWrapper(mountPalette());
    palette.openSearch();
    await flushAsync();

    const dialogContent = paletteWrapper.get("[data-dialog-content]");
    const zIndex = Number((dialogContent.element as HTMLElement).style.zIndex);
    expect(zIndex).toBeGreaterThanOrEqual(301);

    // 2. 搜索态 submit() 在全屏展开态收起播放器
    const input = paletteWrapper.get("input");
    await input.setValue("夜曲");
    await flushAsync();
    await input.trigger("keydown", { key: "Enter" });
    await flushAsync();

    expect(routerPushMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "search", query: expect.objectContaining({ q: "夜曲" }) }),
    );
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);
    expect(status.searchOpen).toBe(false);

    // 3. 关闭与卸载后重置内部状态（重新打开为空词、全部分类且无残余选中）
    palette.openCommandPalette();
    await flushAsync();
    await paletteWrapper.get("input").setValue("歌单");
    await flushAsync();
    paletteWrapper.unmount();

    const remounted = trackWrapper(mountPalette());
    palette.openSearch();
    await flushAsync();
    expect((remounted.get("input").element as HTMLInputElement).value).toBe("");
    expect(palette.mode.value).toBe("search");
    remounted.unmount();

    // 4. 验证 useSearchResults 导航跳转（在线资源与本地歌手/专辑）在全屏展开态收起播放器，单曲播放不收起
    transitionMocks.setPlayerExpanded.mockReset();
    status.isPlayerExpanded = true;
    vi.mocked(window.api.library.quickSearch).mockResolvedValue({
      success: true,
      data: {
        tracks: [],
        artists: [{ name: "本地歌手甲", trackCount: 3 }],
        albums: [{ name: "本地专辑乙", artist: "本地歌手甲", trackCount: 5 }],
      },
    });
    const keyword = ref("");
    const closeSpy = vi.fn();
    let searchRes!: ReturnType<typeof useSearchResults>;
    const Host = defineComponent({
      setup() {
        searchRes = useSearchResults(keyword, closeSpy);
        return () => h("div");
      },
    });
    const hostWrapper = trackWrapper(mount(Host, { global: { plugins: [createTestI18n()] } }));
    keyword.value = "本地";
    await vi.waitFor(() => {
      expect(searchRes.resultSections.value.some((sec) => sec.kind === "artist")).toBe(true);
    });

    const localArtistItem = searchRes.resultSections.value.find((sec) => sec.kind === "artist")!
      .items[0];
    localArtistItem.action();
    expect(navigateMocks.navigateToArtist).toHaveBeenCalledWith("本地歌手甲");
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    transitionMocks.setPlayerExpanded.mockReset();
    const localAlbumItem = searchRes.resultSections.value.find((sec) => sec.kind === "album")!
      .items[0];
    localAlbumItem.action();
    expect(navigateMocks.navigateToAlbum).toHaveBeenCalledWith("本地专辑乙");
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    transitionMocks.setPlayerExpanded.mockReset();
    await searchRes.openResource("artist", "100", "netease", "林俊杰");
    expect(navigateMocks.navigateToArtist).toHaveBeenCalledWith("林俊杰", {
      source: "netease",
      artistId: "100",
    });
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    transitionMocks.setPlayerExpanded.mockReset();
    await searchRes.openResource("album", "101", "netease", "她说");
    expect(navigateMocks.navigateToAlbum).toHaveBeenCalledWith("她说", {
      source: "netease",
      albumId: "101",
    });
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    transitionMocks.setPlayerExpanded.mockReset();
    await searchRes.openResource("playlist", "102", "netease", "精选集");
    expect(navigateMocks.navigateToPlaylist).toHaveBeenCalledWith("102", {
      source: "netease",
      name: "精选集",
    });
    expect(transitionMocks.setPlayerExpanded).toHaveBeenCalledWith(false);

    transitionMocks.setPlayerExpanded.mockReset();
    songsByIdsMock.mockResolvedValueOnce([makeTrack("s-1", "江南")]);
    await searchRes.openResource("song", "200", "netease");
    expect(playerMocks.playNow).toHaveBeenCalledOnce();
    expect(transitionMocks.setPlayerExpanded).not.toHaveBeenCalled();
    hostWrapper.unmount();

    // 5. 验证 NavSearch 精简触发器点击调用 openSearch()
    palette.close();
    const navSearchWrapper = trackWrapper(
      mount(NavSearch, {
        global: {
          plugins: [createTestI18n()],
          stubs: {
            SButton: { template: "<button><slot name='icon' /><slot /></button>" },
            RecognitionDialog: { template: "<div />" },
            IconLucideSearch: IconStub,
            IconLucideAudioWaveform: IconStub,
          },
        },
      }),
    );
    await navSearchWrapper.get('[role="button"]').trigger("click");
    expect(status.searchOpen).toBe(true);
    expect(palette.mode.value).toBe("search");
    navSearchWrapper.unmount();

    // 5. 验证 MainLayout 显式挂载 CommandPaletteDialog
    const layoutWrapper = trackWrapper(
      mount(MainLayout, {
        global: {
          plugins: [createTestI18n()],
          stubs: {
            SideBar: { template: "<aside />" },
            NavHeader: { template: "<header />" },
            PlayerBar: { template: "<div />" },
            FullPlayer: { template: "<div />" },
            SettingsDialog: { template: "<div />" },
            UpdateDialog: { template: "<div />" },
            MusicCommentsDialog: { template: "<div />" },
            AudioInfoDialog: { template: "<div />" },
            VocalBalanceDialog: { template: "<div />" },
            CommandPaletteDialog: { name: "CommandPaletteDialog", template: "<div />" },
            SToast: { template: "<div />" },
            SPerformanceMonitor: { template: "<div />" },
            SDialogProvider: { template: "<div />" },
            RouterView: {
              render() {
                return this.$slots.default?.({ Component: null });
              },
            },
          },
        },
      }),
    );
    expect(layoutWrapper.findComponent({ name: "CommandPaletteDialog" }).exists()).toBe(true);
  });
});
