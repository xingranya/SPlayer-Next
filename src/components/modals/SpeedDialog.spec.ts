import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { reactive } from "vue";
import { createI18n } from "vue-i18n";
import type { Track } from "@shared/types/player";
import SpeedDialog from "./SpeedDialog.vue";

const mocks = vi.hoisted(() => ({
  status: {
    speed: 1.0,
    pitch: 0,
    pitchSync: true,
  },
  media: {
    track: null as Track | null,
  },
  player: {
    setSpeed: vi.fn(),
    setPitch: vi.fn(),
    setPitchSync: vi.fn(),
  },
  trackSpeed: {
    fetchTrackSpeed: vi.fn(),
    saveTrackSpeed: vi.fn(),
    removeTrackSpeed: vi.fn(),
  },
}));

vi.mock("@/stores/status", () => ({ useStatusStore: () => mocks.status }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => mocks.media }));
vi.mock("@/core/player", () => mocks.player);
vi.mock("@/services/trackSpeed", () => mocks.trackSpeed);

const createTrack = (id: string, source: Track["source"] = "netease"): Track => ({
  id,
  source,
  title: `Track ${id}`,
  artists: [],
  album: { id: "alb-1", name: "Album" },
  duration: 180_000,
});

const SSwitchStub = {
  name: "SSwitch",
  props: ["modelValue", "disabled"],
  emits: ["update:modelValue"],
  template:
    '<button type="button" role="switch" :aria-checked="String(Boolean(modelValue))" :disabled="disabled" @click="!disabled && $emit(\'update:modelValue\', !modelValue)" />',
};

const SSliderStub = {
  name: "SSlider",
  props: ["modelValue", "min", "max", "step", "disabled"],
  emits: ["change", "drag-end"],
  template: '<div class="s-slider-stub" :data-value="modelValue" />',
};

const wrappers: VueWrapper[] = [];

const mountDialog = (open = true) => {
  const wrapper = mount(SpeedDialog, {
    props: { open },
    global: {
      plugins: [
        createI18n({ legacy: false, locale: "zh-CN", missingWarn: false, fallbackWarn: false }),
      ],
      stubs: {
        SDialog: {
          props: ["open", "title", "width"],
          template: '<div v-if="open"><slot /><slot name="footer" /></div>',
        },
        SButton: {
          props: ["type", "variant", "size", "disabled"],
          template: '<button type="button" :disabled="disabled"><slot /></button>',
        },
        SSwitch: SSwitchStub,
        SSlider: SSliderStub,
      },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
};

/** 获取「记住这首歌的倍速」开关 */
const getRememberSwitch = (wrapper: VueWrapper) => wrapper.findAllComponents(SSwitchStub)[0];

/** 获取速度滑块 */
const getSpeedSlider = (wrapper: VueWrapper) => wrapper.findAllComponents(SSliderStub)[0];

/** 按文案查找预设按钮或重置按钮 */
const findButtonByText = (wrapper: VueWrapper, text: string) =>
  wrapper.findAll("button").find((button) => button.text().trim() === text)!;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.status = reactive({ speed: 1.0, pitch: 0, pitchSync: true });
  mocks.media = reactive({ track: createTrack("1001") });
  mocks.player.setSpeed.mockImplementation(async (speed: number) => {
    mocks.status.speed = speed;
  });
  mocks.player.setPitch.mockImplementation(async (pitch: number) => {
    mocks.status.pitch = pitch;
  });
  mocks.player.setPitchSync.mockImplementation(async (sync: boolean) => {
    mocks.status.pitchSync = sync;
  });
  mocks.trackSpeed.fetchTrackSpeed.mockResolvedValue(null);
  mocks.trackSpeed.saveTrackSpeed.mockResolvedValue(true);
  mocks.trackSpeed.removeTrackSpeed.mockResolvedValue(true);
});

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
});

