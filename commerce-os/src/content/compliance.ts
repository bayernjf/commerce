/**
 * Copy compliance precheck (G8, agent-world `platforms.ts` `checkCompliance`).
 *
 * Layer note, because this is the whole reason the migration is only partial:
 * loom's seven guards are a *whitelist issuance* gate over material
 * combinations (space × platform × slot × purpose × country). This module is
 * a *copy-level* check over one finished text: banned words, length ceilings,
 * hashtag rules, plus an optional auto-fix pass. They answer different
 * questions, so porting this does not duplicate loom — it gives commerce-os
 * the ability to ask "will this copy clear the platform's format rules" before
 * the text ever reaches the channel.
 *
 * Pure and deterministic. No model call, no I/O.
 *
 * Parity note: the seven platform profiles, the 38-term advertising-law
 * baseline, the per-term replacement map and the in-place auto-fix algorithm
 * are carried over from the archived original. Two deliberate differences,
 * both recorded in the acceptance report:
 * - `platform` stays on the result (the original did not echo which profile
 *   was applied), and `platformForChannel` maps commerce channel ids onto it;
 * - the violation `rule` is decided by membership in the advertising-law
 *   baseline rather than by presence in the replacement map, so a baseline
 *   term without a canned replacement (e.g. 「极品」) is still labelled 广告法
 *   极限词 instead of 平台违禁词.
 */
export type PlatformId =
  | 'taobao'
  | 'xiaohongshu'
  | 'douyin'
  | 'wechat'
  | 'bilibili'
  | 'zhihu'
  | 'custom';

export interface PlatformSpec {
  id: PlatformId;
  label: string;
  /** Character ceiling for the title. */
  titleMax: number;
  /** Character ceiling for the body. */
  bodyMax: number;
  /** Hashtag rule: prefix and cap. A cap of 0 means the platform takes none. */
  hashtag: { prefix: string; max: number };
  /** Recommended main-image ratios, kept for the artifact consumers. */
  imageRatios: readonly string[];
  /** Platform-specific banned words, on top of the advertising-law baseline. */
  bannedWords: readonly string[];
  /** Required elements, e.g. 「话题标签」/「商品主图」. */
  required: readonly string[];
}

/**
 * Platform publishing specs. Ported term-for-term from agent-world's
 * `PLATFORM_PROFILES`; the first six are the profiles the original shipped,
 * `custom` is the permissive fallback.
 */
export const PLATFORM_SPECS: Record<PlatformId, PlatformSpec> = {
  taobao: {
    id: 'taobao',
    label: '淘宝',
    titleMax: 60,
    bodyMax: 2000,
    hashtag: { prefix: '', max: 0 },
    imageRatios: ['1:1', '3:4'],
    bannedWords: ['包邮', '正品保证'],
    required: ['商品主图'],
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书',
    titleMax: 20,
    bodyMax: 1000,
    hashtag: { prefix: '#', max: 10 },
    imageRatios: ['3:4', '1:1'],
    bannedWords: ['微信', '加V', '私聊'],
    required: ['话题标签'],
  },
  douyin: {
    id: 'douyin',
    label: '抖音',
    titleMax: 55,
    bodyMax: 500,
    hashtag: { prefix: '#', max: 8 },
    imageRatios: ['9:16'],
    bannedWords: ['微信', '引流'],
    required: ['话题标签'],
  },
  wechat: {
    id: 'wechat',
    label: '微信公众号',
    titleMax: 64,
    bodyMax: 2000,
    hashtag: { prefix: '#', max: 0 },
    imageRatios: ['16:9', '1:1'],
    bannedWords: [],
    required: [],
  },
  bilibili: {
    id: 'bilibili',
    label: 'B站',
    titleMax: 80,
    bodyMax: 2000,
    hashtag: { prefix: '#', max: 10 },
    imageRatios: ['16:9', '1:1'],
    bannedWords: [],
    required: [],
  },
  zhihu: {
    id: 'zhihu',
    label: '知乎',
    titleMax: 100,
    bodyMax: 5000,
    hashtag: { prefix: '#', max: 10 },
    imageRatios: ['16:9', '4:3', '1:1'],
    bannedWords: [],
    required: [],
  },
  custom: {
    id: 'custom',
    label: '自定义',
    titleMax: 100,
    bodyMax: 5000,
    hashtag: { prefix: '#', max: 20 },
    imageRatios: ['1:1', '3:4', '4:3', '16:9', '9:16'],
    bannedWords: [],
    required: [],
  },
};

