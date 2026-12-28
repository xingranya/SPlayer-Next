<script setup lang="ts">
import {
  PLAYBACK_SPEED_DEFAULT,
  PLAYBACK_SPEED_MAX,
  PLAYBACK_SPEED_MIN,
  isDefaultPlaybackSpeed,
} from "@shared/constants/playback";
import { buildTrackSpeedKey } from "@shared/utils/track";
import * as player from "@/core/player";
import { fetchTrackSpeed, removeTrackSpeed, saveTrackSpeed } from "@/services/trackSpeed";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";

const props = defineProps<{ open: boolean }>();

const emit = defineEmits<{ "update:open": [value: boolean] }>();

const { t } = useI18n();
const status = useStatusStore();
const media = useMediaStore();

const SPEED_STEP = 0.05;
const PITCH_MIN = -12;
const PITCH_MAX = 12;
const PITCH_STEP = 1;

/** 速度快捷值 */
const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

/** 当前正在播放的曲目 */
const currentTrack = computed(() => media.track);
/** 是否记住当前曲目的倍速 */
const rememberForTrack = ref(false);
/** 异步读取记忆倍速的请求序号，防止切歌或关窗后陈旧回写 */
let loadSeq = 0;

/** 拖拽中的临时值（松手才下发到引擎） */
const localSpeed = ref(status.speed);
const localPitch = ref(status.pitch);

watchEffect(() => {
  localSpeed.value = status.speed;
});
watchEffect(() => {
  localPitch.value = status.pitch;
});

watch(
  () => [props.open, currentTrack.value ? buildTrackSpeedKey(currentTrack.value) : null] as const,
  async ([open]) => {
    const seq = ++loadSeq;
    rememberForTrack.value = false;
    localSpeed.value = status.speed;
    localPitch.value = status.pitch;
    const track = currentTrack.value;
    if (!open || !track) return;
    const saved = await fetchTrackSpeed(track);
    if (seq !== loadSeq || !props.open) return;
    rememberForTrack.value = saved !== null;
  },
  { immediate: true },
);

const formatSpeed = (v: number): string => `${v.toFixed(2)}x`;
const formatPresetSpeed = (v: number): string =>
  Number.isInteger(v) ? `${v}x` : `${v.toString().replace(/0+$/, "").replace(/\.$/, "")}x`;
const formatPitch = (n: number): string => {
  if (n === 0) return t("speed.semitone", { n: 0 });
  return t("speed.semitone", { n: n > 0 ? `+${n}` : String(n) });
};

const isPresetActive = (v: number): boolean => Math.abs(localSpeed.value - v) < 1e-3;

/**
 * 在开启单曲记忆时同步持久化当前速度，调回 1.0x 时清除记忆并关闭开关
 * @param speed - 目标播放倍速
 */
const syncRememberedSpeed = (speed: number): void => {
  const track = currentTrack.value;
  if (!rememberForTrack.value || !track) return;
  ++loadSeq;
  if (isDefaultPlaybackSpeed(speed)) {
    rememberForTrack.value = false;
    void removeTrackSpeed(track);
    return;
  }
  void saveTrackSpeed(track, speed);
};

/**
 * 切换「记住这首歌的倍速」开关
 * @param enabled - 开关目标状态
 */
const onRememberToggle = (enabled: boolean): void => {
  const track = currentTrack.value;
  if (!track) return;
  ++loadSeq;
  if (enabled) {
    rememberForTrack.value = true;
    if (!isDefaultPlaybackSpeed(localSpeed.value)) {
      void saveTrackSpeed(track, localSpeed.value);
    }
    return;
  }
  rememberForTrack.value = false;
  void removeTrackSpeed(track);
};

const onSpeedChange = (v: number): void => {
  localSpeed.value = v;
};

/**
 * 拖动松手后应用会话倍速，并按记忆开关状态同步单曲记忆
 * @param v - 提交的播放倍速
 */
const onSpeedCommit = (v: number): void => {
  player.setSpeed(v).catch(() => {});
  syncRememberedSpeed(v);
};

/**
 * 点击预设倍速后应用会话倍速，并按记忆开关状态同步单曲记忆
 * @param v - 预设播放倍速
 */