describe("SpeedDialog 单曲倍速记忆交互", () => {
  it("打开弹窗时查询当前曲目记忆并回显开关，无当前曲目时禁用开关", async () => {
    const track = createTrack("song-a");
    mocks.media.track = track;
    mocks.trackSpeed.fetchTrackSpeed.mockResolvedValueOnce(1.25);

    const wrapper = mountDialog(false);
    expect(mocks.trackSpeed.fetchTrackSpeed).not.toHaveBeenCalled();

    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(mocks.trackSpeed.fetchTrackSpeed).toHaveBeenCalledWith(track);
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);
    expect(getRememberSwitch(wrapper).props("disabled")).toBe(false);

    mocks.media.track = null;
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);
    expect(getRememberSwitch(wrapper).props("disabled")).toBe(true);

    await getRememberSwitch(wrapper).trigger("click");
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.trackSpeed.removeTrackSpeed).not.toHaveBeenCalled();
  });

  it("切歌异步查询受 loadSeq 保护，旧曲目迟到响应不覆盖新曲目状态", async () => {
    const trackA = createTrack("song-a");
    const trackB = createTrack("song-b");
    let resolveA!: (value: number | null) => void;
    let resolveB!: (value: number | null) => void;

    mocks.media.track = trackA;
    mocks.trackSpeed.fetchTrackSpeed
      .mockImplementationOnce(
        () =>
          new Promise<number | null>((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<number | null>((resolve) => {
            resolveB = resolve;
          }),
      );

    const wrapper = mountDialog(true);
    mocks.media.track = trackB;
    await flushPromises();

    resolveB(null);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);

    resolveA(1.5);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);
  });

  it("开关关闭时拖动倍速与点击预设不写入记忆", async () => {
    const wrapper = mountDialog(true);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);

    getSpeedSlider(wrapper).vm.$emit("change", 1.25);
    getSpeedSlider(wrapper).vm.$emit("drag-end", 1.25);
    await findButtonByText(wrapper, "1.5x").trigger("click");
    await flushPromises();

    expect(mocks.player.setSpeed).toHaveBeenCalledWith(1.25);
    expect(mocks.player.setSpeed).toHaveBeenCalledWith(1.5);
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.trackSpeed.removeTrackSpeed).not.toHaveBeenCalled();
  });

  it("开启开关时非 1.0x 立即保存，1.0x 先保持开启并在拖动或点预设后保存", async () => {
    const track = createTrack("song-1");
    mocks.media.track = track;
    mocks.status.speed = 1.25;
    const wrapper = mountDialog(true);
    await flushPromises();

    await getRememberSwitch(wrapper).trigger("click");
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);
    expect(mocks.trackSpeed.saveTrackSpeed).toHaveBeenCalledWith(track, 1.25);

    vi.clearAllMocks();
    mocks.media.track = createTrack("song-2");
    mocks.status.speed = 1.0;
    await flushPromises();

    await getRememberSwitch(wrapper).trigger("click");
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();

    getSpeedSlider(wrapper).vm.$emit("change", 1.4);
    await flushPromises();
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();

    getSpeedSlider(wrapper).vm.$emit("drag-end", 1.4);
    await flushPromises();
    expect(mocks.trackSpeed.saveTrackSpeed).toHaveBeenCalledWith(mocks.media.track, 1.4);
  });

  it("开关开启时调回 1.0x 或点击重置均删除记忆并关闭开关", async () => {
    const track = createTrack("song-reset");
    mocks.media.track = track;
    mocks.status.speed = 1.5;
    mocks.trackSpeed.fetchTrackSpeed.mockResolvedValue(1.5);
    const wrapper = mountDialog(true);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    await findButtonByText(wrapper, "1x").trigger("click");
    await flushPromises();
    expect(mocks.player.setSpeed).toHaveBeenCalledWith(1.0);
    expect(mocks.trackSpeed.removeTrackSpeed).toHaveBeenCalledWith(track);
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);

    vi.clearAllMocks();
    mocks.status.speed = 1.25;
    await getRememberSwitch(wrapper).trigger("click");
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    await findButtonByText(wrapper, "common.reset").trigger("click");
    await flushPromises();
    expect(mocks.player.setSpeed).toHaveBeenCalledWith(1.0);
    expect(mocks.player.setPitch).toHaveBeenCalledWith(0);
    expect(mocks.player.setPitchSync).toHaveBeenCalledWith(true);
    expect(mocks.trackSpeed.removeTrackSpeed).toHaveBeenCalledWith(track);
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);
  });

  it("取消勾选记忆开关仅删除记忆，保持当前播放倍速不突变", async () => {
    const track = createTrack("song-uncheck");
    mocks.media.track = track;
    mocks.status.speed = 1.5;
    mocks.trackSpeed.fetchTrackSpeed.mockResolvedValue(1.5);
    const wrapper = mountDialog(true);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    await getRememberSwitch(wrapper).trigger("click");
    await flushPromises();

    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);
    expect(mocks.trackSpeed.removeTrackSpeed).toHaveBeenCalledWith(track);
    expect(mocks.player.setSpeed).not.toHaveBeenCalled();
    expect(mocks.status.speed).toBe(1.5);
  });

  it("外部 status.speed 变化仅同步滑块显示，不覆写单曲记忆", async () => {
    const track = createTrack("song-external");
    mocks.media.track = track;
    mocks.status.speed = 1.25;
    mocks.trackSpeed.fetchTrackSpeed.mockResolvedValue(1.25);
    const wrapper = mountDialog(true);
    await flushPromises();
    vi.clearAllMocks();

    mocks.status.speed = 1.75;
    await flushPromises();

    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.75);
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.trackSpeed.removeTrackSpeed).not.toHaveBeenCalled();

    mocks.status.speed = 1.0;
    await flushPromises();
    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.0);
    expect(mocks.trackSpeed.saveTrackSpeed).not.toHaveBeenCalled();
    expect(mocks.trackSpeed.removeTrackSpeed).not.toHaveBeenCalled();
  });

  it("在途异步查询未返回时提前切换开关、调速或重置，迟到响应不覆写开关状态", async () => {
    const trackA = createTrack("song-pending-toggle");
    let resolvePendingA!: (value: number | null) => void;
    mocks.media.track = trackA;
    mocks.trackSpeed.fetchTrackSpeed.mockImplementationOnce(
      () =>
        new Promise<number | null>((resolve) => {
          resolvePendingA = resolve;
        }),
    );

    const wrapper = mountDialog(true);
    await getRememberSwitch(wrapper).trigger("click");
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    resolvePendingA(null);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    const trackB = createTrack("song-pending-reset");
    let resolvePendingB!: (value: number | null) => void;
    mocks.trackSpeed.fetchTrackSpeed.mockImplementationOnce(
      () =>
        new Promise<number | null>((resolve) => {
          resolvePendingB = resolve;
        }),
    );
    mocks.media.track = trackB;
    await flushPromises();

    await getRememberSwitch(wrapper).trigger("click");
    await findButtonByText(wrapper, "common.reset").trigger("click");
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);

    resolvePendingB(1.5);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(false);

    const trackC = createTrack("song-pending-commit");
    let resolvePendingC!: (value: number | null) => void;
    mocks.trackSpeed.fetchTrackSpeed.mockImplementationOnce(
      () =>
        new Promise<number | null>((resolve) => {
          resolvePendingC = resolve;
        }),
    );
    mocks.media.track = trackC;
    await flushPromises();

    await getRememberSwitch(wrapper).trigger("click");
    getSpeedSlider(wrapper).vm.$emit("drag-end", 1.25);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);

    resolvePendingC(null);
    await flushPromises();
    expect(getRememberSwitch(wrapper).props("modelValue")).toBe(true);
  });

  it("拖拽未松手时切歌或点击重置，滑块 localSpeed 立即复位而不残留", async () => {
    const trackA = createTrack("song-drag-a");
    const trackB = createTrack("song-drag-b");
    mocks.media.track = trackA;
    mocks.status.speed = 1.0;

    const wrapper = mountDialog(true);
    await flushPromises();

    getSpeedSlider(wrapper).vm.$emit("change", 1.65);
    await flushPromises();
    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.65);

    mocks.media.track = trackB;
    await flushPromises();
    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.0);

    getSpeedSlider(wrapper).vm.$emit("change", 1.65);
    await flushPromises();
    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.65);

    await findButtonByText(wrapper, "common.reset").trigger("click");
    await flushPromises();
    expect(getSpeedSlider(wrapper).props("modelValue")).toBe(1.0);
  });
});