/**
 * Advertising-law superlatives and common banned claims — a national-level
 * public baseline, not a private blocklist.
 *
 * Source: 《中华人民共和国广告法》第九条 and publicly reported enforcement
 * cases. Snapshot as of 2026-09-03 (agent-world baseline), carried over verbatim
 * so the two products agree on the same 38 terms. Callers can add their own
 * terms through `extraBanned`; the brand library's `banned_word` assets are
 * the intended source for those.
 */
export const AD_LAW_BANNED_WORDS: readonly string[] = [
  '国家级',
  '世界级',
  '最高级',
  '最佳',
  '最好',
  '最优',
  '最先进',
  '最优秀',
  '最低价',
  '最便宜',
  '第一',
  '第一品牌',
  '顶级',
  '极品',
  '顶尖',
  '绝对',
  '独家',
  '绝无仅有',
  '前所未有',
  '万能',
  '永久',
  '特效',
  '根治',
  '治愈',
  '无毒',
  '无害',
  '无副作用',
  '100%',
  '百分百',
  '零风险',
  '保证',
  '权威',
  '销量第一',
  '销量冠军',
  '全网最低',
  '史上最低',
  '驰名商标',
  '中国名牌',
];

/**
 * Term → suggested replacement, used by `autoFix`. Terms absent here (「极品」)
 * fall back to `（已删除）` in the fixed text and to a descriptive `suggest`.
 */
const BANNED_SUGGEST: Record<string, string> = {
  国家级: '领先',
  世界级: '领先',
  最高级: '高端',
  最佳: '优秀',
  最好: '优秀',
  最优: '优秀',
  最先进: '先进',
  最优秀: '优秀',
  最低价: '实惠',
  最便宜: '实惠',
  第一: '领先',
  第一品牌: '知名品牌',
  顶级: '高端',
  极品: '精品',
  顶尖: '出色',
  绝对: '相对',
  独家: '独家（如需使用请核实资质）',
  绝无仅有: '少见',
  前所未有: '少见',
  万能: '全面',
  永久: '长期',
  特效: '有效',
  根治: '改善',
  治愈: '改善',
  无毒: '安全',
  无害: '安全',
  无副作用: '温和',
  '100%': '接近满分',
  百分百: '接近满分',
  零风险: '低风险',
  保证: '承诺',
  权威: '专业',
  销量第一: '销量领先',
  销量冠军: '销量领先',
  全网最低: '全网优惠',
  史上最低: '历史低价',
  驰名商标: '知名品牌',
  中国名牌: '知名品牌',
};

/**
 * `ratio` is declared because the original kept the type for when main-image
 * metadata becomes available to the check. Today no violation of this type is
 * produced: the check only sees text.
 */
export type ComplianceViolationType = 'banned' | 'length' | 'hashtag' | 'ratio';

export interface ComplianceViolation {
  type: ComplianceViolationType;
  /** Short rule name shown to a human, e.g. 「标题超长」. */
  rule: string;
  /** Which field the hit is in. Spans are only valid for that field. */
  field?: 'title' | 'body';
  /** The offending term, for banned-word hits. */
  match?: string;
  /** [start, end) offsets in the field the match was found in. */
  span?: [number, number];
  suggest: string;
}

