// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCode } from "@shared/types/errors";
import type { TrackSpeedTarget } from "@shared/types/player";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  mediaEvent: (_event: { type: string; rate?: number }) => {},
  getTrackSpeed: vi.fn(),
  setTrackSpeed: vi.fn(),
  deleteTrackSpeed: vi.fn(),
  clearTrackSpeeds: vi.fn(),
  instSetSpeed: vi.fn(),
  mediaSetRate: vi.fn(),
  nowPlayingOnSpeedChange: vi.fn(),
  sendToMain: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, callback: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, callback),
    on: vi.fn(),
  },
  powerMonitor: { on: vi.fn() },
  app: { on: vi.fn(), once: vi.fn() },
}));

vi.mock("@main/database/trackSpeed", () => ({
  getTrackSpeed: mocks.getTrackSpeed,
  setTrackSpeed: mocks.setTrackSpeed,
  deleteTrackSpeed: mocks.deleteTrackSpeed,
  clearTrackSpeeds: mocks.clearTrackSpeeds,
}));

vi.mock("@main/services/engine", () => {
  const player = {
    setSpeed: mocks.instSetSpeed,
    getSpeed: () => 1,
    getVolume: () => 0.8,
    getDuration: () => 180,
    getPosition: () => 12,
    getStatus: () => ({ state: "playing" }),
  };
  return {
    getPlayer: () => player,
    onPlayerCreated: vi.fn(),
    onPlayerReset: vi.fn(),
    resetPlayer: vi.fn(),
  };
});

vi.mock("@main/services/playerControl", () => ({
  playerControl: { syncQueueIndex: vi.fn() },
}));
vi.mock("@main/services/playerPreload", () => ({
  prepareNextTrack: vi.fn(),
  cancelPreparedTrack: vi.fn(),
  takeTransitionReady: vi.fn(),
  setCurrentTransitionRange: vi.fn(),
  getTransitionEndMs: (end: number) => end,
  getPreparedAutoMixPlan: vi.fn(),
  installPreparedAutoMixStems: vi.fn(),
}));
vi.mock("@main/services/automix/planner", () => ({ canAutoMix: () => true }));
vi.mock("./vocalBalance", () => ({ activeVocals: () => null, commitVocalTrack: vi.fn() }));
vi.mock("@main/utils/logger", () => ({
  playerLog: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@main/services/media", () => ({
  setMetadata: vi.fn(),
  setPlayState: vi.fn(),
  setTimeline: vi.fn(),
  setRate: mocks.mediaSetRate,
  onEvent: (callback: typeof mocks.mediaEvent) => {
    mocks.mediaEvent = callback;
  },
}));
vi.mock("@main/services/nowPlaying", () => ({
  onSpeedChange: mocks.nowPlayingOnSpeedChange,
  prepareTransition: vi.fn(),
  onPlayStateChange: vi.fn(),
  onPosition: vi.fn(),
  onLikeStateChange: vi.fn(),
}));
vi.mock("@main/utils/broadcast", () => ({ sendToMain: mocks.sendToMain }));
vi.mock("@main/server/broadcast", () => ({ wsBroadcast: vi.fn() }));
vi.mock("@main/utils/encoding", () => ({}));
vi.mock("@main/utils/protocol", () => ({ toCacheUrl: () => undefined }));
vi.mock("@main/utils/config", () => ({ appName: "SPlayer", getSongCacheDir: () => "cache" }));
vi.mock("@main/utils/fetchBytes", () => ({}));
vi.mock("@main/utils/powerBlocker", () => ({}));
vi.mock("@main/utils/metadata", () => ({
  parseArtists: () => [],
  parseAlbum: () => undefined,
  formatArtists: () => "",
  artistNames: () => [],
}));
vi.mock("@main/services/lastfm", () => ({
  onTrackLoaded: vi.fn(),
  onStopped: vi.fn(),
  onEnded: vi.fn(),
  onState: vi.fn(),
  onPosition: vi.fn(),
  onRepeatOneRestart: vi.fn(),
}));
vi.mock("@main/services/neteaseScrobble", () => ({
  onTrackLoaded: vi.fn(),
  onStopped: vi.fn(),
  onEnded: vi.fn(),
  onState: vi.fn(),
  onPosition: vi.fn(),
  onRepeatOneRestart: vi.fn(),
}));
vi.mock("@main/services/streaming/playback", () => ({
  prepareStreamingPlayback: vi.fn(),
  startStreamingPlayback: vi.fn(),
  stopStreamingPlayback: vi.fn(),
  onStreamingState: vi.fn(),
  onStreamingPosition: vi.fn(),
  onStreamingSeek: vi.fn(),
}));
vi.mock("@main/services/streaming/adapters/resolve", () => ({
  invalidateStreamingSession: vi.fn(),
}));
vi.mock("@main/services/device", () => ({
  cancelPendingReinit: vi.fn(),
  pauseForDeviceSwitch: vi.fn(),
  setPauseOnDeviceSwitch: vi.fn(),
  startDeviceMonitoring: vi.fn(),
  stopDeviceMonitoring: vi.fn(),
  requestReinit: vi.fn(),
}));
vi.mock("@main/services/songCache", () => ({}));
vi.mock("@main/services/thumbar", () => ({ getThumbar: () => null }));
vi.mock("@main/services/tray", () => ({
  setTraySongName: vi.fn(),
  setTrayPlayState: vi.fn(),
  setTrayPlayMode: vi.fn(),
  getTrayPlayMode: () => ({ repeat: "list", shuffle: "off" }),
  setTrayLikeState: vi.fn(),
}));
vi.mock("@main/services/thumbnail", () => ({ setTaskbarThumbnailCover: vi.fn() }));
vi.mock("@main/window", () => ({ getMainWindow: () => null, setTaskbarProgress: vi.fn() }));
vi.mock("@main/store", () => ({ store: { get: vi.fn() } }));

