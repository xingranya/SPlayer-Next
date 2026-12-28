import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { DesktopLyricSettings, DesktopLyricWindowState } from "@shared/types/settings";
import type { NowPlayingSnapshot } from "@shared/types/nowPlaying";

const mocks = vi.hoisted(() => ({
  win: null as any,
  createWindow: vi.fn(),
  broadcast: vi.fn(),
  setTrayDesktopLyric: vi.fn(),
  setTrayDesktopLyricLocked: vi.fn(),
  getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 100 })),
  desktopLyricConfig: null as unknown as DesktopLyricSettings,
  windowState: null as unknown as DesktopLyricWindowState,
  nowPlayingSnap: null as unknown as NowPlayingSnapshot,
  playStateListeners: new Set<(data: { playing: boolean; state: string }) => void>(),
  unsubPlayStateSpy: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: vi.fn(),
  screen: {
    getCursorScreenPoint: mocks.getCursorScreenPoint,
    getDisplayMatching: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
  },
}));
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }));
vi.mock("./create", () => ({ createWindow: mocks.createWindow }));
vi.mock("@main/services/tray", () => ({
  setTrayDesktopLyric: mocks.setTrayDesktopLyric,
  setTrayDesktopLyricLocked: mocks.setTrayDesktopLyricLocked,
}));
vi.mock("@main/utils/broadcast", () => ({ broadcast: mocks.broadcast }));
vi.mock("@main/utils/config", () => ({ isLinux: false, isWin: false }));
vi.mock("@main/utils/lifecycle", () => ({ isAppQuitting: () => false }));
vi.mock("@main/store", () => ({
  store: {
    get: (key: string) => {
      if (key === "desktopLyric") return mocks.desktopLyricConfig;
      if (key === "windowStates.desktopLyric") return mocks.windowState;
      return undefined;
    },
    set: (key: string, value: unknown) => {
      if (key === "windowStates.desktopLyric") {
        mocks.windowState = value as DesktopLyricWindowState;
      } else if (key === "windowStates.desktopLyric.visible") {
        mocks.windowState.visible = value as boolean;
      }
    },
  },
}));
vi.mock("@main/services/nowPlaying", () => ({
  snapshot: () => mocks.nowPlayingSnap,
  onPlayStateChangeEvent: (listener: (data: { playing: boolean; state: string }) => void) => {
    mocks.playStateListeners.add(listener);
    return () => {
      mocks.unsubPlayStateSpy();
      mocks.playStateListeners.delete(listener);
    };
  },
}));

