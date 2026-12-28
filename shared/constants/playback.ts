import type { TransitionPreference } from "@shared/types/player";

/** 覆盖四十秒候选窗口，让已选中的乐句有足够时间提交到音频回调 */
export const AUTOMIX_LOOKAHEAD_MS = 45_000;
/** 只在实际入场前预热变速器，避免提前几十秒改变当前歌曲的速度 */
export const AUTOMIX_ARM_LEAD_MS = 2000;

/** 按墙钟时间提前安排交接，包含原生检测窗口和提交余量。 */
export const TRANSITION_LOOKAHEAD_MS: Record<TransitionPreference, number> = {
  conservative: 5000,
  standard: 6000,
  eager: 9000,
};

/** 最小播放倍速 */
export const PLAYBACK_SPEED_MIN = 0.5;
/** 最大播放倍速 */
export const PLAYBACK_SPEED_MAX = 2.0;
/** 默认播放倍速（不持久化） */
export const PLAYBACK_SPEED_DEFAULT = 1.0;
/** 播放倍速浮点比较容差 */
export const PLAYBACK_SPEED_EPSILON = 1e-4;

/**
 * 校验并将播放倍速归一化到合法范围
 * @param speed - 待校验的倍速值
 * @returns 合法范围内的倍速；非有限数或非数字时返回 null
 */
export const normalizePlaybackSpeed = (speed: number): number | null => {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return null;
  return Math.max(PLAYBACK_SPEED_MIN, Math.min(PLAYBACK_SPEED_MAX, speed));
};

/**
 * 判断倍速是否在默认倍速（1.0）容差范围内
 * @param speed - 倍速值
 * @returns 是否可视为默认倍速
 */
export const isDefaultPlaybackSpeed = (speed: number): boolean =>
  Number.isFinite(speed) && Math.abs(speed - PLAYBACK_SPEED_DEFAULT) < PLAYBACK_SPEED_EPSILON;