/**
 * 调用已注册的 IPC 处理器
 * @param name - 通道名称
 * @param args - 调用参数
 * @returns 处理器返回结果
 */
const invoke = (name: string, ...args: unknown[]) => mocks.handlers.get(name)!(null, ...args);

const sampleTrack: TrackSpeedTarget = { id: "1001", source: "netease" };

describe("播放器单曲倍速 IPC 与外部调速", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.handlers.clear();
    const { registerPlayerIpc } = await import("./player");
    registerPlayerIpc();
  });

  it("正确注册 4 个单曲倍速 IPC 通道并透传成功结果", async () => {
    mocks.getTrackSpeed.mockReturnValueOnce(1.25);
    expect(await invoke("player:getTrackSpeed", sampleTrack)).toEqual({
      success: true,
      data: 1.25,
    });
    expect(mocks.getTrackSpeed).toHaveBeenCalledWith(sampleTrack);

    mocks.setTrackSpeed.mockReturnValueOnce(true);
    expect(await invoke("player:setTrackSpeed", sampleTrack, 1.5)).toEqual({ success: true });
    expect(mocks.setTrackSpeed).toHaveBeenCalledWith(sampleTrack, 1.5);

    expect(await invoke("player:deleteTrackSpeed", sampleTrack)).toEqual({ success: true });
    expect(mocks.deleteTrackSpeed).toHaveBeenCalledWith(sampleTrack);

    expect(await invoke("player:clearTrackSpeeds")).toEqual({ success: true });
    expect(mocks.clearTrackSpeeds).toHaveBeenCalledOnce();
  });

  it("对非法入参或数据库异常返回规范响应", async () => {
    mocks.getTrackSpeed.mockReturnValueOnce(null);
    expect(await invoke("player:getTrackSpeed", { id: "", source: "local" })).toEqual({
      success: true,
      data: null,
    });

    mocks.setTrackSpeed.mockReturnValueOnce(false);
    expect(await invoke("player:setTrackSpeed", sampleTrack, Number.NaN)).toEqual({
      success: false,
      error: ErrorCode.UNKNOWN,
    });

    mocks.getTrackSpeed.mockImplementationOnce(() => {
      throw new Error("db read error");
    });
    expect(await invoke("player:getTrackSpeed", sampleTrack)).toEqual({
      success: false,
      error: ErrorCode.UNKNOWN,
    });

    mocks.setTrackSpeed.mockImplementationOnce(() => {
      throw new Error("db write error");
    });
    expect(await invoke("player:setTrackSpeed", sampleTrack, 1.25)).toEqual({
      success: false,
      error: ErrorCode.UNKNOWN,
    });

    mocks.deleteTrackSpeed.mockImplementationOnce(() => {
      throw new Error("db delete error");
    });
    expect(await invoke("player:deleteTrackSpeed", sampleTrack)).toEqual({
      success: false,
      error: ErrorCode.UNKNOWN,
    });

    mocks.clearTrackSpeeds.mockImplementationOnce(() => {
      throw new Error("db clear error");
    });
    expect(await invoke("player:clearTrackSpeeds")).toEqual({
      success: false,
      error: ErrorCode.UNKNOWN,
    });
  });

  it("系统媒体控件 SetRate 仅临时修改当前播放速度，不写入单曲记忆数据库", () => {
    mocks.mediaEvent({ type: "SetRate", rate: 1.5 });

    expect(mocks.instSetSpeed).toHaveBeenCalledWith(1.5);
    expect(mocks.mediaSetRate).toHaveBeenCalledWith(1.5);
    expect(mocks.nowPlayingOnSpeedChange).toHaveBeenCalledWith(1.5);
    expect(mocks.sendToMain).toHaveBeenCalledWith("player:event", {
      type: "status",
      data: {
        state: "playing",
        position: 12_000,
        duration: 180_000,
        volume: 0.8,
        speed: 1.5,
        isFinished: false,
      },
    });
    expect(mocks.setTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.deleteTrackSpeed).not.toHaveBeenCalled();
  });
});
