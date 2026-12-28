/** 导航项依赖的可开关模块 */
export type NavFeatureKey = "download" | "streaming";

/** 内置静态导航页基础元数据 */
export interface StaticNavPageMeta {
  /** 路由路径，同时作为菜单 key */
  key: string;
  /** i18n key */
  labelKey: string;
  /** 依赖的可开关功能，功能关闭时入口不可用 */
  feature?: NavFeatureKey;
}

/** 导航功能开关快照 */
export interface NavFeatureFlags {
  download?: { enabled?: boolean };
  streaming?: { enabled?: boolean };
}

/** 内置静态导航页清单，顺序与默认侧边栏一致 */
export const STATIC_NAV_PAGES: readonly StaticNavPageMeta[] = [
  { key: "/", labelKey: "nav.home" },
  { key: "/library", labelKey: "nav.library" },
  { key: "/artists/local", labelKey: "artist.label" },
  { key: "/albums/local", labelKey: "album.label" },
  { key: "/folders", labelKey: "folder.label" },
  { key: "/stats", labelKey: "stats.label" },
  { key: "/liked", labelKey: "nav.liked" },
  { key: "/favorites", labelKey: "nav.favorites" },
  { key: "/cloud", labelKey: "nav.cloud" },
  { key: "/download", labelKey: "nav.download", feature: "download" },
  { key: "/streaming", labelKey: "nav.streaming", feature: "streaming" },
  { key: "/history", labelKey: "nav.history" },
];

/** key → 内置静态导航页元数据 */
export const STATIC_NAV_META_MAP: Record<string, StaticNavPageMeta> = Object.fromEntries(
  STATIC_NAV_PAGES.map((entry) => [entry.key, entry]),
);

/**
 * 判断导航项依赖的模块是否已关闭
 * @param entry - 静态导航页元数据
 * @param features - 模块开关状态
 * @returns 模块关闭时为 true
 */
export const isStaticNavFeatureOff = (
  entry: Pick<StaticNavPageMeta, "feature">,
  features: NavFeatureFlags,
): boolean => !!entry.feature && !features[entry.feature]?.enabled;

/**
 * 判断路径是否为合法的内置静态导航页
 * @param key - 路由路径
 * @returns 是否属于内置静态导航页
 */
export const isStaticNavPage = (key: string): boolean => Object.hasOwn(STATIC_NAV_META_MAP, key);

/**
 * 判断路径是否为当前已启用且合法的静态导航页
 * @param key - 路由路径
 * @param features - 模块开关状态
 * @returns 是否可用
 */
export const isStaticNavAvailable = (key: unknown, features: NavFeatureFlags): key is string => {
  if (typeof key !== "string") return false;
  const entry = STATIC_NAV_META_MAP[key];
  return !!entry && !isStaticNavFeatureOff(entry, features);
};

/**
 * 解析主进程窗口初始化使用的默认启动页路由
 * @param startupPage - 配置的默认启动页
 * @param features - 模块开关状态
 * @returns 校验并兜底后的路由路径
 */
export const resolveMainStartupPage = (startupPage: unknown, features: NavFeatureFlags): string => {
  if (isStaticNavAvailable(startupPage, features)) return startupPage;
  return STATIC_NAV_PAGES.find((entry) => !isStaticNavFeatureOff(entry, features))?.key ?? "/";
};
