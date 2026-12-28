import type { Component } from "vue";
import type { SystemConfig } from "@shared/types/settings";
import type { AppearanceSettings, SidebarNavGroup } from "@/types/settings";
import {
  STATIC_NAV_META_MAP,
  STATIC_NAV_PAGES,
  isStaticNavAvailable,
  isStaticNavFeatureOff,
  type NavFeatureFlags,
  type NavFeatureKey,
  type StaticNavPageMeta,
} from "@shared/constants/navigation";
import IconLucideHome from "~icons/lucide/home";
import IconLucideMusic from "~icons/lucide/music";
import IconLucideUser from "~icons/lucide/user";
import IconLucideDisc3 from "~icons/lucide/disc-3";
import IconLucideFolder from "~icons/lucide/folder";
import IconLucideChartPie from "~icons/lucide/chart-pie";
import IconLucideLibrary from "~icons/lucide/library";
import IconMaterialSymbolsFavoriteOutline from "~icons/material-symbols/favorite-outline-rounded";
import IconLucideStar from "~icons/lucide/star";
import IconLucideHistory from "~icons/lucide/history";
import IconLucideDownload from "~icons/lucide/download";
import IconLucideCloud from "~icons/lucide/cloud";

/** 侧边栏固定导航项元数据 */
export interface SidebarNavEntry extends StaticNavPageMeta {
  icon: Component;
  feature?: NavFeatureKey;
}

const NAV_ICONS: Record<string, Component> = {
  "/": IconLucideHome,
  "/library": IconLucideMusic,
  "/artists/local": IconLucideUser,
  "/albums/local": IconLucideDisc3,
  "/folders": IconLucideFolder,
  "/stats": IconLucideChartPie,
  "/liked": IconMaterialSymbolsFavoriteOutline,
  "/favorites": IconLucideStar,
  "/cloud": IconLucideCloud,
  "/download": IconLucideDownload,
  "/streaming": IconLucideLibrary,
  "/history": IconLucideHistory,
};

const SIDEBAR_NAV_ENTRIES: SidebarNavEntry[] = STATIC_NAV_PAGES.map((page) => ({
  ...page,
  icon: NAV_ICONS[page.key],
}));

/** key → 导航项元数据 */
export const SIDEBAR_NAV_META: Record<string, SidebarNavEntry> = Object.fromEntries(
  SIDEBAR_NAV_ENTRIES.map((entry) => [entry.key, entry]),
);

/**
 * 导航项依赖的功能是否已关闭
 * @param entry - 导航项
 * @param system - 系统配置或模块开关快照
 * @returns 功能关闭时为 true
 */
export const isNavFeatureOff = (
  entry: Pick<StaticNavPageMeta, "feature">,
  system: NavFeatureFlags,
): boolean => isStaticNavFeatureOff(entry, system);

/**
 * 获取当前已启用模块对应的全部内置静态导航页
 * @param system - 系统配置或模块开关快照
 * @returns 可用的静态导航页列表
 */
export const getAvailableStaticNavPages = (system: NavFeatureFlags): StaticNavPageMeta[] =>
  STATIC_NAV_PAGES.filter((entry) => !isStaticNavFeatureOff(entry, system));

/**
 * 按侧边栏分组顺序获取当前可见且可用的静态导航键列表
 * @param groups - 侧边栏导航分组
 * @param hiddenKeys - 已隐藏键列表
 * @param system - 系统配置或模块开关快照
 * @returns 可见且可用的静态导航键列表
 */
export const getVisibleAvailableNavKeys = (
  groups: readonly SidebarNavGroup[],
  hiddenKeys: readonly string[],
  system: NavFeatureFlags,
): string[] => {
  const hiddenSet = new Set(hiddenKeys);
  const result: string[] = [];
  for (const group of groups) {
    for (const key of group.keys) {
      if (hiddenSet.has(key)) continue;
      const entry = STATIC_NAV_META_MAP[key];
      if (!entry || isStaticNavFeatureOff(entry, system)) continue;
      result.push(key);
    }
  }
  return result;
};

/**
 * 获取侧边栏首个可见且可用的静态导航键
 * @param groups - 侧边栏导航分组
 * @param hiddenKeys - 已隐藏键列表
 * @param system - 系统配置或模块开关快照
 * @returns 首个可用导航键，不存在时返回 null
 */
