import { effectScope, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import piniaPersistedstate from "pinia-plugin-persistedstate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHotkeyBindings } from "@shared/defaults/hotkeys";
import { useCommandPalette } from "@/composables/useCommandPalette";
import { installHotkeyManager, uninstallHotkeyManager } from "@/core/hotkey/manager";
import { isHotkeyRecording, useHotkeyRecorder } from "@/core/hotkey/recorder";
import { useHotkeyStore } from "@/stores/hotkey";
import { useStatusStore } from "@/stores/status";

const playerMocks = vi.hoisted(() => ({
  togglePlay: vi.fn(),
  nextTrack: vi.fn(),
  prevTrack: vi.fn(),
  seek: vi.fn(),
  setVolume: vi.fn(),
  cycleRepeatMode: vi.fn(),
  toggleShuffleMode: vi.fn(),
}));

const settingsDialogMocks = vi.hoisted(() => ({
  show: vi.fn(),
}));

const transitionMocks = vi.hoisted(() => ({
  setPlayerExpanded: vi.fn(),
}));

vi.mock("@/utils/config", () => ({ isMac: false }));
vi.mock("@/core/player", () => playerMocks);
vi.mock("@/settings/useSettingsDialog", () => ({
  useSettingsDialog: () => settingsDialogMocks,
}));
vi.mock("@/services/playerTransition", () => transitionMocks);

/** 派发键盘事件到 window */
const dispatchKeydown = (
  init: KeyboardEventInit & { code: string; key?: string },
): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: init.key ?? init.code,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
};

