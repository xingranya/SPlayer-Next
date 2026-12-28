/** 副行相对主行的字号缩放比例 */
export const SECONDARY_FONT_SCALE = 0.82;

/** 单行模式行高倍数 */
export const SINGLE_LINE_HEIGHT = 1.4;

/** 双行模式收紧后的行高倍数，降低两行叠加占用并保留字符上下余量 */
export const DOUBLE_LINE_HEIGHT = 1.22;

const MAX_VERTICAL_INSET = 4;
const MIN_VERTICAL_INSET = 1;

export interface TaskbarLyricTypographyInput {
  /** 任务栏可用高度（DIP） */
  layoutHeight: number;
  /** 用户期望字号（px） */
  fontSize: number;
  /** 是否开启双行模式 */
  doubleLine: boolean;
}

export interface TaskbarLyricTypography {
  /** 钳制后的主行字号（px） */
  fontSize: number;
  /** 副行字号（px） */
  secondaryFontSize: number;
  /** 应用到容器的行高倍数 */
  lineHeight: number;
  /** 容器上下留白（px） */
  verticalInset: number;
  /** 去除上下留白后的内容区可用高度（px） */
  availableHeight: number;
  /** 当前排版占用总高度（px） */
  totalHeight: number;
}

/**
 * 计算任务栏歌词在不同任务栏高度与单/双行模式下的安全字号与留白
 * @param input - 布局高度、目标字号与双行开关
 * @returns 钳制后的字号、行高与留白指标
 */
export const computeTaskbarLyricTypography = (
  input: TaskbarLyricTypographyInput,
): TaskbarLyricTypography => {
  const lineHeight = input.doubleLine ? DOUBLE_LINE_HEIGHT : SINGLE_LINE_HEIGHT;
  const lineUnits = input.doubleLine ? 1 + SECONDARY_FONT_SCALE : 1;
  const safeLayoutHeight =
    Number.isFinite(input.layoutHeight) && input.layoutHeight > 0 ? input.layoutHeight : 0;
  const safeRequestedFontSize =
    Number.isFinite(input.fontSize) && input.fontSize > 0 ? input.fontSize : 0;

  if (safeLayoutHeight === 0 || safeRequestedFontSize === 0) {
    return {
      fontSize: 0,
      secondaryFontSize: 0,
      lineHeight,
      verticalInset: 0,
      availableHeight: 0,
      totalHeight: 0,
    };
  }

  const requestedHeight = safeRequestedFontSize * lineHeight * lineUnits;
  const effectiveMinInset = Math.min(MIN_VERTICAL_INSET, safeLayoutHeight / 4);
  const verticalInset = Math.min(
    MAX_VERTICAL_INSET,
    Math.max(effectiveMinInset, (safeLayoutHeight - requestedHeight) / 2),
  );
  const availableHeight = Math.max(0, safeLayoutHeight - verticalInset * 2);
  const maxFontSize = availableHeight / (lineHeight * lineUnits);
  const fontSize = Math.floor(Math.min(safeRequestedFontSize, maxFontSize) * 100) / 100;
  const secondaryFontSize = fontSize * SECONDARY_FONT_SCALE;
  const totalHeight = fontSize * lineHeight * lineUnits;

  return {
    fontSize,
    secondaryFontSize,
    lineHeight,
    verticalInset,
    availableHeight,
    totalHeight,
  };
};
