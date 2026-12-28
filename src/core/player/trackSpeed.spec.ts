import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { reactive } from "vue";
import type { IpcResponse, Track } from "@shared/types/player";

const mocks = vi.hoisted(() => {
  const tracks: Track[] = [
    { id: "track-a", source: "netease", title: "Track A", artists: [], duration: 120000 },
    { id: "track-b", source: "netease", title: "Track B", artists: [], duration: 120000 },
    {
      id: "track-c",
      source: "local",
      path: "C:/music/c.flac",
      title: "Track C",
      artists: [],
      duration: 120000,
    },
  ];
  const queueRef = { value: [...tracks] };
  const status = {
    state: "playing" as "idle" | "loading" | "playing" | "paused" | "stopped",
    position: 0,
    duration: 120000,
    volume: 1,
    currentSource: null as string | null,
    outputDevices: [] as { id: string; name: string; isDefault: boolean }[],
    trackLoading: false,
    transitioning: false,
    transitionMode: "crossfade" as "crossfade" | "automix" | "gapless",
    playIndex: 0,
    repeatMode: "list" as "list" | "one",
    shuffleMode: "off" as "off" | "on",
    heartMode: false,
    fmMode: false,
    speed: 1.0,
    pitch: 0,
    pitchSync: true,
    lyricOffsetMs: 0,
    abLoop: { enable: false, pointA: null, pointB: null },
    get isPlaying() {
      return this.state === "playing";
    },
    get currentIndex() {
      return this.currentTrack ? this.playIndex : -1;
    },
    get currentTrack(): Track | null {
      return queueRef.value[this.playIndex] ?? null;
    },
    get currentPlaybackContext() {
      return undefined;
    },
  };
  const media = {
    track: null as Track | null,
    playbackContext: undefined,
    setTrack(track: Track) {
      this.track = track;
    },
    setPlaybackContext: vi.fn(),
    enrichTrack: vi.fn(),
    updateLyricIndex: vi.fn(),
    setLyric: vi.fn(),
  };
  const settings = {
    syncSystem: vi.fn().mockResolvedValue(undefined),
    preset: { skipKeywordsSongs: false, skipTrackKeywords: [] as string[] },
    player: {
      preloadNextTrack: true,
      transitionMode: "crossfade" as "none" | "crossfade" | "automix",
      transitionPreference: "standard" as "conservative" | "standard" | "eager",
      automixCrossfadeFallback: false,
      songLevel: "hq",
      allowTrialPlay: false,
      pauseOnDeviceSwitch: false,
      outputDevice: null as string | null,
      rememberDeviceVolume: false,
    },
    system: {
      cache: { songCache: { enabled: true, cacheStreaming: true } },
      player: {
        autoPlay: true,
        rememberLastTrack: false,
        loudnessNormalization: false,
        equalizer: { enabled: false, preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
      },
      lyric: { enableOnlineTTMLLyric: false },
      localLyric: { enableLocalLyricOverride: false, repoDirs: [] as string[] },
    },
    lyric: {
      lyricSourcePreference: "auto",
      lyricSourceOrder: [] as string[],
      lyricFormatOrder: [] as string[],
      smartPreferOnline: false,
      preferPluginLyric: false,
    },
  };

  return {
    tracks,
    queueRef,
    status,
    media,
    settings,
    restoreQueue: vi.fn().mockResolvedValue(undefined),
    resolveTrackSource: vi.fn(),
    load: vi.fn(),
    stop: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    seek: vi.fn(),
    setSpeed: vi.fn(),
    prepareNext: vi.fn(),
    cancelPrepared: vi.fn(),
    transitionPrepared: vi.fn(),
    getTrackSpeed: vi.fn(),
    setTrackSpeed: vi.fn(),
    deleteTrackSpeed: vi.fn(),
    clearTrackSpeeds: vi.fn(),
    playbackSetSpeed: vi.fn(),
  };
});

vi.mock("./fm", () => ({}));
vi.mock("./stats", () => ({ installPlayStats: vi.fn(), onTrackEnded: vi.fn() }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => mocks.status }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => mocks.media }));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => mocks.settings }));
vi.mock("@/stores/streaming", () => ({
  useStreamingStore: () => ({ init: vi.fn().mockResolvedValue(undefined), activeServerId: null }),
}));
vi.mock("@/stores/plugins", () => ({
  usePluginsStore: () => ({ load: vi.fn().mockResolvedValue(undefined), list: [] }),
}));
vi.mock("@/stores/history", () => ({ useHistoryStore: () => ({ record: vi.fn() }) }));
vi.mock("@/stores/library", () => ({ useLibraryStore: vi.fn() }));
vi.mock("@/stores/queue", () => ({
  queue: mocks.queueRef,
  queueLength: {
    get value() {
      return mocks.queueRef.value.length;
    },
  },
  restoreQueue: mocks.restoreQueue,
  setQueue: (items: Track[]) => {
    mocks.queueRef.value = [...items];
  },
  updateQueueTracks: vi.fn(),
  getTrack: (idx: number) => mocks.queueRef.value[idx] ?? null,
  getQueueItem: () => undefined,
}));
vi.mock("@/services/playback", () => ({
  reset: vi.fn(),
  setCurrentTime: vi.fn((pos: number) => pos),
  getCurrentTime: vi.fn(() => mocks.status.position),
  setSpeed: mocks.playbackSetSpeed,
  setDuration: vi.fn(),
  setPlaying: vi.fn(),
  setSeeking: vi.fn(),
  setFftFrame: vi.fn(),
}));
vi.mock("@/services/lyric/loader", () => ({ beginLoad: vi.fn(), loadForTrack: vi.fn() }));
vi.mock("@/services/lyric/preload", () => ({
  preloadLyricForTrack: vi.fn(),
  invalidatePreloadedLyric: vi.fn(),
}));
vi.mock("@/services/coverLoader", () => ({ loadCoverForTrack: vi.fn() }));
vi.mock("@/services/abLoop", () => ({ reset: vi.fn(), checkLoop: vi.fn() }));
vi.mock("@/services/autoClose", () => ({
  onTrackEnded: () => false,
  shouldStopAfterCurrentTrack: () => false,
}));
vi.mock("@/services/cacheScheduler", () => ({ cancel: vi.fn(), schedule: vi.fn(), tick: vi.fn() }));
vi.mock("@/services/deviceVolume", () => ({ getDeviceVolume: vi.fn(), setDeviceVolume: vi.fn() }));
vi.mock("@/services/audioSource", () => ({ resolveTrackSource: mocks.resolveTrackSource }));
vi.mock("@/services/automix", () => ({
  isAutoMixReady: () => false,
  connectAutoMixComponents: () => vi.fn(),
}));
vi.mock("@/composables/useFavorite", () => ({
  useFavorite: () => ({ isLiked: () => false, toggle: vi.fn() }),
}));
vi.mock("@/composables/useToast", () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/utils/color", () => ({ extractColorFromUrl: vi.fn() }));
vi.mock("@/utils/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/errors")>()),
  handleError: vi.fn(),
}));
vi.mock("@/utils/preset/skipKeywords", () => ({ shouldSkipKeywordTrack: () => false }));
vi.mock("@/i18n", () => ({ default: { global: { t: (k: string) => k, te: () => true } } }));

