import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import piniaPersistedstate from "pinia-plugin-persistedstate";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { SystemConfig } from "@shared/types/settings";
import { DEFAULT_SIDEBAR_NAV_GROUPS } from "@/types/settings";
import { STATIC_NAV_PAGES } from "@shared/constants/navigation";
import { resolveStartupPage } from "@/utils/sidebarNav";
import { useSettingsStore } from "@/stores/settings";

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(),
  set: vi.fn(),
  reset: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock("@/composables/useToast", () => ({
  toast: { error: mocks.toastError, warning: mocks.toastWarning },
}));

beforeEach(() => {
  localStorage.clear();
  const pinia = createPinia().use(piniaPersistedstate);
  createApp({}).use(pinia);
  setActivePinia(pinia);
  mocks.set.mockReset();
  mocks.getAll.mockReset();
  mocks.reset.mockReset();
  mocks.toastError.mockReset();
  mocks.toastWarning.mockReset();
  Object.assign(window, {
    api: {
      config: { getAll: mocks.getAll, set: mocks.set, reset: mocks.reset },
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

/** 模拟主进程返回的配置，数组使用非空真实值 */
const populatedConfig = (): SystemConfig => {
  const config = structuredClone(defaultSystemConfig);
  config.localLyric.repoDirs = ["D:/lyrics"];
  config.library.scanDirs = ["D:/Music"];
  config.player.equalizer.bands = [1, 0, 0, 0, 0, 0, 0, 0, 0, 2];
  return config;
};

describe("系统配置同步", () => {
  it("内容未变的重新同步不产生任何响应式写入", async () => {
    const config = populatedConfig();
    // IPC 每次返回新的对象与数组引用，这里用 structuredClone 复现
    mocks.getAll.mockImplementation(async () => structuredClone(config));
    const settings = useSettingsStore();
    await settings.syncSystem();

    const onChange = vi.fn();
    watch(() => settings.system, onChange, { deep: true, flush: "sync" });
    await settings.syncSystem();

    expect(onChange).not.toHaveBeenCalled();
  });

  it("只写入真实变化的字段，未变化的数组保持原引用", async () => {
    const config = populatedConfig();
    mocks.getAll.mockImplementation(async () => structuredClone(config));
    const settings = useSettingsStore();
    await settings.syncSystem();
    const scanDirs = settings.system.library.scanDirs;

    const onChange = vi.fn();
    watch(() => settings.system, onChange, { deep: true, flush: "sync" });
    config.localLyric.repoDirs = ["D:/lyrics", "E:/lyrics"];
    await settings.syncSystem();

    expect(onChange).toHaveBeenCalled();
    expect(settings.system.localLyric.repoDirs).toEqual(["D:/lyrics", "E:/lyrics"]);
    expect(settings.system.library.scanDirs).toBe(scanDirs);
  });

  it("较早读取的快照不能覆盖已确认保存的配置", async () => {
    const settings = useSettingsStore();
    const stale = Promise.withResolvers<SystemConfig>();
    mocks.getAll.mockReturnValue(stale.promise);
    const read = settings.syncSystem();
    await Promise.resolve();
    expect(mocks.getAll).toHaveBeenCalledOnce();

    expect(await settings.setSystem("localLyric.repoDirs", ["E:/lyrics"])).toBe(true);
    stale.resolve(populatedConfig());
    await read;
    expect(settings.system.localLyric.repoDirs).toEqual(["E:/lyrics"]);
  });

  it("失败的写入从未更新界面，也不会阻塞后续修改", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = useSettingsStore();
    const deferred = Promise.withResolvers<void>();
    mocks.set.mockReturnValueOnce(deferred.promise);
    const first = settings.setSystem("update.channel", "beta");
    const second = settings.setSystem("update.channel", "nightly");
    await Promise.resolve();
    expect(settings.system.update.channel).toBe("stable");
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith("update.channel", "beta");

    deferred.reject(new Error("写盘失败"));
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(settings.system.update.channel).toBe("nightly");
    expect(mocks.toastError).toHaveBeenCalledOnce();
  });

  it("重置使用确认后的系统快照，并持久化全新的界面默认值", async () => {
    const settings = useSettingsStore();
    const config = populatedConfig();
    config.player.lyricOffsets["song"] = 350;
    mocks.getAll.mockResolvedValue(config);
    await settings.syncSystem();
    settings.appearance.closeAction = "quit";
    settings.player.outputDevice = "external";
    settings.isDesktopLyricOpen = true;
    mocks.reset.mockResolvedValue(structuredClone(defaultSystemConfig));

    await settings.resetSystem();
    settings.$reset();
    settings.$persist();
    const saved = JSON.parse(localStorage.getItem("settings")!);
    expect(saved.appearance.closeAction).toBe("hide");
    expect(saved.player.outputDevice).toBeNull();
    expect(saved.system).toBeUndefined();
    expect(saved.isDesktopLyricOpen).toBeUndefined();
    expect(settings.system.player.lyricOffsets).toEqual({});
    expect(settings.system.localLyric.repoDirs).toEqual([]);
  });
});

describe("侧边栏可见守卫与默认启动页", () => {
  it("允许隐藏首页，并在隐藏当前启动页时自动切换到首个可见可用项", async () => {
    mocks.set.mockResolvedValue(undefined);
    const settings = useSettingsStore();

    expect(await settings.hideSidebarKey("/")).toBe(true);
    expect(settings.appearance.sidebarHiddenKeys).toContain("/");
    expect(mocks.set).toHaveBeenCalledWith("system.startupPage", "/library");
    expect(settings.system.system.startupPage).toBe("/library");
  });

  it("自定义侧边栏重排后隐藏当前启动页时按新顺序切换启动页", async () => {
    mocks.set.mockResolvedValue(undefined);
    const settings = useSettingsStore();
    const reordered = [
      {
        name: "",
        showName: false,
        keys: ["/liked", "/", "/library", "/artists/local", "/albums/local", "/folders", "/stats"],
      },
      {
        name: "",
        showName: false,
        keys: ["/favorites", "/cloud", "/download", "/streaming", "/history"],
      },
    ];

    await settings.updateSidebarCustomize({
      groups: reordered,
      hiddenKeys: ["/"],
      keepEmptyDivider: false,
      nameWithDivider: false,
      playlistOrder: { myLocal: [], myOnline: [], subscribed: [] },
    });

    expect(settings.appearance.sidebarHiddenKeys).toContain("/");
    expect(mocks.set).toHaveBeenCalledWith("system.startupPage", "/liked");
    expect(settings.system.system.startupPage).toBe("/liked");
  });

  it("仅剩最后 1 个可用可见导航项时禁止隐藏（忽略未启用模块）", async () => {
    mocks.set.mockResolvedValue(undefined);
    const settings = useSettingsStore();
    const allKeysExceptLibrary = STATIC_NAV_PAGES.map((p) => p.key).filter(
      (key) => key !== "/library" && key !== "/download",
    );

    await settings.updateSidebarCustomize({
      groups: DEFAULT_SIDEBAR_NAV_GROUPS,
      hiddenKeys: allKeysExceptLibrary,
      keepEmptyDivider: false,
      nameWithDivider: false,
      playlistOrder: { myLocal: [], myOnline: [], subscribed: [] },
    });

    // /download 模块未开启，不算作可用可见项，因此 /library 为最后 1 项可用可见导航
    expect(settings.canHideSidebarNavKey("/library")).toBe(false);
    expect(await settings.hideSidebarKey("/library")).toBe(false);
    expect(mocks.toastWarning).toHaveBeenCalledOnce();
    expect(settings.appearance.sidebarHiddenKeys).not.toContain("/library");
  });

  it("批量保存或水合时均会守卫防止侧边栏静态导航为空", async () => {
    const settings = useSettingsStore();

    await settings.updateSidebarCustomize({
      groups: DEFAULT_SIDEBAR_NAV_GROUPS,
      hiddenKeys: STATIC_NAV_PAGES.map((p) => p.key),
      keepEmptyDivider: false,
      nameWithDivider: false,
      playlistOrder: { myLocal: [], myOnline: [], subscribed: [] },
    });
    expect(settings.appearance.sidebarHiddenKeys).not.toContain("/");

    localStorage.setItem(
      "settings",
      JSON.stringify({
        appearance: { sidebarHiddenKeys: STATIC_NAV_PAGES.map((p) => p.key) },
      }),
    );
    const pinia = createPinia().use(piniaPersistedstate);
    createApp({}).use(pinia);
    setActivePinia(pinia);
    const rehydrated = useSettingsStore();
    expect(rehydrated.appearance.sidebarHiddenKeys).not.toContain("/");
  });

  it("关闭模块导致当前启动页与唯一可见导航失效时自动回退", async () => {
    mocks.set.mockResolvedValue(undefined);
    const settings = useSettingsStore();
    const hiddenExceptStreaming = STATIC_NAV_PAGES.map((p) => p.key).filter(
      (key) => key !== "/streaming",
    );

    await settings.updateSidebarCustomize({
      groups: DEFAULT_SIDEBAR_NAV_GROUPS,
      hiddenKeys: hiddenExceptStreaming,
      keepEmptyDivider: false,
      nameWithDivider: false,
      playlistOrder: { myLocal: [], myOnline: [], subscribed: [] },
    });
    expect(settings.system.system.startupPage).toBe("/streaming");

    await settings.setSystem("streaming.enabled", false);
    expect(settings.appearance.sidebarHiddenKeys).not.toContain("/");
    expect(settings.system.system.startupPage).toBe("/");
  });

  it("resolveStartupPage 正确处理合法路径、模块关闭与无效路径兜底", () => {
    const settings = useSettingsStore();
    settings.appearance.sidebarHiddenKeys = ["/"];

    settings.system.system.startupPage = "/favorites";
    expect(resolveStartupPage(settings)).toBe("/favorites");

    settings.system.download.enabled = false;
    settings.system.system.startupPage = "/download";
    expect(resolveStartupPage(settings)).toBe("/library");

    settings.system.download.enabled = true;
    expect(resolveStartupPage(settings)).toBe("/download");

    settings.system.system.startupPage = "/not-a-valid-route";
    expect(resolveStartupPage(settings)).toBe("/library");
  });
});