describe("hotkey manager", () => {
  beforeEach(async () => {
    localStorage.clear();
    document.body.innerHTML = "";
    const pinia = createPinia().use(piniaPersistedstate);
    setActivePinia(pinia);

    Object.values(playerMocks).forEach((fn) => fn.mockReset());
    settingsDialogMocks.show.mockReset();
    transitionMocks.setPlayerExpanded.mockReset();

    Object.assign(window, {
      api: {
        hotkey: {
          getAll: vi.fn(async () => ({
            globalEnabled: true,
            bindings: structuredClone(defaultHotkeyBindings),
          })),
          getConflicts: vi.fn(async () => []),
          onConflicts: vi.fn(() => () => {}),
          onTrigger: vi.fn(() => () => {}),
          set: vi.fn(),
          reset: vi.fn(),
          setGlobalEnabled: vi.fn(),
          probe: vi.fn(),
          setRecording: vi.fn(async () => {}),
        },
        window: {
          toggleDesktopLyric: vi.fn(async () => {}),
          toggleDynamicIsland: vi.fn(async () => {}),
          toggleTaskbarLyric: vi.fn(async () => {}),
        },
      },
    });

    const hotkeyStore = useHotkeyStore();
    await hotkeyStore.init();
    useCommandPalette().close();
    installHotkeyManager();
  });

  afterEach(() => {
    uninstallHotkeyManager();
    useCommandPalette().close();
    document.body.innerHTML = "";
  });

  it("view.openCommandPalette 默认绑定在非输入区与可编辑元素聚焦态均能触发", () => {
    const palette = useCommandPalette();
    const status = useStatusStore();

    // 非输入区触发打开命令面板
    const nonInputEvent = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(nonInputEvent.defaultPrevented).toBe(true);
    expect(status.searchOpen).toBe(true);
    expect(palette.mode.value).toBe("command");

    // 再次按下关闭命令面板并复位 mode
    const closeEvent = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(closeEvent.defaultPrevented).toBe(true);
    expect(status.searchOpen).toBe(false);
    expect(palette.mode.value).toBe("search");

    // 分别在 input / textarea / contenteditable 聚焦态测试穿透触发
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    editable.tabIndex = 0;
    document.body.append(input, textarea, editable);

    for (const el of [input, textarea, editable]) {
      el.focus();
      const openEv = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
      expect(openEv.defaultPrevented).toBe(true);
      expect(status.searchOpen).toBe(true);
      expect(palette.mode.value).toBe("command");

      palette.close();
      expect(status.searchOpen).toBe(false);
      expect(palette.mode.value).toBe("search");
    }

    // 搜索态下按 Cmd/Ctrl+K 无缝切入命令态；通过 open.value = false 同样复位 mode
    palette.openSearch();
    expect(palette.mode.value).toBe("search");
    dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(status.searchOpen).toBe(true);
    expect(palette.mode.value).toBe("command");

    palette.open.value = false;
    expect(status.searchOpen).toBe(false);
    expect(palette.mode.value).toBe("search");
  });

  it("输入框聚焦时拦截 Space、字母、/ 与 CommandOrControl+F 等常规快捷键，且 IME 组合态不触发", () => {
    const status = useStatusStore();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    const spaceEv = dispatchKeydown({ code: "Space", key: " " });
    const letterEv = dispatchKeydown({ code: "KeyA", key: "a" });
    const slashEv = dispatchKeydown({ code: "Slash", key: "/" });
    const searchEv = dispatchKeydown({ code: "KeyF", key: "f", ctrlKey: true });
    const composingEv = dispatchKeydown({
      code: "KeyK",
      key: "k",
      ctrlKey: true,
      isComposing: true,
    });

    expect(spaceEv.defaultPrevented).toBe(false);
    expect(letterEv.defaultPrevented).toBe(false);
    expect(slashEv.defaultPrevented).toBe(false);
    expect(searchEv.defaultPrevented).toBe(false);
    expect(composingEv.defaultPrevented).toBe(false);
    expect(playerMocks.togglePlay).not.toHaveBeenCalled();
    expect(status.searchOpen).toBe(false);
  });

  it("录制态时阻止误触发命令面板，且作用域卸载后自动清理防泄漏", () => {
    const status = useStatusStore();
    const onConfirm = vi.fn();
    const scope = effectScope();

    const recorder = scope.run(() =>
      useHotkeyRecorder({
        isMac: false,
        onConfirm,
      }),
    )!;

    recorder.start();
    expect(isHotkeyRecording()).toBe(true);

    const recordEv = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(recordEv.defaultPrevented).toBe(true);
    expect(onConfirm).toHaveBeenCalledWith("CommandOrControl+K");
    expect(status.searchOpen).toBe(false);
    expect(isHotkeyRecording()).toBe(false);

    // 再次进入录制态并直接卸载作用域，确认计数自动归零
    recorder.start();
    expect(isHotkeyRecording()).toBe(true);
    scope.stop();
    expect(isHotkeyRecording()).toBe(false);

    // 卸载之后恢复正常命令面板触发
    const afterEv = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(afterEv.defaultPrevented).toBe(true);
    expect(status.searchOpen).toBe(true);
  });

  it("自定义快捷键：解绑不触发、Alt+K 可穿透输入框、单键改绑不穿透输入框", async () => {
    const hotkeyStore = useHotkeyStore();
    const status = useStatusStore();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    // 1. 解绑为 null
    hotkeyStore.bindings["view.openCommandPalette"] = { inApp: null, global: null };
    await nextTick();
    const unboundEv = dispatchKeydown({ code: "KeyK", key: "k", ctrlKey: true });
    expect(unboundEv.defaultPrevented).toBe(false);
    expect(status.searchOpen).toBe(false);

    // 2. 改绑为 Alt+K
    hotkeyStore.bindings["view.openCommandPalette"] = { inApp: "Alt+K", global: null };
    await nextTick();
    const altEv = dispatchKeydown({ code: "KeyK", key: "k", altKey: true });
    expect(altEv.defaultPrevented).toBe(true);
    expect(status.searchOpen).toBe(true);
    useCommandPalette().close();

    // 3. 改绑为单键 K：输入框内不穿透，非输入区可触发
    hotkeyStore.bindings["view.openCommandPalette"] = { inApp: "K", global: null };
    await nextTick();
    const singleInInputEv = dispatchKeydown({ code: "KeyK", key: "k" });
    expect(singleInInputEv.defaultPrevented).toBe(false);
    expect(status.searchOpen).toBe(false);

    input.blur();
    const singleOutsideEv = dispatchKeydown({ code: "KeyK", key: "k" });
    expect(singleOutsideEv.defaultPrevented).toBe(true);
    expect(status.searchOpen).toBe(true);
  });

  it("命令面板开启且焦点在输入框内按无修饰 Escape 时不吞掉事件", () => {
    const palette = useCommandPalette();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    palette.openCommandPalette();
    const bubbleListener = vi.fn();
    document.body.addEventListener("keydown", bubbleListener);

    const escEvent = new KeyboardEvent("keydown", {
      code: "Escape",
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(escEvent);

    expect(escEvent.defaultPrevented).toBe(false);
    expect(bubbleListener).toHaveBeenCalledOnce();

    document.body.removeEventListener("keydown", bubbleListener);
  });
});