export const getFirstVisibleAvailableNavKey = (
  groups: readonly SidebarNavGroup[],
  hiddenKeys: readonly string[],
  system: NavFeatureFlags,
): string | null => getVisibleAvailableNavKeys(groups, hiddenKeys, system)[0] ?? null;

/**
 * 判断指定导航键是否允许隐藏，保证静态导航至少保留 1 项可用且可见
 * @param key - 待隐藏的键
 * @param groups - 侧边栏导航分组
 * @param hiddenKeys - 当前已隐藏键列表
 * @param system - 系统配置或模块开关快照
 * @returns 允许隐藏时为 true
 */
export const canHideStaticNavKey = (
  key: string,
  groups: readonly SidebarNavGroup[],
  hiddenKeys: readonly string[],
  system: NavFeatureFlags,
): boolean => {
  const entry = STATIC_NAV_META_MAP[key];
  if (!entry) return true;
  if (hiddenKeys.includes(key)) return true;
  if (isStaticNavFeatureOff(entry, system)) return true;
  return getVisibleAvailableNavKeys(groups, hiddenKeys, system).some((item) => item !== key);
};

/**
 * 守卫隐藏键列表，确保侧边栏静态导航至少保留 1 项可见（优先保留可用项）
 * @param hiddenKeys - 待校验的隐藏键列表
 * @param groups - 侧边栏导航分组
 * @param system - 系统配置或模块开关快照
 * @param requireAvailable - 是否要求保留的项对应模块已启用
 * @returns 守卫后的隐藏键列表
 */
export const ensureVisibleStaticNavKeys = (
  hiddenKeys: string[],
  groups: readonly SidebarNavGroup[],
  system: NavFeatureFlags,
  requireAvailable = true,
): string[] => {
  const orderedKeys = groups.flatMap((group) => group.keys);
  const candidates = orderedKeys.filter((key) => {
    const entry = STATIC_NAV_META_MAP[key];
    if (!entry) return false;
    return requireAvailable ? !isStaticNavFeatureOff(entry, system) : true;
  });
  const hiddenSet = new Set(hiddenKeys);
  if (candidates.some((key) => !hiddenSet.has(key))) return hiddenKeys;
  const fallbackKey =
    candidates[0] ??
    STATIC_NAV_PAGES.find((page) => !requireAvailable || !isStaticNavFeatureOff(page, system))
      ?.key ??
    "/";
  return hiddenKeys.filter((key) => key !== fallbackKey);
};

/**
 * 解析当前有效的默认启动页路由
 * 当配置的启动页非法或所属模块关闭时，回退至侧边栏首个可见可用导航项
 * @param settings - 渲染端设置快照
 * @returns 有效的静态导航路由
 */
export const resolveStartupPage = (settings: {
  appearance: Pick<AppearanceSettings, "sidebarNavGroups" | "sidebarHiddenKeys">;
  system: Pick<SystemConfig, "download" | "streaming"> & {
    system: Pick<SystemConfig["system"], "startupPage">;
  };
}): string => {
  const configured = settings.system.system.startupPage;
  if (isStaticNavAvailable(configured, settings.system)) {
    return configured;
  }
  return (
    getFirstVisibleAvailableNavKey(
      settings.appearance.sidebarNavGroups,
      settings.appearance.sidebarHiddenKeys,
      settings.system,
    ) ??
    getAvailableStaticNavPages(settings.system)[0]?.key ??
    "/"
  );
};

/**
 * 按存档顺序重排列表：存档中不存在的项排在最前
 * 其余项按存档顺序跟随；空存档返回原列表
 * @param items - 自然顺序列表
 * @param order - 存档的 key 顺序
 * @returns 重排后的列表
 */
export const applySavedOrder = <T extends { key: string }>(items: T[], order: string[]): T[] => {
  if (order.length === 0) return items;
  const map = new Map(items.map((item) => [item.key, item]));
  const ordered: T[] = [];
  for (const key of order) {
    const item = map.get(key);
    if (!item) continue;
    ordered.push(item);
    map.delete(key);
  }
  return [...map.values(), ...ordered];
};
