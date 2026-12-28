import { isDefaultPlaybackSpeed, normalizePlaybackSpeed } from "@shared/constants/playback";
import type { TrackSpeedTarget } from "@shared/types/player";
import { buildTrackSpeedKey, toTrackSpeedTarget } from "@shared/utils/track";

/** 单曲倍速 LRU 内存缓存上限 */
const MAX_CACHE_SIZE = 500;

/** 缓存值语义：number 为已记住倍速，null 为已确认无记录，未命中则不在 Map 中 */
const speedCache = new Map<string, number | null>();

/** 有界单曲写操作版本号，防止并发查询在写入或删除后用旧响应覆写新缓存 */
const keyWriteEpoch = new Map<string, number>();

/** 单调递增的写操作序号与被淘汰序号上界 */
let writeSeq = 0;
let evictedEpochFloor = 0;

/** 全局清空版本号，防止 clearAllTrackSpeeds 前发起的在途查询回填旧值 */
let globalClearEpoch = 0;

/**
 * 校验渲染层传入的曲目身份是否有效
 * @param track - 待校验的曲目身份
 * @returns 是否包含非空的 source 与 id
 */
const isValidTrackTarget = (
  track: TrackSpeedTarget | null | undefined,
): track is TrackSpeedTarget =>
  Boolean(
    track &&
    typeof track.source === "string" &&
    track.source.trim().length > 0 &&
    typeof track.id === "string" &&
    track.id.trim().length > 0,
  );

/**
 * 读取缓存并刷新 LRU 访问顺序
 * @param key - 单曲存储键
 * @returns 命中时返回倍速或 null，未命中返回 undefined
 */
const readCache = (key: string): number | null | undefined => {
  if (!speedCache.has(key)) return undefined;
  const value = speedCache.get(key)!;
  speedCache.delete(key);
  speedCache.set(key, value);
  return value;
};

/**
 * 写入缓存并在超出上限时淘汰最久未使用条目
 * @param key - 单曲存储键
 * @param value - 记忆倍速或无记录标记 null
 */
const writeCache = (key: string, value: number | null): void => {
  if (speedCache.has(key)) {
    speedCache.delete(key);
  } else if (speedCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = speedCache.keys().next().value;
    if (oldestKey !== undefined) speedCache.delete(oldestKey);
  }
  speedCache.set(key, value);
};

/**
 * 推进指定键的写版本号并保持有界 LRU 容量
 * @param key - 单曲存储键
 */
const bumpKeyWriteEpoch = (key: string): void => {
  const nextEpoch = ++writeSeq;
  if (keyWriteEpoch.has(key)) {
    keyWriteEpoch.delete(key);
  } else if (keyWriteEpoch.size >= MAX_CACHE_SIZE) {
    const oldest = keyWriteEpoch.entries().next().value;
    if (oldest) {
      keyWriteEpoch.delete(oldest[0]);
      evictedEpochFloor = Math.max(evictedEpochFloor, oldest[1]);
    }
  }
  keyWriteEpoch.set(key, nextEpoch);
};

/**
 * 同步读取已缓存的单曲记忆倍速
 * @param track - 曲目身份信息
 * @returns 命中缓存时返回有效倍速或 null；未命中或入参无效时返回 undefined
 */
export const getCachedTrackSpeed = (
  track: TrackSpeedTarget | null | undefined,
): number | null | undefined => {
  if (!isValidTrackTarget(track)) return undefined;
  return readCache(buildTrackSpeedKey(track));
};

/**
 * 查询单曲记忆播放倍速，仅在 IPC 成功且期间无并发写或全量清空时回填 LRU 缓存
 * @param track - 曲目身份信息
 * @returns 记住的合法倍速；无记录、非法入参或请求失败时返回 null
 */
export const fetchTrackSpeed = async (
  track: TrackSpeedTarget | null | undefined,
): Promise<number | null> => {
  if (!isValidTrackTarget(track)) return null;
  const key = buildTrackSpeedKey(track);
  const cached = readCache(key);
  if (cached !== undefined) return cached;
  const getApi = window.api?.player?.getTrackSpeed;
  if (!getApi) return null;

  const startClearEpoch = globalClearEpoch;
  const startKeyEpoch = keyWriteEpoch.get(key) ?? 0;
  const startEvictedFloor = evictedEpochFloor;

  try {
    const res = await getApi(toTrackSpeedTarget(track));
    if (res?.success !== true) return null;
    const normalized = res.data == null ? null : normalizePlaybackSpeed(res.data);
    const resolved = normalized === null || isDefaultPlaybackSpeed(normalized) ? null : normalized;

    const currentKeyEpoch = keyWriteEpoch.get(key);
    const isUnchanged =
      globalClearEpoch === startClearEpoch &&
      (currentKeyEpoch !== undefined
        ? currentKeyEpoch === startKeyEpoch
        : startKeyEpoch === 0 && evictedEpochFloor === startEvictedFloor);
    if (isUnchanged) {
      writeCache(key, resolved);
    }
    return resolved;
  } catch {
    return null;
  }
};

/**
 * 保存单曲记忆播放倍速，1.0 自动转为删除记录，仅在 IPC 成功后更新缓存
 * @param track - 曲目身份信息
 * @param speed - 目标倍速
 * @returns 是否保存成功
 */
export const saveTrackSpeed = async (
  track: TrackSpeedTarget | null | undefined,
  speed: number,
): Promise<boolean> => {
  if (!isValidTrackTarget(track)) return false;
  const safeSpeed = normalizePlaybackSpeed(speed);
  if (safeSpeed === null) return false;
  if (isDefaultPlaybackSpeed(safeSpeed)) {
    return removeTrackSpeed(track);
  }
  const setApi = window.api?.player?.setTrackSpeed;
  if (!setApi) return false;

  const key = buildTrackSpeedKey(track);
  bumpKeyWriteEpoch(key);
  try {
    const res = await setApi(toTrackSpeedTarget(track), safeSpeed);
    if (res?.success !== true) return false;
    bumpKeyWriteEpoch(key);
    writeCache(key, safeSpeed);
    return true;
  } catch {
    return false;
  }
};

/**
 * 删除单曲记忆播放倍速，仅在 IPC 成功后更新缓存
 * @param track - 曲目身份信息
 * @returns 是否删除成功
 */
export const removeTrackSpeed = async (
  track: TrackSpeedTarget | null | undefined,
): Promise<boolean> => {
  if (!isValidTrackTarget(track)) return false;
  const deleteApi = window.api?.player?.deleteTrackSpeed;
  if (!deleteApi) return false;

  const key = buildTrackSpeedKey(track);
  bumpKeyWriteEpoch(key);
  try {
    const res = await deleteApi(toTrackSpeedTarget(track));
    if (res?.success !== true) return false;
    bumpKeyWriteEpoch(key);
    writeCache(key, null);
    return true;
  } catch {
    return false;
  }
};

/**
 * 清空全部单曲记忆播放倍速及渲染层缓存
 * @returns 是否清空成功
 */
export const clearAllTrackSpeeds = async (): Promise<boolean> => {
  const clearApi = window.api?.player?.clearTrackSpeeds;
  if (!clearApi) return false;

  globalClearEpoch += 1;
  try {
    const res = await clearApi();
    if (res?.success !== true) return false;
    globalClearEpoch += 1;
    speedCache.clear();
    keyWriteEpoch.clear();
    return true;
  } catch {
    return false;
  }
};
