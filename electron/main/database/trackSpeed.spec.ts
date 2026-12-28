// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track, TrackSpeedTarget } from "@shared/types/player";
import { toTrackSpeedTarget } from "@shared/utils/track";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));
vi.mock("./index", () => ({ getDb: () => state.db }));

import {
  buildTrackSpeedKey,
  clearTrackSpeeds,
  deleteTrackSpeed,
  getTrackSpeed,
  setTrackSpeed,
} from "./trackSpeed";

describe("单曲播放倍速 DAO", () => {
  beforeEach(() => {
    state.db = new DatabaseSync(":memory:");
    state.db.exec(`CREATE TABLE track_playback_speed (
      track_key TEXT PRIMARY KEY,
      speed REAL NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    state.db?.close();
  });

  it("buildTrackSpeedKey 为各来源生成稳定隔离的全局键，toTrackSpeedTarget 仅保留纯身份字段", () => {
    expect(buildTrackSpeedKey({ id: "local:/music/a.flac", source: "local" })).toBe(
      "local:local:/music/a.flac",
    );
    expect(buildTrackSpeedKey({ id: "10086", source: "netease" })).toBe("netease:10086");
    expect(buildTrackSpeedKey({ id: "001abc", source: "qqmusic" })).toBe("qqmusic:001abc");
    expect(buildTrackSpeedKey({ id: "hash-1", source: "kugou" })).toBe("kugou:hash-1");

    const streamA: TrackSpeedTarget = { id: "srv-a:song-1", source: "streaming" };
    const streamB: TrackSpeedTarget = { id: "srv-b:song-1", source: "streaming" };
    expect(buildTrackSpeedKey(streamA)).toBe("streaming:srv-a:song-1");
    expect(buildTrackSpeedKey(streamB)).toBe("streaming:srv-b:song-1");
    expect(buildTrackSpeedKey(streamA)).not.toBe(buildTrackSpeedKey(streamB));

    const pluginA: TrackSpeedTarget = {
      id: "song-1",
      source: "plugin",
      plugin: { pluginId: "plugin-a" },
    };
    const pluginB: TrackSpeedTarget = {
      id: "song-1",
      source: "plugin",
      plugin: { pluginId: "plugin-b" },
    };
    const pluginMissing: TrackSpeedTarget = { id: "song-1", source: "plugin" };
    expect(buildTrackSpeedKey(pluginA)).toBe("plugin:plugin-a:song-1");
    expect(buildTrackSpeedKey(pluginB)).toBe("plugin:plugin-b:song-1");
    expect(buildTrackSpeedKey(pluginA)).not.toBe(buildTrackSpeedKey(pluginB));
    expect(buildTrackSpeedKey(pluginMissing)).toBe("plugin::song-1");

    const fullTrack: Track = {
      id: "song-1",
      source: "plugin",
      plugin: {
        pluginId: "plugin-a",
        source: "custom",
        musicInfo: { id: "song-1", name: "Song", artists: ["Artist"] } as unknown as NonNullable<
          Track["plugin"]
        >["musicInfo"],
      },
      title: "Song",
      artists: [{ name: "Artist" }],
      duration: 180_000,
    };
    expect(toTrackSpeedTarget(fullTrack)).toEqual({
      id: "song-1",
      source: "plugin",
      plugin: { pluginId: "plugin-a" },
    });
  });

  it("支持读写、覆盖更新并刷新 updated_at", () => {
    const track: TrackSpeedTarget = { id: "123", source: "netease" };
    expect(getTrackSpeed(track)).toBeNull();

    const nowSpy = vi.spyOn(Date, "now").mockReturnValueOnce(1000).mockReturnValueOnce(2000);
    expect(setTrackSpeed(track, 1.25)).toBe(true);
    expect(getTrackSpeed(track)).toBe(1.25);

    const firstRow = state
      .db!.prepare("SELECT speed, updated_at FROM track_playback_speed")
      .get() as {
      speed: number;
      updated_at: number;
    };
    expect(firstRow).toEqual({ speed: 1.25, updated_at: 1000 });

    expect(setTrackSpeed(track, 1.5)).toBe(true);
    expect(getTrackSpeed(track)).toBe(1.5);

    const secondRow = state
      .db!.prepare("SELECT speed, updated_at FROM track_playback_speed")
      .get() as {
      speed: number;
      updated_at: number;
    };
    expect(secondRow).toEqual({ speed: 1.5, updated_at: 2000 });
    expect(nowSpy).toHaveBeenCalledTimes(2);
  });

  it("执行范围夹逼、非有限数拒绝与空身份防护", () => {
    const track: TrackSpeedTarget = { id: "track-1", source: "local" };

    expect(setTrackSpeed(track, 0.2)).toBe(true);
    expect(getTrackSpeed(track)).toBe(0.5);

    expect(setTrackSpeed(track, 3.5)).toBe(true);
    expect(getTrackSpeed(track)).toBe(2.0);

    // 非有限数拒绝且不破坏既有记忆
    expect(setTrackSpeed(track, Number.NaN)).toBe(false);
    expect(setTrackSpeed(track, Number.POSITIVE_INFINITY)).toBe(false);
    expect(setTrackSpeed(track, Number.NEGATIVE_INFINITY)).toBe(false);
    expect(getTrackSpeed(track)).toBe(2.0);

    // 空 id / source 防护
    const emptyId = { id: "   ", source: "local" } as TrackSpeedTarget;
    const emptySource = { id: "1", source: "" } as unknown as TrackSpeedTarget;
    expect(setTrackSpeed(emptyId, 1.25)).toBe(false);
    expect(setTrackSpeed(emptySource, 1.25)).toBe(false);
    expect(getTrackSpeed(emptyId)).toBeNull();
    expect(getTrackSpeed(emptySource)).toBeNull();
    deleteTrackSpeed(emptyId);

    const rows = state.db!.prepare("SELECT track_key FROM track_playback_speed").all();
    expect(rows).toHaveLength(1);
  });

  it("设置 1.0 或容差内值会删除记录，支持单条删除与全量清空", () => {
    const trackA: TrackSpeedTarget = { id: "a", source: "netease" };
    const trackB: TrackSpeedTarget = { id: "b", source: "qqmusic" };

    expect(setTrackSpeed(trackA, 1.25)).toBe(true);
    expect(setTrackSpeed(trackA, 1.0)).toBe(true);
    expect(getTrackSpeed(trackA)).toBeNull();

    expect(setTrackSpeed(trackA, 1.5)).toBe(true);
    expect(setTrackSpeed(trackA, 1.00001)).toBe(true);
    expect(getTrackSpeed(trackA)).toBeNull();

    expect(setTrackSpeed(trackA, 1.5)).toBe(true);
    expect(setTrackSpeed(trackA, 0.99999)).toBe(true);
    expect(getTrackSpeed(trackA)).toBeNull();

    expect(setTrackSpeed(trackA, 1.25)).toBe(true);
    expect(setTrackSpeed(trackB, 1.75)).toBe(true);
    deleteTrackSpeed(trackA);
    expect(getTrackSpeed(trackA)).toBeNull();
    expect(getTrackSpeed(trackB)).toBe(1.75);

    clearTrackSpeeds();
    expect(getTrackSpeed(trackB)).toBeNull();
    expect(state.db!.prepare("SELECT COUNT(*) as cnt FROM track_playback_speed").get()).toEqual({
      cnt: 0,
    });
  });
});