export interface ComplianceMetrics {
  titleLength: number;
  titleMax: number;
  bodyLength: number;
  bodyMax: number;
  hashtagCount: number;
  hashtagMax: number;
}

export interface ComplianceResult {
  /** Which profile was applied. Identification the original did not echo. */
  platform: PlatformId;
  passed: boolean;
  violations: ComplianceViolation[];
  original: string;
  /** Auto-fixed body; equals `original` when nothing was rewritten. */
  sanitized: string;
  metrics: ComplianceMetrics;
}

export interface ComplianceInput {
  platform?: PlatformId;
  title?: string;
  body: string;
  /**
   * Caller-supplied terms. A string is split on newlines, commas, Chinese
   * commas, enumeration commas, semicolons and whitespace (the original's
   * shape); an array is taken verbatim. Both merge with the baseline and the
   * platform list.
   */
  extraBanned?: string | readonly string[];
  /**
   * Rewrite banned words in the body. On by default, matching the original: a
   * precheck that detects but never fixes leaves the caller with the same
   * problem it just found.
   */
  autoFix?: boolean;
}

/**
 * Deterministic precheck. Mirrors agent-world's rule order — body banned words,
 * then title banned words, then length ceilings, then hashtags — so the same
 * copy produces the same ordered violation list in both products.
 */
