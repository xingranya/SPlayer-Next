import { isDefaultPlaybackSpeed, normalizePlaybackSpeed } from "@shared/constants/playback";
import type { TrackSpeedTarget } from "@shared/types/player";
import { buildTrackSpeedKey } from "@shared/utils/track";
import { getDb } from "./index";

export { buildTrackSpeedKey };

/**
 * 校验单曲倍速身份参数是否合法
 * @param track - 待校验的曲目身份
 * @returns 是否包含非空的 source 与 id
 */
const isValidTrackSpeedTarget = (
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
 * 读取单曲记忆的播放倍速
 * @param track - 曲目身份信息
 * @returns 合法的记忆倍速；未记住、入参非法或为默认值时返回 null
 */
export const getTrackSpeed = (track: TrackSpeedTarget): number | null => {
  if (!isValidTrackSpeedTarget(track)) return null;
  const row = getDb()
    .prepare("SELECT speed FROM track_playback_speed WHERE track_key = ?")
    .get(buildTrackSpeedKey(track)) as { speed: number } | undefined;
  if (!row) return null;
  const normalized = normalizePlaybackSpeed(row.speed);
  if (normalized === null || isDefaultPlaybackSpeed(normalized)) return null;
  return normalized;
};

/**
 * 保存单曲播放倍速，默认倍速 1.0（含容差内）会删除已有记录
 * @param track - 曲目身份信息
 * @param speed - 目标播放倍速
 * @returns 参数合法并完成写入或删除时返回 true，否则返回 false
 */
export const setTrackSpeed = (track: TrackSpeedTarget, speed: number): boolean => {
  if (!isValidTrackSpeedTarget(track)) return false;
  const safeSpeed = normalizePlaybackSpeed(speed);
  if (safeSpeed === null) return false;
  const key = buildTrackSpeedKey(track);
  if (isDefaultPlaybackSpeed(safeSpeed)) {
    getDb().prepare("DELETE FROM track_playback_speed WHERE track_key = ?").run(key);
    return true;
  }
  getDb()
    .prepare(
      `INSERT INTO track_playback_speed (track_key, speed, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(track_key) DO UPDATE SET
         speed = excluded.speed,
         updated_at = excluded.updated_at`,
    )
    .run(key, safeSpeed, Date.now());
  return true;
};

/**
 * 删除指定曲目的记忆倍速
 * @param track - 曲目身份信息
 */
export const deleteTrackSpeed = (track: TrackSpeedTarget): void => {
  if (!isValidTrackSpeedTarget(track)) return;
  getDb()
    .prepare("DELETE FROM track_playback_speed WHERE track_key = ?")
    .run(buildTrackSpeedKey(track));
};

/**
 * 清空所有单曲记忆的播放倍速
 */
export const clearTrackSpeeds = (): void => {
  getDb().prepare("DELETE FROM track_playback_speed").run();
};
