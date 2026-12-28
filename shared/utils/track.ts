import type { Artist, TrackSpeedTarget } from "../types/player";

/**
 * 获取有效的歌手记录
 * @param artists - 歌手数组
 * @returns 过滤掉 name 为空的歌手记录
 */
export const getValidArtists = (artists?: Artist[]): Artist[] =>
  (artists ?? []).filter((artist) => artist.name.trim().length > 0);

/**
 * 格式化歌手名称。
 * @param artists - 歌手数组
 * @param separator - 分隔符，默认 " / "
 * @returns 拼接后的歌手名称字符串
 */
export const formatArtists = (artists?: Artist[], separator = " / "): string =>
  getValidArtists(artists)
    .map((artist) => artist.name.trim())
    .join(separator);

/**
 * 构建单曲倍速持久化使用的全局唯一键
 * @param track - 曲目身份信息
 * @returns 全局唯一的曲目存储键
 */
export const buildTrackSpeedKey = (track: TrackSpeedTarget): string =>
  `${track.source}:${track.source === "plugin" ? `${track.plugin?.pluginId ?? ""}:` : ""}${track.id}`;

/**
 * 提取单曲倍速持久化所需的纯对象身份，避免跨 IPC 传递响应式代理或无关大字段
 * @param track - 曲目身份信息
 * @returns 纯对象形式的曲目身份
 */
export const toTrackSpeedTarget = (track: TrackSpeedTarget): TrackSpeedTarget => ({
  id: track.id,
  source: track.source,
  ...(track.source === "plugin" ? { plugin: { pluginId: track.plugin?.pluginId ?? "" } } : {}),
});
