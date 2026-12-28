/**
 * 渲染端快捷键管理器
 *
 * - install 时 buildRegistry 填充 handler，挂全局 keydown 监听
 * - 监听 store.bindings 变化，预解析 accelerator 缓存到 compiled 表，避免每次 keydown 重复字符串解析
 * - in-app 命中：从 compiled 表反查 → dispatch
 * - global 命中：主进程 broadcast `hotkey:trigger`，订阅后 dispatch
 */

import { watch } from "vue";
import { useHotkeyStore } from "@/stores/hotkey";
import { useStatusStore } from "@/stores/status";
import { isMac } from "@/utils/config";
import { parseAccelerator, matchParsed, type ParsedAccelerator } from "@shared/utils/accelerator";
import type { HotkeyActionId } from "@shared/types/hotkey";
import { isHotkeyRecording } from "./recorder";
import { buildRegistry, dispatch } from "./registry";

/**
 * 判断当前焦点元素是否应拦截常规快捷键
 * @param event - 键盘事件
 * @returns 是否处于可编辑元素或需保留 Enter 的按钮上
 */
const isEditableElementFocused = (event: KeyboardEvent): boolean => {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (el.tagName === "BUTTON" || el.getAttribute("role") === "button") {
    return event.code === "Enter";
  }
  return false;
};

/** 判断加速键是否包含至少一个主修饰键，避免单键改绑穿透输入框 */
const hasPrimaryModifier = (parsed: ParsedAccelerator): boolean =>
  parsed.ctrl || parsed.meta || parsed.alt;

/** 判断是否为无修饰键的 Escape 按键 */
const isPlainEscape = (event: KeyboardEvent): boolean =>
  event.code === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

/** 预解析后的 inApp 绑定表，每次 bindings 变化时重建 */
let compiled: Array<{ id: HotkeyActionId; parsed: ParsedAccelerator }> = [];

const recompile = (): void => {
  const store = useHotkeyStore();
  const next: typeof compiled = [];
  const ids = Object.keys(store.bindings) as HotkeyActionId[];
  for (const id of ids) {
    const accel = store.bindings[id]?.inApp;
    if (!accel) continue;
    const parsed = parseAccelerator(accel, isMac);
    if (parsed) next.push({ id, parsed });
  }
  compiled = next;
};

let installed = false;
let offGlobalTrigger: (() => void) | null = null;
let stopWatchBindings: (() => void) | null = null;

/** 允许长按连续触发的动作 */
const REPEATABLE_ACTIONS = new Set<HotkeyActionId>([
  "player.volumeUp",
  "player.volumeDown",
  "player.seekForward",
  "player.seekBack",
]);

/** 全局 keydown 处理 */
const onKeyDown = (event: KeyboardEvent): void => {
  if (event.isComposing || isHotkeyRecording()) return;

  const editableFocused = isEditableElementFocused(event);
  // 命令面板开启或可编辑元素内，无修饰 Escape 直接透传交由弹窗或组件处理
  if (isPlainEscape(event) && (editableFocused || useStatusStore().searchOpen)) {
    return;
  }

  if (editableFocused) {
    // 输入框聚焦时仅例外放行带主修饰键的命令面板快捷键
    const commandPaletteEntry = compiled.find((entry) => entry.id === "view.openCommandPalette");
    if (
      commandPaletteEntry &&
      hasPrimaryModifier(commandPaletteEntry.parsed) &&
      matchParsed(event, commandPaletteEntry.parsed)
    ) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (dispatch(commandPaletteEntry.id)) event.preventDefault();
    }
    return;
  }

  for (const entry of compiled) {
    if (matchParsed(event, entry.parsed)) {
      // 长按只对调整类动作生效，避免播放/暂停、切歌等被连续触发
      if (event.repeat && !REPEATABLE_ACTIONS.has(entry.id)) {
        event.preventDefault();
        return;
      }
      if (dispatch(entry.id)) event.preventDefault();
      return;
    }
  }
};

/**
 * 安装快捷键管理器
 * 在 useHotkeyStore.init() 完成后调用一次
 */
export const installHotkeyManager = (): void => {
  if (installed) return;
  installed = true;
  buildRegistry();
  recompile();
  stopWatchBindings = watch(() => useHotkeyStore().bindings, recompile, { deep: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  offGlobalTrigger = window.api.hotkey.onTrigger((id) => dispatch(id));
};

/** 卸载（仅测试 / HMR 用） */
export const uninstallHotkeyManager = (): void => {
  if (!installed) return;
  installed = false;
  window.removeEventListener("keydown", onKeyDown, { capture: true });
  offGlobalTrigger?.();
  offGlobalTrigger = null;
  stopWatchBindings?.();
  stopWatchBindings = null;
  compiled = [];
};
