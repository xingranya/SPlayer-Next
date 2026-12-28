import { describe, expect, it, vi } from "vitest";
import { matchCommandText, toPinyinInitials } from "./pinyinMatch";

describe("pinyinMatch", () => {
  it("支持英文大小写不敏感匹配与中文子串匹配，并按精确 > 前缀 > 子串排序", () => {
    const exact = matchCommandText("Dark", ["dark"]);
    const prefix = matchCommandText("Dark", ["Dark Mode"]);
    const substring = matchCommandText("Dark", ["Switch Dark Mode"]);

    expect(exact).toEqual({ matched: true, score: 100 });
    expect(prefix).toEqual({ matched: true, score: 80 });
    expect(substring).toEqual({ matched: true, score: 60 });
    expect(exact.score).toBeGreaterThan(prefix.score);
    expect(prefix.score).toBeGreaterThan(substring.score);

    const zhExact = matchCommandText("深色模式", ["深色模式"]);
    const zhPrefix = matchCommandText("深色", ["深色模式"]);
    const zhSub = matchCommandText("模式", ["深色模式"]);
    expect(zhExact.score).toBe(100);
    expect(zhPrefix.score).toBe(80);
    expect(zhSub.score).toBe(60);
  });

  it("小写子串命中时直接短路返回，不触发拼音边界计算", () => {
    const compareGetterSpy = vi.spyOn(Intl.Collator.prototype, "compare", "get");
    const result = matchCommandText("测试", ["测试短路文本"]);
    expect(result).toEqual({ matched: true, score: 80 });
    expect(compareGetterSpy).not.toHaveBeenCalled();
  });

  it("支持汉语拼音首字母序列与常见多音字匹配", () => {
    expect(toPinyinInitials("我喜欢的音乐")).toBe("wxhdyy");
    expect(toPinyinInitials("Deep Dark 2026")).toBe("deepdark2026");

    expect(matchCommandText("wxh", ["我喜欢的音乐"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("ss", ["深色模式"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("gd", ["歌单"])).toEqual({ matched: true, score: 45 });

    // 多音字：乐 (y / l)、重 (c / z)、调 (t / d)
    expect(matchCommandText("yy", ["音乐"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("yq", ["乐器"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("kl", ["快乐"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("cd", ["重调"])).toEqual({ matched: true, score: 45 });
    expect(matchCommandText("zt", ["重调"])).toEqual({ matched: true, score: 45 });

    // 首字母子串与子序列模糊打分
    expect(matchCommandText("yy", ["我喜欢的音乐"])).toEqual({ matched: true, score: 30 });
    expect(matchCommandText("wxy", ["我喜欢的音乐"])).toEqual({ matched: true, score: 15 });
  });

  it("正确处理空查询、空/undefined 字段，并在超过 4096 字符缓存上限时平稳淘汰", () => {
    expect(matchCommandText("", ["歌单"])).toEqual({ matched: true, score: 0 });
    expect(matchCommandText("   ", [undefined, ""])).toEqual({ matched: true, score: 0 });
    expect(matchCommandText("gd", [undefined, "", "  "])).toEqual({ matched: false, score: 0 });
    expect(matchCommandText("不存在", ["歌单"])).toEqual({ matched: false, score: 0 });
    expect(toPinyinInitials("")).toBe("");

    // 输入超过 4096 个不同汉字以触发 FIFO 缓存淘汰，不应抛错且后续匹配保持正常
    let batch = "";
    for (let i = 0; i < 4500; i++) {
      batch += String.fromCharCode(0x4e00 + i);
    }
    expect(() => toPinyinInitials(batch)).not.toThrow();
    expect(toPinyinInitials(batch).length).toBe(4500);
    expect(matchCommandText("wxh", ["我喜欢的音乐"])).toEqual({ matched: true, score: 45 });
  });
});