const emitPlayState = (playing: boolean, state = playing ? "playing" : "paused"): void => {
  mocks.nowPlayingSnap = {
    ...mocks.nowPlayingSnap,
    playing,
    state: state as NowPlayingSnapshot["state"],
  };
  for (const listener of [...mocks.playStateListeners]) {
    listener({ playing, state });
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  mocks.playStateListeners.clear();
  mocks.unsubPlayStateSpy.mockClear();
  mocks.broadcast.mockClear();
  mocks.setTrayDesktopLyric.mockClear();
  mocks.setTrayDesktopLyricLocked.mockClear();
  mocks.getCursorScreenPoint.mockClear();

  mocks.desktopLyricConfig = {
    orientation: "horizontal",
    fontSize: 24,
    fontWeight: 600,
    fontFamily: "",
    showTranslation: true,
    doubleLine: true,
    align: "center",
    wordByWord: true,
    playedColor: "rgb(254, 121, 113)",
    unplayedColor: "rgb(255, 255, 255)",
    strokeColor: "rgba(0, 0, 0, 0.5)",
    backgroundMask: false,
    backgroundMaskColor: "rgba(0, 0, 0, 0.3)",
    alwaysShowSongInfo: false,
    limitBounds: false,
    animation: true,
    alwaysOnTop: true,
    locked: false,
    hideOnPause: true,
    hideOnPauseDelayMs: 2000,
    useCSSDrag: false,
  };
  mocks.windowState = {
    width: 800,
    height: 200,
    x: 100,
    y: 100,
    visible: false,
  };
  mocks.nowPlayingSnap = {
    track: null,
    lyric: [],
    source: null,
    position: 1200,
    playing: true,
    state: "playing",
    speed: 1,
    lyricOffsetMs: 0,
    sendTimestamp: 5000,
  };

  let destroyed = false;
  mocks.win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setZoomFactor: vi.fn(),
      isDestroyed: () => destroyed,
    }),
    loadURL: vi.fn(),
    loadFile: vi.fn(),
    getBounds: vi.fn(() => ({ x: 100, y: 100, width: 800, height: 200 })),
    getContentBounds: vi.fn(() => ({ x: 100, y: 100, width: 800, height: 200 })),
    setBounds: vi.fn(),
    setMinimumSize: vi.fn(),
    setMaximumSize: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setMovable: vi.fn(),
    setResizable: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    show: vi.fn(),
    showInactive: vi.fn(),
    hide: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(() => {
      destroyed = true;
      mocks.win.emit("closed");
    }),
    isDestroyed: () => destroyed,
  });

  mocks.createWindow.mockClear();
  mocks.createWindow.mockImplementation(() => mocks.win);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("桌面歌词暂停自动隐藏", () => {
  it("暂停延迟到期后隐藏窗口并停止光标轮询，不改变打开状态", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    expect(mocks.win.show).toHaveBeenCalledOnce();
    const cursorCallsBeforePause = mocks.getCursorScreenPoint.mock.calls.length;

    emitPlayState(false, "paused");
    vi.advanceTimersByTime(1999);
    expect(mocks.win.hide).not.toHaveBeenCalled();

    // 重复的非播放态事件不会重置既有倒计时
    emitPlayState(false, "stopped");
    vi.advanceTimersByTime(1);

    expect(mocks.win.hide).toHaveBeenCalledOnce();
    expect(mocks.windowState.visible).toBe(true);
    expect(mocks.broadcast).not.toHaveBeenCalledWith("desktopLyric:visibilityChange", false);
    expect(mocks.setTrayDesktopLyric).not.toHaveBeenCalledWith(false);

    // 隐藏后不再继续轮询光标
    const cursorCallsAtHide = mocks.getCursorScreenPoint.mock.calls.length;
    expect(cursorCallsAtHide).toBeGreaterThanOrEqual(cursorCallsBeforePause);
    vi.advanceTimersByTime(600);
    expect(mocks.getCursorScreenPoint.mock.calls.length).toBe(cursorCallsAtHide);
  });

  it("在延迟到期前恢复播放会取消隐藏定时器并保持显示", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    emitPlayState(false, "paused");
    vi.advanceTimersByTime(1000);
    emitPlayState(true, "playing");
    vi.advanceTimersByTime(5000);

    expect(mocks.win.hide).not.toHaveBeenCalled();
    expect(mocks.win.showInactive).not.toHaveBeenCalled();
  });

  it("暂停隐藏后恢复播放会无焦点显示、重启光标轮询并补推播放位置快照", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");
    mocks.win.show.mockClear();
    mocks.win.setAlwaysOnTop.mockClear();
    mocks.win.webContents.send.mockClear();

    emitPlayState(false, "paused");
    vi.advanceTimersByTime(2000);
    expect(mocks.win.hide).toHaveBeenCalledOnce();

    const cursorCallsBeforeResume = mocks.getCursorScreenPoint.mock.calls.length;
    mocks.nowPlayingSnap = {
      ...mocks.nowPlayingSnap,
      position: 4567,
      playing: true,
      state: "playing",
      speed: 1.25,
      sendTimestamp: 98765,
    };
    emitPlayState(true, "playing");

    expect(mocks.win.showInactive).toHaveBeenCalledOnce();
    expect(mocks.win.show).not.toHaveBeenCalled();
    expect(mocks.win.focus).not.toHaveBeenCalled();
    expect(mocks.win.setAlwaysOnTop).toHaveBeenCalledWith(true, "screen-saver");
    expect(mocks.getCursorScreenPoint.mock.calls.length).toBeGreaterThan(cursorCallsBeforeResume);
    expect(mocks.win.webContents.send).toHaveBeenCalledWith("nowPlaying:position-sync", {
      position: 4567,
      playing: true,
      state: "playing",
      speed: 1.25,
      sendTimestamp: 98765,
    });
  });

  it("启用暂停隐藏且启动时未播放，首次就绪不显示窗口但保持开启状态", async () => {
    mocks.nowPlayingSnap = {
      ...mocks.nowPlayingSnap,
      playing: false,
      state: "idle",
    };
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    expect(mocks.win.show).not.toHaveBeenCalled();
    expect(mocks.windowState.visible).toBe(true);
    expect(mocks.setTrayDesktopLyric).toHaveBeenCalledWith(true);
    expect(mocks.broadcast).toHaveBeenCalledWith("desktopLyric:visibilityChange", true);
    expect(mocks.getCursorScreenPoint).not.toHaveBeenCalled();

    // 开始播放后无焦点显示
    emitPlayState(true, "playing");
    expect(mocks.win.showInactive).toHaveBeenCalledOnce();
  });

  it("隐藏状态下关闭暂停自动隐藏开关会立即无焦点恢复显示", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    emitPlayState(false, "paused");
    vi.advanceTimersByTime(2000);
    expect(mocks.win.hide).toHaveBeenCalledOnce();

    mocks.desktopLyricConfig.hideOnPause = false;
    service.applyDesktopLyricHideOnPause();

    expect(mocks.win.showInactive).toHaveBeenCalledOnce();
    expect(mocks.win.webContents.send).toHaveBeenCalledWith(
      "nowPlaying:position-sync",
      expect.objectContaining({ playing: false, position: 1200 }),
    );
  });

  it("修改隐藏延迟时会按新延迟重新计时", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    emitPlayState(false, "paused");
    vi.advanceTimersByTime(1000);
    mocks.desktopLyricConfig.hideOnPauseDelayMs = 500;
    service.applyDesktopLyricHideOnPause();

    vi.advanceTimersByTime(499);
    expect(mocks.win.hide).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.win.hide).toHaveBeenCalledOnce();
  });

  it("关闭桌面歌词窗口时清理定时器与播放状态订阅", async () => {
    const service = await import("./desktopLyric");
    service.createDesktopLyricWindow();
    mocks.win.emit("ready-to-show");

    emitPlayState(false, "paused");
    expect(mocks.playStateListeners.size).toBe(1);

    service.closeDesktopLyricWindow();
    expect(mocks.unsubPlayStateSpy).toHaveBeenCalledOnce();
    expect(mocks.playStateListeners.size).toBe(0);

    vi.advanceTimersByTime(5000);
    expect(mocks.win.hide).not.toHaveBeenCalled();
  });
});