describe("单曲记忆倍速与播放器联动", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.queueRef = reactive(mocks.queueRef);
    mocks.status = reactive(mocks.status);
    mocks.media = reactive(mocks.media);
    mocks.settings = reactive(mocks.settings);
    mocks.queueRef.value = [...mocks.tracks];
    mocks.media.track = mocks.tracks[0]!;
    Object.assign(mocks.status, {
      state: "playing",
      position: 0,
      duration: 120000,
      volume: 1,
      currentSource: null,
      trackLoading: false,
      transitioning: false,
      playIndex: 0,
      repeatMode: "list",
      shuffleMode: "off",
      heartMode: false,
      fmMode: false,
      speed: 1.0,
      pitch: 0,
    });
    Object.assign(mocks.settings.player, {
      preloadNextTrack: true,
      transitionMode: "crossfade",
      transitionPreference: "standard",
      automixCrossfadeFallback: false,
    });

    mocks.resolveTrackSource.mockImplementation(async (track: Track) => ({
      source: track.path ?? `C:/cache/${track.id}.bin`,
      fromCache: track.source !== "local",
      provider: track.source === "local" ? "local" : "cache",
    }));
    mocks.load.mockImplementation(async () => ({
      success: true,
      data: {
        detail: {},
        mediaInfo: { duration: 120000 },
        playback: {
          position: 0,
          state: "playing",
          speed: mocks.status.speed,
          timestamp: Date.now(),
        },
      },
    }));
    mocks.stop.mockResolvedValue({ success: true });
    mocks.play.mockResolvedValue({ success: true });
    mocks.pause.mockResolvedValue({ success: true });
    mocks.seek.mockResolvedValue({ success: true });
    mocks.setSpeed.mockResolvedValue({ success: true });
    mocks.prepareNext.mockResolvedValue({ ready: true });
    mocks.cancelPrepared.mockResolvedValue({ success: true });
    mocks.transitionPrepared.mockResolvedValue({
      success: true,
      data: {
        detail: {},
        mediaInfo: { duration: 120000 },
        playback: {
          position: 0,
          state: "playing",
          speed: mocks.status.speed,
          timestamp: Date.now(),
        },
      },
    });
    mocks.getTrackSpeed.mockResolvedValue({ success: true, data: null } satisfies IpcResponse<
      number | null
    >);
    mocks.setTrackSpeed.mockResolvedValue({ success: true });
    mocks.deleteTrackSpeed.mockResolvedValue({ success: true });
    mocks.clearTrackSpeeds.mockResolvedValue({ success: true });

    Object.assign(window, {
      api: {
        player: {
          load: mocks.load,
          stop: mocks.stop,
          play: mocks.play,
          pause: mocks.pause,
          seek: mocks.seek,
          setSpeed: mocks.setSpeed,
          setVolume: vi.fn().mockResolvedValue({ success: true }),
          setNormalizationEnabled: vi.fn().mockResolvedValue({ success: true }),
          setEqualizerBands: vi.fn().mockResolvedValue({ success: true }),
          setPreampGain: vi.fn().mockResolvedValue({ success: true }),
          setEqualizerEnabled: vi.fn().mockResolvedValue({ success: true }),
          getOutputDevices: vi.fn().mockResolvedValue({ success: true, data: [] }),
          setPauseOnDeviceSwitch: vi.fn().mockResolvedValue({ success: true }),
          setOutputDevice: vi.fn().mockResolvedValue({ success: true }),
          syncPlayMode: vi.fn(),
          syncQueueIndex: vi.fn(),
          syncLikeState: vi.fn(),
          onEvent: vi.fn(() => vi.fn()),
          prepareNext: mocks.prepareNext,
          cancelPrepared: mocks.cancelPrepared,
          transitionPrepared: mocks.transitionPrepared,
          getTrackSpeed: mocks.getTrackSpeed,
          setTrackSpeed: mocks.setTrackSpeed,
          deleteTrackSpeed: mocks.deleteTrackSpeed,
          clearTrackSpeeds: mocks.clearTrackSpeeds,
        },
        nowPlaying: {
          onLyricOffsetChange: vi.fn(),
          requestSnapshot: vi.fn().mockResolvedValue({ lyricOffsetMs: 0 }),
        },
      },
    });
  });

  afterEach(async () => {
    const preloader = await import("@/services/nextTrackPreloader");
    preloader.disposeNextTrackPreload();
  });

  it("initPlayer 恢复队列后读取当前曲目记忆倍速并应用", async () => {
    mocks.getTrackSpeed.mockResolvedValueOnce({ success: true, data: 1.5 });
    const { initPlayer } = await import("./index");
    await initPlayer();

    expect(mocks.getTrackSpeed).toHaveBeenNthCalledWith(1, {
      id: "track-a",
      source: "netease",
    });
    expect(mocks.setSpeed).toHaveBeenCalledWith(1.5);
    expect(mocks.status.speed).toBe(1.5);
    expect(mocks.playbackSetSpeed).toHaveBeenCalledWith(1.5);
  });

  it("initPlayer 在无记忆或空队列时对齐倍速到 1.0", async () => {
    mocks.status.speed = 1.75;
    mocks.queueRef.value = [];
    mocks.status.playIndex = -1;
    const { initPlayer } = await import("./index");
    await initPlayer();

    expect(mocks.getTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.setSpeed).toHaveBeenCalledWith(1.0);
    expect(mocks.status.speed).toBe(1.0);
    expect(mocks.playbackSetSpeed).toHaveBeenCalledWith(1.0);
  });

  it("restoreLastTrack 独立调用时恢复上一首记忆倍速", async () => {
    mocks.getTrackSpeed.mockResolvedValueOnce({ success: true, data: 1.35 });
    const { restoreLastTrack } = await import("./index");
    await restoreLastTrack();

    expect(mocks.setSpeed).toHaveBeenCalledWith(1.35);
    expect(mocks.status.speed).toBe(1.35);
    expect(mocks.load).toHaveBeenCalledOnce();
  });

  it("loadTrack 切歌时优先同步 stop，无记忆回落 1.0，有记忆切换目标倍速", async () => {
    const callOrder: string[] = [];
    mocks.stop.mockImplementation(async () => {
      callOrder.push("stop");
      return { success: true };
    });
    mocks.getTrackSpeed.mockImplementation(async (target: { id: string }) => {
      callOrder.push(`getTrackSpeed:${target.id}`);
      return { success: true, data: target.id === "track-c" ? 1.5 : null };
    });
    mocks.setSpeed.mockImplementation(async (v: number) => {
      callOrder.push(`setSpeed:${v}`);
      return { success: true };
    });
    mocks.load.mockImplementation(async () => {
      callOrder.push("load");
      return {
        success: true,
        data: {
          detail: {},
          mediaInfo: { duration: 120000 },
          playback: {
            position: 0,
            state: "playing",
            speed: mocks.status.speed,
            timestamp: Date.now(),
          },
        },
      };
    });

    mocks.status.speed = 1.25;
    const { playAtIndex } = await import("./index");
    await playAtIndex(1);

    expect(callOrder.slice(0, 4)).toEqual(["stop", "getTrackSpeed:track-b", "setSpeed:1", "load"]);
    expect(mocks.status.speed).toBe(1.0);

    await playAtIndex(2);
    expect(mocks.setSpeed).toHaveBeenLastCalledWith(1.5);
    expect(mocks.status.speed).toBe(1.5);
  });

  it("快速连切 A -> B 受 trackToken 保护，A 迟到响应不覆盖 B 的 1.0x", async () => {
    const deferredA = Promise.withResolvers<IpcResponse<number | null>>();
    mocks.getTrackSpeed.mockImplementation((target: { id: string }) => {
      if (target.id === "track-a") return deferredA.promise;
      return Promise.resolve({ success: true, data: null });
    });

    mocks.status.speed = 1.25;
    const { playFrom } = await import("./index");

    const pendingA = playFrom([mocks.tracks[0]!]);
    const pendingB = playFrom([mocks.tracks[1]!]);
    await pendingB;

    expect(mocks.status.speed).toBe(1.0);
    expect(mocks.media.track?.id).toBe("track-b");

    deferredA.resolve({ success: true, data: 1.5 });
    await pendingA;
    await flushPromises();

    expect(mocks.status.speed).toBe(1.0);
    expect(mocks.setSpeed).not.toHaveBeenCalledWith(1.5);
    expect(mocks.media.track?.id).toBe("track-b");
  });

  it.each(["crossfade", "none"] as const)(
    "trySmartTransition 倍速一致时正常提交 %s 交接",
    async (mode) => {
      const { saveTrackSpeed } = await import("@/services/trackSpeed");
      await saveTrackSpeed(mocks.tracks[1]!, 1.25);

      mocks.settings.player.transitionMode = mode;
      mocks.status.speed = 1.25;
      mocks.status.duration = 20000;
      mocks.transitionPrepared.mockResolvedValueOnce({
        success: true,
        data: {
          detail: {},
          mediaInfo: { duration: 120000 },
          playback: { position: 0, state: "playing", speed: 1.25, timestamp: Date.now() },
        },
      });

      const preloader = await import("@/services/nextTrackPreloader");
      preloader.scheduleNextTrackPreload();
      await flushPromises();

      const { trySmartTransition } = await import("./index");
      await trySmartTransition(15000);

      expect(mocks.transitionPrepared).toHaveBeenCalledOnce();
      if (mode === "none") {
        expect(mocks.transitionPrepared.mock.calls[0]?.[5]).toBe("gapless");
      }
      expect(mocks.status.playIndex).toBe(1);
      expect(mocks.status.speed).toBe(1.25);
    },
  );

  it.each([
    { currentSpeed: 1.25, nextSavedSpeed: null, desc: "1.25 -> 1.0" },
    { currentSpeed: 1.0, nextSavedSpeed: 1.5, desc: "1.0 -> 1.5" },
  ])(
    "trySmartTransition 异速 ($desc) 时跳过交接并保留预载槽位供曲尾常规切歌复用",
    async ({ currentSpeed, nextSavedSpeed }) => {
      mocks.getTrackSpeed.mockResolvedValue({ success: true, data: nextSavedSpeed });
      const preloader = await import("@/services/nextTrackPreloader");
      preloader.scheduleNextTrackPreload();
      await flushPromises();

      // 预载结果保留了目标倍速与原生槽位
      const slot = preloader.peekPreparedTrack(mocks.tracks[1]!);
      expect(slot?.preparedId).toBeTruthy();
      expect(slot?.trackSpeed).toBe(nextSavedSpeed ?? 1.0);

      mocks.status.speed = currentSpeed;
      mocks.status.duration = 20000;
      const { trySmartTransition } = await import("./index");
      const { handleEvent } = await import("./events");

      await trySmartTransition(15000);
      expect(mocks.transitionPrepared).not.toHaveBeenCalled();
      expect(mocks.status.playIndex).toBe(0);

      // 曲尾自然结束走常规切歌，复用预载 preparedId 并切换至目标倍速
      await handleEvent({ type: "ended" });
      expect(mocks.status.playIndex).toBe(1);
      expect(mocks.status.speed).toBe(nextSavedSpeed ?? 1.0);
      expect(mocks.load).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ preparedId: slot?.preparedId }),
      );
    },
  );

  it("同曲重播与热替换重载保持当前会话倍速不变", async () => {
    mocks.status.speed = 1.4;
    const streamingTrack: Track = {
      id: "stream-1",
      source: "streaming",
      serverId: "srv",
      originalId: "1",
      title: "Stream",
      artists: [],
      duration: 120000,
    };
    mocks.media.track = streamingTrack;
    const { restartCurrentTrack, reloadCurrentTrack } = await import("./index");

    await restartCurrentTrack();
    expect(mocks.status.speed).toBe(1.4);
    expect(mocks.setSpeed).not.toHaveBeenCalled();

    await reloadCurrentTrack(false);
    expect(mocks.status.speed).toBe(1.4);
    expect(mocks.setSpeed).not.toHaveBeenCalled();
  });

  it("外部 status 事件调速与 player.setSpeed 只改会话倍速，不调用 setTrackSpeed", async () => {
    const { handleEvent } = await import("./events");
    const player = await import("./index");

    await handleEvent({
      type: "status",
      data: {
        state: "playing",
        position: 1000,
        duration: 120000,
        volume: 1,
        speed: 1.75,
        isFinished: false,
      },
    });
    expect(mocks.status.speed).toBe(1.75);
    expect(mocks.playbackSetSpeed).toHaveBeenCalledWith(1.75);
    expect(mocks.setTrackSpeed).not.toHaveBeenCalled();

    await player.setSpeed(1.5);
    expect(mocks.status.speed).toBe(1.5);
    expect(mocks.setSpeed).toHaveBeenCalledWith(1.5);
    expect(mocks.playbackSetSpeed).toHaveBeenCalledWith(1.5);
    expect(mocks.setTrackSpeed).not.toHaveBeenCalled();
  });

  it("缺失 window.api.player.setSpeed 时，player.setSpeed 仍可安全更新会话倍速", async () => {
    delete (window.api.player as Partial<typeof window.api.player>).setSpeed;
    const player = await import("./index");

    await player.setSpeed(1.6);
    expect(mocks.status.speed).toBe(1.6);
    expect(mocks.playbackSetSpeed).toHaveBeenCalledWith(1.6);
  });

  it("在途 setSpeed(1.25) 失败时切到同记忆 1.25 曲目会补调 setSpeed，不卡在 1.0", async () => {
    const firstSetSpeed = Promise.withResolvers<IpcResponse>();
    mocks.setSpeed
      .mockReturnValueOnce(firstSetSpeed.promise)
      .mockResolvedValueOnce({ success: true });
    mocks.getTrackSpeed.mockResolvedValue({ success: true, data: 1.25 });

    const player = await import("./index");
    const pendingInitialSpeed = player.setSpeed(1.25);
    const switching = player.playAtIndex(1);

    await flushPromises();
    expect(mocks.setSpeed).toHaveBeenCalledTimes(1);

    firstSetSpeed.resolve({ success: false });
    await pendingInitialSpeed;
    await switching;

    expect(mocks.setSpeed).toHaveBeenCalledTimes(2);
    expect(mocks.setSpeed).toHaveBeenLastCalledWith(1.25);
    expect(mocks.status.speed).toBe(1.25);
    expect(mocks.playbackSetSpeed).toHaveBeenLastCalledWith(1.25);
  });

  it("load() 挂起期间并发 setSpeed(1.5) 先完成，旧 playback 快照不能把倍速拉回 1.0", async () => {
    const deferredLoad = Promise.withResolvers<IpcResponse<unknown>>();
    mocks.load.mockReturnValueOnce(deferredLoad.promise);

    const player = await import("./index");
    const loading = player.playAtIndex(1);
    await flushPromises();

    await player.setSpeed(1.5);
    expect(mocks.status.speed).toBe(1.5);
    mocks.playbackSetSpeed.mockClear();

    deferredLoad.resolve({
      success: true,
      data: {
        detail: {},
        mediaInfo: { duration: 120000 },
        playback: { position: 0, state: "playing", speed: 1.0, timestamp: Date.now() },
      },
    });
    await loading;

    expect(mocks.status.speed).toBe(1.5);
    expect(mocks.playbackSetSpeed).not.toHaveBeenCalledWith(1.0);
  });

  it("在途 setSpeed(1.5) 尚未落盘时，trySmartTransition 感知目标倍速差异并跳过交接", async () => {
    mocks.getTrackSpeed.mockResolvedValue({ success: true, data: null });
    const preloader = await import("@/services/nextTrackPreloader");
    preloader.scheduleNextTrackPreload();
    await flushPromises();

    const deferredSpeed = Promise.withResolvers<IpcResponse>();
    mocks.setSpeed.mockReturnValueOnce(deferredSpeed.promise);

    mocks.status.speed = 1.0;
    mocks.status.duration = 20000;
    const player = await import("./index");

    const pendingSpeed = player.setSpeed(1.5);
    await player.trySmartTransition(15000);
    expect(mocks.transitionPrepared).not.toHaveBeenCalled();

    deferredSpeed.resolve({ success: true });
    await pendingSpeed;
  });
});
