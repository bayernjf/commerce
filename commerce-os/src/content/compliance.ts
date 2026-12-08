/**
 * Copy compliance precheck (G8, agent-world `platforms.ts` `checkCompliance`).
 *
 * Layer note, because this is the whole reason the migration is only partial:
 * loom's seven guards are a *whitelist issuance* gate over material
 * combinations (space × platform × slot × purpose × country). This module is
 * a *copy-level* check over one finished text: banned words, length ceilings,
 * hashtag rules. They answer different questions, so porting this does not
 * duplicate loom — it gives commerce-os the ability to ask "will this copy clear
 * the platform's format rules" before the text ever reaches the channel.
 *
 * Pure and deterministic. No model call, no I/O.
 */
export type PlatformId = 'douyin' | 'xiaohongshu' | 'wechat' | 'custom';

export interface PlatformSpec {
  id: PlatformId;
  label: string;
  /** Character ceiling for the title. */
  titleMax: number;
  /** Character ceiling for the body. */
  bodyMax: number;
  hashtagMax: number;
  /** When true, a body with no hashtag is a violation. */
  hashtagRequired: boolean;
  /** Platform-specific banned words, on top of the advertising-law baseline. */
  bannedWords: readonly string[];
}

/**
 * Platform publishing specs. Ported from agent-world's `PLATFORM_PROFILES`
 * for the four platforms this project actually publishes to; anything else
 * falls back to `custom`, which is deliberately permissive.
 */
export const PLATFORM_SPECS: Record<PlatformId, PlatformSpec> = {
  douyin: {
    id: 'douyin',
    label: '抖音',
    titleMax: 55,
    bodyMax: 500,
    hashtagMax: 8,
    hashtagRequired: true,
    bannedWords: ['微信', '引流'],
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书',
    titleMax: 20,
    bodyMax: 1000,
    hashtagMax: 10,
    hashtagRequired: true,
    bannedWords: ['微信', '加V', '私聊'],
  },
  wechat: {
    id: 'wechat',
    label: '微信公众号',
    titleMax: 64,
    bodyMax: 2000,
    hashtagMax: 0,
    hashtagRequired: false,
    bannedWords: [],
  },
  custom: {
    id: 'custom',
    label: '自定义',
    titleMax: 100,
    bodyMax: 5000,
    hashtagMax: 20,
    hashtagRequired: false,
    bannedWords: [],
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

export type ComplianceViolationType = 'banned' | 'length' | 'hashtag';

export interface ComplianceViolation {
  type: ComplianceViolationType;
  /** Short rule name shown to a human, e.g. 「标题超长」. */
  rule: string;
  field?: 'title' | 'body';
  /** The offending term, for banned-word hits. */
  match?: string;
  /** [start, end) offsets in the field the match was found in. */
  span?: [number, number];
  suggest: string;
}

export interface ComplianceResult {
  platform: PlatformId;
  passed: boolean;
  violations: ComplianceViolation[];
}

export interface ComplianceInput {
  platform?: PlatformId;
  title?: string;
  body: string;
  /** Caller-supplied terms; merged with the baseline and the platform list. */
  extraBanned?: readonly string[];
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
  const words = mergeWords([AD_LAW_BANNED_WORDS, spec.bannedWords, input.extraBanned ?? []]);
  const violations: ComplianceViolation[] = [];

  // 1) Banned words: body first, then title, so a term present in both reports
  //    the body hit before the title hit.
  for (const word of words) {
    let idx = body.indexOf(word);
    while (idx !== -1) {
      violations.push({
        type: 'banned',
        rule: isAdLawTerm(word) ? '广告法极限词' : '平台违禁词',
        field: 'body',
        match: word,
        span: [idx, idx + word.length],
        suggest: `删除或替换「${word}」`,
      });
      idx = body.indexOf(word, idx + word.length);
    }
  }
  for (const word of words) {
    const idx = title.indexOf(word);
    if (idx !== -1) {
      violations.push({
        type: 'banned',
        rule: isAdLawTerm(word) ? '广告法极限词' : '平台违禁词',
        field: 'title',
        match: word,
        span: [idx, idx + word.length],
        suggest: `删除或替换「${word}」`,
      });
    }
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

  // 3) Hashtags. A required tag that is missing is a violation; too many tags
  //    is one too. A platform that allows zero tags (wechat) never complains.
  const hashtagCount = (body.match(/#[^#\s]+/g) ?? []).length;
  if (spec.hashtagRequired && hashtagCount === 0) {
    violations.push({
      type: 'hashtag',
      rule: '缺少话题标签',
      field: 'body',
      suggest: `需至少 1 个话题标签（上限 ${spec.hashtagMax} 个）`,
    });
  } else if (spec.hashtagMax > 0 && hashtagCount > spec.hashtagMax) {
    violations.push({
      type: 'hashtag',
      rule: '话题标签超量',
      field: 'body',
      suggest: `话题标签上限 ${spec.hashtagMax} 个，当前 ${hashtagCount} 个`,
    });
  }

  return { platform: spec.id, passed: violations.length === 0, violations };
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
  if (lower.includes('wechat') || lower.includes('weixin') || lower.includes('公众号')) return 'wechat';
  return 'custom';
}

function isAdLawTerm(word: string): boolean {
  return AD_LAW_BANNED_WORDS.includes(word);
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