const onPresetClick = (v: number): void => {
  localSpeed.value = v;
  player.setSpeed(v).catch(() => {});
  syncRememberedSpeed(v);
};

const onPitchChange = (v: number): void => {
  localPitch.value = v;
};
const onPitchCommit = (v: number): void => {
  player.setPitch(v).catch(() => {});
};

const onSyncToggle = (v: boolean): void => {
  player.setPitchSync(v).catch(() => {});
};

/** 重置播放速度、音调，并清除当前曲目的单曲倍速记忆 */
const handleReset = (): void => {
  ++loadSeq;
  localSpeed.value = PLAYBACK_SPEED_DEFAULT;
  localPitch.value = 0;
  player.setSpeed(PLAYBACK_SPEED_DEFAULT).catch(() => {});
  player.setPitch(0).catch(() => {});
  player.setPitchSync(true).catch(() => {});
  rememberForTrack.value = false;
  if (currentTrack.value) {
    void removeTrackSpeed(currentTrack.value);
  }
};
</script>

<template>
  <SDialog
    :open="open"
    :title="t('speed.title')"
    width="440px"
    @update:open="emit('update:open', $event)"
  >
    <div class="flex flex-col gap-5">
      <!-- 速度 -->
      <div class="flex flex-col gap-2.5">
        <div class="flex items-baseline justify-between">
          <span class="text-sm text-on-surface">{{ t("speed.speed") }}</span>
          <span class="text-sm text-primary tabular-nums">{{ formatSpeed(localSpeed) }}</span>
        </div>
        <!-- 快捷预设 -->
        <div class="flex flex-wrap gap-1.5">
          <SButton
            v-for="preset in SPEED_PRESETS"
            :key="preset"
            :type="isPresetActive(preset) ? 'primary' : 'default'"
            :variant="isPresetActive(preset) ? 'secondary' : 'ghost'"
            size="small"
            class="flex-1 min-w-12 tabular-nums"
            @click="onPresetClick(preset)"
          >
            {{ formatPresetSpeed(preset) }}
          </SButton>
        </div>
        <SSlider
          :model-value="localSpeed"
          :min="PLAYBACK_SPEED_MIN"
          :max="PLAYBACK_SPEED_MAX"
          :step="SPEED_STEP"
          @change="onSpeedChange"
          @drag-end="onSpeedCommit"
        >
          <template #popover="{ value }">{{ formatSpeed(value) }}</template>
        </SSlider>
      </div>

      <!-- 记住单曲倍速 -->
      <div class="flex items-center justify-between" :class="!currentTrack && 'opacity-50'">
        <span class="text-sm text-on-surface">{{ t("speed.rememberTrack") }}</span>
        <SSwitch
          :model-value="rememberForTrack"
          :disabled="!currentTrack"
          @update:model-value="onRememberToggle"
        />
      </div>

      <!-- 音调同步 -->
      <div class="flex items-center justify-between">
        <div class="flex flex-col">
          <span class="text-sm text-on-surface">{{ t("speed.pitchSync") }}</span>
          <span class="text-xs text-on-surface-variant/70">{{ t("speed.pitchSyncTip") }}</span>
        </div>
        <SSwitch :model-value="status.pitchSync" @update:model-value="onSyncToggle" />
      </div>

      <!-- 音调（同步关闭时禁用，不隐藏） -->
      <div
        class="flex flex-col gap-2 transition-opacity"
        :class="!status.pitchSync && 'opacity-50'"
      >
        <div class="flex items-baseline justify-between">
          <span class="text-sm text-on-surface">{{ t("speed.pitch") }}</span>
          <span class="text-sm text-primary tabular-nums">{{ formatPitch(localPitch) }}</span>
        </div>
        <SSlider
          :model-value="localPitch"
          :min="PITCH_MIN"
          :max="PITCH_MAX"
          :step="PITCH_STEP"
          :disabled="!status.pitchSync"
          center-fill
          @change="onPitchChange"
          @drag-end="onPitchCommit"
        >
          <template #popover="{ value }">{{ formatPitch(value) }}</template>
        </SSlider>
      </div>
    </div>

    <template #footer>
      <SButton variant="secondary" @click="handleReset">{{ t("common.reset") }}</SButton>
    </template>
  </SDialog>
</template>