export function checkCopy(input: ComplianceInput): ComplianceResult {
  const platform = input.platform ?? 'custom';
  const spec = PLATFORM_SPECS[platform] ?? PLATFORM_SPECS.custom;
  const body = input.body ?? '';
  const title = input.title ?? '';
  const words = mergeWords([
    AD_LAW_BANNED_WORDS,
    spec.bannedWords,
    splitExtraBanned(input.extraBanned),
  ]);
  const violations: ComplianceViolation[] = [];

  // 1) Banned words: body first, then title, so a term present in both reports
  //    the body hit before the title hit.
  for (const word of words) {
    let idx = body.indexOf(word);
    while (idx !== -1) {
      violations.push(bannedViolation(word, idx, 'body'));
      idx = body.indexOf(word, idx + word.length);
    }
  }
  for (const word of words) {
    const idx = title.indexOf(word);
    if (idx !== -1) violations.push(bannedViolation(word, idx, 'title'));
  }

  // 2) Length ceilings.
  if (title.length > spec.titleMax) {
    violations.push({
      type: 'length',
      rule: '标题超长',
      field: 'title',
      suggest: `标题需 ≤ ${spec.titleMax} 字，当前 ${title.length} 字`,
    });
  }
  if (body.length > spec.bodyMax) {
    violations.push({
      type: 'length',
      rule: '正文超长',
      field: 'body',
      suggest: `正文需 ≤ ${spec.bodyMax} 字，当前 ${body.length} 字`,
    });
  }

  // 3) Hashtags. The original's shape: a missing required tag is a violation
  //    only where the platform both takes tags and requires them; a count over
  //    the cap is a violation even when the cap is 0 (wechat takes none).
  const hashtagCount = (body.match(/#[^#\s]+/g) ?? []).length;
  if (spec.hashtag.max > 0 && spec.required.includes('话题标签') && hashtagCount === 0) {
    violations.push({
      type: 'hashtag',
      rule: '缺少话题标签',
      field: 'body',
      suggest: `需至少 1 个 ${spec.hashtag.prefix} 话题标签（上限 ${spec.hashtag.max} 个）`,
    });
  } else if (hashtagCount > spec.hashtag.max) {
    violations.push({
      type: 'hashtag',
      rule: '话题标签超量',
      field: 'body',
      suggest: `话题标签上限 ${spec.hashtag.max} 个，当前 ${hashtagCount} 个`,
    });
  }

  const passed = violations.length === 0;
  const sanitized = input.autoFix === false || passed ? body : autoFixBody(body, violations);

  return {
    platform: spec.id,
    passed,
    violations,
    original: body,
    sanitized,
    metrics: {
      titleLength: title.length,
      titleMax: spec.titleMax,
      bodyLength: body.length,
      bodyMax: spec.bodyMax,
      hashtagCount,
      hashtagMax: spec.hashtag.max,
    },
  };
}

/** The output artifact shape a downstream node consumes. */
export function complianceArtifact(result: ComplianceResult): {
  passed: boolean;
  violations: ComplianceViolation[];
  original: string;
  sanitized: string;
} {
  return {
    passed: result.passed,
    violations: result.violations,
    original: result.original,
    sanitized: result.sanitized,
  };
}

/**
 * Map a commerce channel id to the platform whose specs apply. Channels are
 * named like `sandbox-douyin`, so matching is substring-based and conservative:
 * an unrecognised channel gets `custom` rather than a wrong strict spec.
 */
export function platformForChannel(channel: string): PlatformId {
  const lower = channel.toLowerCase();
  if (lower.includes('douyin') || lower.includes('抖音')) return 'douyin';
  if (lower.includes('xiaohongshu') || lower.includes('redbook') || lower.includes('小红书')) {
    return 'xiaohongshu';
  }
  if (lower.includes('wechat') || lower.includes('weixin') || lower.includes('公众号')) {
    return 'wechat';
  }
  if (lower.includes('taobao') || lower.includes('淘宝')) return 'taobao';
  if (lower.includes('bilibili') || lower.includes('b站')) return 'bilibili';
  if (lower.includes('zhihu') || lower.includes('知乎')) return 'zhihu';
  return 'custom';
}

function bannedViolation(word: string, idx: number, field: 'title' | 'body'): ComplianceViolation {
  return {
    type: 'banned',
    rule: isAdLawTerm(word) ? '广告法极限词' : '平台违禁词',
    field,
    match: word,
    span: [idx, idx + word.length],
    suggest: BANNED_SUGGEST[word] ?? `删除或替换「${word}」`,
  };
}

/**
 * Rewrite banned hits in place.
 *
 * Every span is anchored to the original string and the new string is built in
 * one pass. The original shipped a bug fix for exactly this: rewriting onto an
 * accumulating string shifts offsets, so a later span cuts into text an earlier
 * replacement already produced (with nested hits like 「最好」+「最」 it produced
 * 「（已删除）秀的」). The sort puts the earlier hit first and, at equal start, the
 * longer term first, so 「最好」 wins over 「最」.
 *
 * Title spans live in a different coordinate space and are never applied here.
 */
function autoFixBody(body: string, violations: ComplianceViolation[]): string {
  const hits = violations
    .filter((v) => v.type === 'banned' && v.span !== undefined && v.match !== undefined)
    .filter((v) => v.field !== 'title')
    .sort((a, b) => {
      const sa = a.span as [number, number];
      const sb = b.span as [number, number];
      return sa[0] - sb[0] || sb[1] - sb[0] - (sa[1] - sa[0]);
    });
  const parts: string[] = [];
  let cursor = 0;
  for (const v of hits) {
    const [s, e] = v.span as [number, number];
    // Overlaps the previous rewrite: the same-start longer term already won.
    if (s < cursor) continue;
    parts.push(body.slice(cursor, s), BANNED_SUGGEST[v.match as string] ?? '（已删除）');
    cursor = e;
  }
  parts.push(body.slice(cursor));
  return parts.join('');
}

function isAdLawTerm(word: string): boolean {
  return AD_LAW_BANNED_WORDS.includes(word);
}

function splitExtraBanned(extra: string | readonly string[] | undefined): readonly string[] {
  if (extra === undefined) return [];
  if (typeof extra !== 'string') return extra;
  return extra.split(/[\n,，、;；\s]+/).map((s) => s.trim()).filter((s) => s.length > 0);
}

function mergeWords(lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const word = typeof raw === 'string' ? raw.trim() : '';
      if (word === '' || seen.has(word)) continue;
      seen.add(word);
      out.push(word);
    }
  }
  return out;
}
