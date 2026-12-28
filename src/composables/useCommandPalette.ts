import { computed, ref } from "vue";
import { useStatusStore } from "@/stores/status";

/** 命令面板工作模式 */
export type CommandPaletteMode = "search" | "command";

const mode = ref<CommandPaletteMode>("search");

/**
 * 全局命令面板与搜索弹窗控制器
 *
 * 与 `useStatusStore().searchOpen` 共享开关状态，关闭时自动将模式复位为 `"search"`
 * @returns 命令面板开关、当前模式及打开/切换/关闭方法
 */
export const useCommandPalette = () => {
  const status = useStatusStore();

  const open = computed<boolean>({
    get: () => status.searchOpen,
    set: (value) => {
      status.searchOpen = value;
      if (!value) mode.value = "search";
    },
  });

  /** 以综合搜索模式打开面板 */
  const openSearch = (): void => {
    mode.value = "search";
    status.searchOpen = true;
  };

  /** 以命令模式打开面板 */
  const openCommandPalette = (): void => {
    mode.value = "command";
    status.searchOpen = true;
  };

  /** 切换命令面板：未打开时进入命令模式，搜索态按快捷键切入命令态，命令态再按关闭 */
  const toggleCommandPalette = (): void => {
    if (!status.searchOpen) {
      openCommandPalette();
      return;
    }
    if (mode.value === "search") {
      mode.value = "command";
      return;
    }
    close();
  };

  /** 关闭面板并复位为搜索模式 */
  const close = (): void => {
    status.searchOpen = false;
    mode.value = "search";
  };

  return {
    open,
    mode,
    openSearch,
    openCommandPalette,
    toggleCommandPalette,
    close,
  };
};
