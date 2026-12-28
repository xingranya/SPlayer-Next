/** 模糊匹配得分结果 */
export interface MatchScore {
  matched: boolean;
  /** 分数越高越靠前：精确(100) > 前缀(80) > 子串(60) > 拼音首字母前缀(45) > 拼音首字母子串(30) > 子序列模糊(15) */
  score: number;
}

const CHAR_INITIAL_CACHE_LIMIT = 4096;

/** 单字首字母候选缓存（上限 4096，超限时按 FIFO 淘汰） */
const charInitialCache = new Map<string, string>();

/** 23 组汉语拼音首字母边界字（按 ICU 汉语拼音排序升序排列） */
const PINYIN_BOUNDARIES: readonly [string, string][] = [
  ["a", "吖"],
  ["b", "八"],
  ["c", "擦"],
  ["d", "哒"],
  ["e", "鹅"],
  ["f", "发"],
  ["g", "旮"],
  ["h", "哈"],
  ["j", "讥"],
  ["k", "咔"],
  ["l", "垃"],
  ["m", "妈"],
  ["n", "拿"],
  ["o", "噢"],
  ["p", "趴"],
  ["q", "七"],
  ["r", "然"],
  ["s", "仨"],
  ["t", "他"],
  ["w", "挖"],
  ["x", "夕"],
  ["y", "丫"],
  ["z", "匝"],
];

/** 常见多音字首字母集合（首位为常用主读音首字母） */
const POLYPHONE_INITIALS: Readonly<Record<string, string>> = {
  乐: "yl",
  重: "cz",
  调: "td",
  长: "cz",
  行: "xh",
  传: "cz",
  藏: "cz",
  单: "ds",
  数: "s",
  会: "hk",
  参: "cs",
  校: "xj",
  角: "jx",
  降: "jx",
  省: "sx",
  弹: "td",
  觉: "jx",
  给: "gj",
  解: "jx",
  盛: "sc",
  识: "sz",
  提: "td",
  系: "xj",
  朝: "cz",
  秘: "mb",
  区: "qo",
  查: "cz",
  奇: "qj",
  泊: "bp",
  还: "hx",
  和: "h",
  差: "c",
  着: "zc",
};

const createPinyinComparator = (): ((a: string, b: string) => number) => {
  try {
    const collator = new Intl.Collator("zh-Hans-CN-u-co-pinyin", { sensitivity: "base" });
    return (a, b) => collator.compare(a, b);
  } catch {
    return (a, b) => a.localeCompare(b, "zh-CN", { sensitivity: "base" });
  }
};

const comparePinyin = createPinyinComparator();

const HANZI_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]/;
const ASCII_ALNUM_PATTERN = /[a-z0-9]/i;

/**
 * 通过边界字二分比较获取单个汉字的拼音首字母
 * @param ch - 单个汉字
 * @returns 小写首字母，无法识别时返回空串
 */
const resolveCollatorInitial = (ch: string): string => {
  let low = 0;
  let high = PINYIN_BOUNDARIES.length - 1;
  let matched = "";
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [initial, boundary] = PINYIN_BOUNDARIES[mid];
    if (comparePinyin(ch, boundary) >= 0) {
      matched = initial;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return matched;
};

/**
 * 写入单字缓存并执行定长 FIFO 淘汰
 * @param ch - 字符键
 * @param initials - 候选首字母串
 */
const setCachedInitial = (ch: string, initials: string): void => {
  if (charInitialCache.size >= CHAR_INITIAL_CACHE_LIMIT) {
    const oldest = charInitialCache.keys().next().value;
    if (oldest !== undefined) charInitialCache.delete(oldest);
  }
  charInitialCache.set(ch, initials);
};

/**
 * 获取单个字符的候选首字母串（包含多音字可能）
 * @param ch - 单个字符
 * @returns 候选小写首字母串；非字母数字与非汉字返回空串
 */
const getCharInitialChoices = (ch: string): string => {
  if (ASCII_ALNUM_PATTERN.test(ch)) return ch.toLowerCase();
  if (!HANZI_PATTERN.test(ch)) return "";

  const cached = charInitialCache.get(ch);
  if (cached !== undefined) return cached;

  const poly = POLYPHONE_INITIALS[ch];
  const base = resolveCollatorInitial(ch);
  let combined = poly ?? base;
  if (poly && base && !poly.includes(base)) {
    combined = `${poly}${base}`;
  }
  setCachedInitial(ch, combined);
  return combined;
};

/**
 * 提取文本的拼音首字母序列（非汉字字母数字原样保留小写）
 * @param text - 待提取文本
 * @returns 拼音首字母序列
 */
export const toPinyinInitials = (text: string): string => {
  if (!text) return "";
  let out = "";
  for (const ch of text) {
    const choices = getCharInitialChoices(ch);
    if (choices) out += choices[0];
  }
  return out;
};

/**
 * 在单个目标的候选首字母序列上匹配查询串
 * @param query - 已规整的小写字母数字查询串
 * @param target - 原始目标文本
 * @returns 命中分数，未命中为 0
 */
const scorePinyinInitials = (query: string, target: string): number => {
  const choices: string[] = [];
  for (const ch of target) {
    const c = getCharInitialChoices(ch);
    if (c) choices.push(c);
  }
  const qLen = query.length;
  const tLen = choices.length;
  if (qLen === 0 || tLen < qLen) return 0;

  let isPrefix = true;
  for (let i = 0; i < qLen; i++) {
    if (!choices[i].includes(query[i])) {
      isPrefix = false;
      break;
    }
  }
  if (isPrefix) return 45;

  for (let start = 1; start <= tLen - qLen; start++) {
    let matched = true;
    for (let j = 0; j < qLen; j++) {
      if (!choices[start + j].includes(query[j])) {
        matched = false;
        break;
      }
    }
    if (matched) return 30;
  }

  let qi = 0;
  for (let i = 0; i < tLen && qi < qLen; i++) {
    if (choices[i].includes(query[qi])) qi++;
  }
  return qi === qLen ? 15 : 0;
};

/**
 * 对单个目标文本或候选字段列表打分；空查询返回 `{ matched: true, score: 0 }`
 * @param query - 搜索关键词
 * @param targets - 候选文本字段列表
 * @returns 最佳匹配结果与分数
 */
export const matchCommandText = (
  query: string,
  targets: readonly (string | undefined)[],
): MatchScore => {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return { matched: true, score: 0 };

  let bestScore = 0;
  const validTargets: string[] = [];

  for (const raw of targets) {
    if (!raw) continue;
    const text = raw.trim();
    if (!text) continue;
    validTargets.push(text);

    const lower = text.toLowerCase();
    if (lower === trimmed) return { matched: true, score: 100 };
    if (lower.startsWith(trimmed)) {
      if (bestScore < 80) bestScore = 80;
    } else if (lower.includes(trimmed)) {
      if (bestScore < 60) bestScore = 60;
    }
  }

  if (bestScore > 0) return { matched: true, score: bestScore };
  if (validTargets.length === 0) return { matched: false, score: 0 };

  const compactQuery = trimmed.replace(/[\s\-_./·]+/g, "");
  if (!compactQuery || !/^[a-z0-9]+$/.test(compactQuery)) {
    return { matched: false, score: 0 };
  }

  for (const target of validTargets) {
    const score = scorePinyinInitials(compactQuery, target);
    if (score > bestScore) {
      bestScore = score;
      if (bestScore === 45) break;
    }
  }

  return bestScore > 0 ? { matched: true, score: bestScore } : { matched: false, score: 0 };
};
