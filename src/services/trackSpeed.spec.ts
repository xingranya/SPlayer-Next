import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackSpeedTarget } from "@shared/types/player";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

/**
 * 创建可手动控制决议时机的异步对象
 * @returns 包含 promise 与 resolve/reject 的控制句柄
 */
const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const playerApiMocks = {
  getTrackSpeed: vi.fn(),
  setTrackSpeed: vi.fn(),
  deleteTrackSpeed: vi.fn(),
  clearTrackSpeeds: vi.fn(),
};

const makeTrack = (id: string): TrackSpeedTarget => ({
  id,
  source: "netease",
});

describe("渲染层单曲倍速缓存服务", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    (window as unknown as { api: { player: typeof playerApiMocks } }).api = {
      player: playerApiMocks,
    };
  });

  it("仅在 IPC success 为 true 时写入缓存，失败或异常不污染缓存", async () => {
    const { fetchTrackSpeed, getCachedTrackSpeed, removeTrackSpeed, saveTrackSpeed } =
      await import("./trackSpeed");
    const track = makeTrack("t-err");

    playerApiMocks.getTrackSpeed.mockResolvedValueOnce({ success: false, error: "UNKNOWN" });
    expect(await fetchTrackSpeed(track)).toBeNull();
    expect(getCachedTrackSpeed(track)).toBeUndefined();

    playerApiMocks.getTrackSpeed.mockRejectedValueOnce(new Error("ipc failed"));
    expect(await fetchTrackSpeed(track)).toBeNull();
    expect(getCachedTrackSpeed(track)).toBeUndefined();

    playerApiMocks.setTrackSpeed.mockResolvedValueOnce({ success: false, error: "UNKNOWN" });
    expect(await saveTrackSpeed(track, 1.5)).toBe(false);
    expect(getCachedTrackSpeed(track)).toBeUndefined();

    playerApiMocks.setTrackSpeed.mockResolvedValueOnce({ success: true });
    expect(await saveTrackSpeed(track, 1.5)).toBe(true);
    expect(getCachedTrackSpeed(track)).toBe(1.5);

    playerApiMocks.deleteTrackSpeed.mockRejectedValueOnce(new Error("delete failed"));
    expect(await removeTrackSpeed(track)).toBe(false);
    expect(getCachedTrackSpeed(track)).toBe(1.5);
  });

  it("支持 500 条 LRU 有界缓存淘汰与命中续期", async () => {
    const { fetchTrackSpeed, getCachedTrackSpeed, saveTrackSpeed } = await import("./trackSpeed");
    playerApiMocks.setTrackSpeed.mockResolvedValue({ success: true });
    playerApiMocks.getTrackSpeed.mockResolvedValue({ success: true, data: null });

    for (let i = 0; i < 500; i += 1) {
      await saveTrackSpeed(makeTrack(`track-${i}`), 1.25);
    }
    // 访问 track-0 使其刷新为最新，避免在写入第 501 条时被淘汰
    expect(getCachedTrackSpeed(makeTrack("track-0"))).toBe(1.25);

    await saveTrackSpeed(makeTrack("track-500"), 1.5);

    expect(getCachedTrackSpeed(makeTrack("track-0"))).toBe(1.25);
    expect(getCachedTrackSpeed(makeTrack("track-1"))).toBeUndefined();
    expect(getCachedTrackSpeed(makeTrack("track-500"))).toBe(1.5);

    // 重新查询被淘汰的条目可再次回填
    await fetchTrackSpeed(makeTrack("track-1"));
    expect(getCachedTrackSpeed(makeTrack("track-1"))).toBeNull();
  });

  it("并发 fetchTrackSpeed 在 saveTrackSpeed 后返回旧值时不会覆写新缓存", async () => {
    const { fetchTrackSpeed, getCachedTrackSpeed, saveTrackSpeed } = await import("./trackSpeed");
    const track = makeTrack("race-save");

    const pendingFetch = createDeferred<{ success: boolean; data: number | null }>();
    playerApiMocks.getTrackSpeed.mockReturnValueOnce(pendingFetch.promise);
    playerApiMocks.setTrackSpeed.mockResolvedValueOnce({ success: true });

    const fetchPromise = fetchTrackSpeed(track);
    await expect(saveTrackSpeed(track, 1.5)).resolves.toBe(true);
    expect(getCachedTrackSpeed(track)).toBe(1.5);

    pendingFetch.resolve({ success: true, data: null });
    await fetchPromise;

    expect(getCachedTrackSpeed(track)).toBe(1.5);
  });

  it("并发 fetchTrackSpeed 在 saveTrackSpeed 尚未完成但已发起时也不会覆写", async () => {
    const { fetchTrackSpeed, getCachedTrackSpeed, saveTrackSpeed } = await import("./trackSpeed");
    const track = makeTrack("race-inflight-save");

    const pendingFetch = createDeferred<{ success: boolean; data: number | null }>();
    const pendingSave = createDeferred<{ success: boolean }>();
    playerApiMocks.getTrackSpeed.mockReturnValueOnce(pendingFetch.promise);
    playerApiMocks.setTrackSpeed.mockReturnValueOnce(pendingSave.promise);

    const fetchPromise = fetchTrackSpeed(track);
    const savePromise = saveTrackSpeed(track, 1.75);

    pendingFetch.resolve({ success: true, data: 1.25 });
    await fetchPromise;
    expect(getCachedTrackSpeed(track)).toBeUndefined();

    pendingSave.resolve({ success: true });
    await expect(savePromise).resolves.toBe(true);
    expect(getCachedTrackSpeed(track)).toBe(1.75);
  });

  it("并发 fetchTrackSpeed 在 removeTrackSpeed 后返回旧倍速时不会复活旧缓存", async () => {
    const { fetchTrackSpeed, getCachedTrackSpeed, removeTrackSpeed } = await import("./trackSpeed");
    const track = makeTrack("race-remove");

    const pendingFetch = createDeferred<{ success: boolean; data: number | null }>();
    playerApiMocks.getTrackSpeed.mockReturnValueOnce(pendingFetch.promise);
    playerApiMocks.deleteTrackSpeed.mockResolvedValueOnce({ success: true });

    const fetchPromise = fetchTrackSpeed(track);
    await expect(removeTrackSpeed(track)).resolves.toBe(true);
    expect(getCachedTrackSpeed(track)).toBeNull();

    pendingFetch.resolve({ success: true, data: 1.5 });
    await fetchPromise;

    expect(getCachedTrackSpeed(track)).toBeNull();
  });

  it("并发 fetchTrackSpeed 在 clearAllTrackSpeeds 后返回旧值时不会回填脏缓存", async () => {
    const { clearAllTrackSpeeds, fetchTrackSpeed, getCachedTrackSpeed } =
      await import("./trackSpeed");
    const track = makeTrack("race-clear");

    const pendingFetch = createDeferred<{ success: boolean; data: number | null }>();
    playerApiMocks.getTrackSpeed.mockReturnValueOnce(pendingFetch.promise);
    playerApiMocks.clearTrackSpeeds.mockResolvedValueOnce({ success: true });

    const fetchPromise = fetchTrackSpeed(track);
    await expect(clearAllTrackSpeeds()).resolves.toBe(true);
    expect(getCachedTrackSpeed(track)).toBeUndefined();

    pendingFetch.resolve({ success: true, data: 1.5 });
    await fetchPromise;

    expect(getCachedTrackSpeed(track)).toBeUndefined();
  });
});
