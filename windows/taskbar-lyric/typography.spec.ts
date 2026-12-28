import { describe, expect, it } from "vitest";
import {
  computeTaskbarLyricTypography,
  DOUBLE_LINE_HEIGHT,
  SECONDARY_FONT_SCALE,
  SINGLE_LINE_HEIGHT,
} from "./typography";

describe("任务栏歌词排版计算", () => {
  it("双行模式收紧行高至 1.2~1.25 区间", () => {
    expect(DOUBLE_LINE_HEIGHT).toBeGreaterThanOrEqual(1.2);
    expect(DOUBLE_LINE_HEIGHT).toBeLessThanOrEqual(1.25);
  });

  it.each([40, 48])("双行模式在 %ipx 任务栏高度下 16~20px 字号不被上下裁切", (layoutHeight) => {
    for (const fontSize of [16, 17, 18, 19, 20]) {
      const result = computeTaskbarLyricTypography({
        layoutHeight,
        fontSize,
        doubleLine: true,
      });

      expect(result.lineHeight).toBe(DOUBLE_LINE_HEIGHT);
      expect(result.verticalInset).toBeGreaterThanOrEqual(1);
      expect(result.fontSize).toBeGreaterThan(0);
      expect(result.fontSize).toBeLessThanOrEqual(fontSize);
      expect(result.secondaryFontSize).toBeCloseTo(result.fontSize * SECONDARY_FONT_SCALE, 5);
      expect(result.totalHeight).toBeLessThanOrEqual(result.availableHeight);
      expect(result.totalHeight + result.verticalInset * 2).toBeLessThanOrEqual(layoutHeight);
    }
  });

  it("48px 任务栏下双行可完整支持 20px 上限字号，40px 下合理释放字号上限", () => {
    const win11 = computeTaskbarLyricTypography({
      layoutHeight: 48,
      fontSize: 20,
      doubleLine: true,
    });
    expect(win11.fontSize).toBe(20);
    expect(win11.verticalInset).toBeGreaterThanOrEqual(1);

    const win10At17 = computeTaskbarLyricTypography({
      layoutHeight: 40,
      fontSize: 17,
      doubleLine: true,
    });
    expect(win10At17.fontSize).toBe(17);

    const win10At20 = computeTaskbarLyricTypography({
      layoutHeight: 40,
      fontSize: 20,
      doubleLine: true,
    });
    expect(win10At20.fontSize).toBeGreaterThan(17);
    expect(win10At20.fontSize).toBeLessThan(20);
    expect(win10At20.totalHeight).toBeLessThanOrEqual(win10At20.availableHeight);
  });

  it("单行模式保持原有行高与正常缩放", () => {
    const result = computeTaskbarLyricTypography({
      layoutHeight: 40,
      fontSize: 20,
      doubleLine: false,
    });

    expect(result.lineHeight).toBe(SINGLE_LINE_HEIGHT);
    expect(result.fontSize).toBe(20);
    expect(result.verticalInset).toBe(4);
    expect(result.totalHeight).toBeLessThanOrEqual(result.availableHeight);
  });

  it("极小高度与非法输入边界不会产生负值或越界", () => {
    for (const layoutHeight of [24, 16, 8, 3]) {
      const result = computeTaskbarLyricTypography({
        layoutHeight,
        fontSize: 20,
        doubleLine: true,
      });

      expect(result.fontSize).toBeGreaterThanOrEqual(0);
      expect(result.verticalInset).toBeGreaterThanOrEqual(0);
      expect(result.availableHeight).toBeGreaterThanOrEqual(0);
      expect(result.totalHeight).toBeLessThanOrEqual(result.availableHeight);
      expect(result.totalHeight + result.verticalInset * 2).toBeLessThanOrEqual(layoutHeight);
    }

    for (const invalid of [
      { layoutHeight: 0, fontSize: 14, doubleLine: true },
      { layoutHeight: -10, fontSize: 14, doubleLine: true },
      { layoutHeight: Number.NaN, fontSize: 14, doubleLine: true },
      { layoutHeight: 40, fontSize: 0, doubleLine: true },
    ]) {
      const result = computeTaskbarLyricTypography(invalid);
      expect(result.fontSize).toBe(0);
      expect(result.verticalInset).toBe(0);
      expect(result.availableHeight).toBe(0);
      expect(result.totalHeight).toBe(0);
    }
  });
});
