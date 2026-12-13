import type { KnowledgeChunk, ShowcaseItem } from '../types/presenter';

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

const PERSIAN_STOP_WORDS = new Set([
  'در', 'به', 'از', 'که', 'می', 'این', 'را', 'با', 'برای', 'آن', 'یک', 'و', 'یا',
  'تا', 'بر', 'هم', 'است', 'بود', 'شد', 'شود', 'کند', 'های', 'ها', 'خود', 'اما',
  'اگر', 'نیز', 'پس', 'هر', 'چه', 'چون', 'روی', 'توی', 'دارد', 'دارند', 'باید',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
]);

/** Convert Arabic letter variants to standard Persian Unicode and clean spacing. */
export function normalizePersianText(input: string): string {
  return String(input || '')
    .replace(/\u064A/g, '\u06CC')
    .replace(/\u0649/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/\u06C0/g, '\u0647')
    .replace(/\u0629/g, '\u0647')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Format ASCII digits as refined Persian numerals (e.g., 1 -> ۱). */
export function toPersianDigits(value: number | string): string {
  return String(value).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

/** Strip Markdown, bullet prefixes, URLs, and emojis so TTS never speaks raw symbols. */
export function sanitizeForTTS(text: string): string {
  return normalizePersianText(text)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_~#>]+/g, '')
    .replace(/^\s*[-•●▪▫]\s+/gm, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '')
    .replace(/\s+([.؟!؛،])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Tokenize normalized Persian/English query text for fast RAG matching. */
export function tokenizeQuery(text: string): string[] {
  const normalized = normalizePersianText(text).toLowerCase();
  const matches = normalized.match(/[\u0600-\u06FFa-z0-9\u200C]+/g) || [];
  const set = new Set<string>();
  for (const raw of matches) {
    const token = raw.replace(/^\u200C+|\u200C+$/g, '');
    if (token.length >= 2 && !PERSIAN_STOP_WORDS.has(token)) {
      set.add(token);
    }
  }
  return Array.from(set);
}

/** Score and retrieve top-K relevant knowledge chunks for RAG context. */
export function retrieveKnowledgeChunks(
  chunks: KnowledgeChunk[],
  message: string,
  activeItemTitle?: string,
  topK = 5,
): KnowledgeChunk[] {
  if (!chunks.length) return [];

  const normalizedQuery = normalizePersianText(message).toLowerCase();
  const queryTokens = tokenizeQuery(message);
  const itemTokens = activeItemTitle ? tokenizeQuery(activeItemTitle) : [];

  const scored: Array<{ chunk: KnowledgeChunk; score: number }> = [];

  for (const chunk of chunks) {
    const normalizedText = normalizePersianText(`${chunk.title} ${chunk.text}`).toLowerCase();
    const tokenSet = new Set(chunk.tokens.map((t) => normalizePersianText(t).toLowerCase()));
    let score = 0;

    if (normalizedQuery.length >= 4 && normalizedText.includes(normalizedQuery)) {
      score += 8;
    }

    for (const qt of queryTokens) {
      if (tokenSet.has(qt)) {
        score += 2.5;
      } else if (normalizedText.includes(qt)) {
        score += 1.25;
      }
    }

    if (activeItemTitle) {
      const normalizedItem = normalizePersianText(activeItemTitle).toLowerCase();
      if (normalizedItem.length >= 3 && normalizedText.includes(normalizedItem)) {
        score += 3;
      } else {
        for (const it of itemTokens) {
          if (tokenSet.has(it)) {
            score += 1.0;
          }
        }
      }
    }

    if (score > 0) {
      scored.push({ chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((entry) => entry.chunk);
}

/** Split Persian speech into natural sentence chunks while merging very short clauses. */
export function splitPersianSentences(text: string, minLength = 16): string[] {
  const clean = sanitizeForTTS(text);
  if (!clean) return [];

  const rawParts = clean
    .split(/(?<=[.؟!؛\n])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (rawParts.length <= 1) return rawParts;

  const merged: string[] = [];
  for (const part of rawParts) {
    if (merged.length > 0 && merged[merged.length - 1].length < minLength) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`.trim();
    } else if (merged.length > 0 && part.length < minLength) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`.trim();
    } else {
      merged.push(part);
    }
  }

  return merged;
}

/** Estimate natural bilabial closure pulse (0..1) at normalized progress (0..1) through Persian text. */
export function estimateBilabialClosure(sentence: string, progress01: number): number {
  if (!sentence || progress01 <= 0 || progress01 >= 1) return 0;
  const clean = normalizePersianText(sentence).replace(/\s+/g, ' ');
  if (clean.length === 0) return 0;

  const charIndex = Math.min(clean.length - 1, Math.floor(progress01 * clean.length));
  const windowStart = Math.max(0, charIndex - 1);
  const windowEnd = Math.min(clean.length - 1, charIndex + 1);

  for (let i = windowStart; i <= windowEnd; i++) {
    const ch = clean[i];
    if (ch === 'ب' || ch === 'پ' || ch === 'م') {
      const dist = Math.abs(i - progress01 * clean.length);
      return Math.max(0, 1 - dist * 0.7);
    }
  }
  return 0;
}

/** Validate safe external or relative URLs (blocks javascript:, data:, vbscript:). */
export function getSafeHref(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Parse structured JSON reply from LLM safely, with fallback to raw text. */
export function parseStructuredChatReply(
  rawContent: string,
  items: ShowcaseItem[],
  activeItemId?: string,
): { reply: string; suggestions: string[] } {
  const trimmed = (rawContent || '').trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);

  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { reply?: unknown; suggestions?: unknown };
      const reply = typeof parsed.reply === 'string' ? sanitizeForTTS(parsed.reply) : '';
      const suggestions = Array.isArray(parsed.suggestions)
        ? parsed.suggestions
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => sanitizeForTTS(s))
            .filter(Boolean)
            .slice(0, 2)
        : [];
      if (reply) {
        return {
          reply,
          suggestions: suggestions.length > 0 ? suggestions : buildFallbackSuggestions(items, activeItemId),
        };
      }
    } catch {
      // Fall through to plain text sanitizer
    }
  }

  return {
    reply: sanitizeForTTS(trimmed),
    suggestions: buildFallbackSuggestions(items, activeItemId),
  };
}

export function buildFallbackSuggestions(items: ShowcaseItem[], activeItemId?: string): string[] {
  const others = items.filter((item) => item.id !== activeItemId);
  const picks = others.length >= 2 ? others.slice(0, 2) : items.slice(0, 2);
  if (picks.length === 0) {
    return ['چطور می‌تونم فایل‌های جدید به پایگاه دانش اضافه کنم؟', 'نحوه همگام‌سازی صدای لونا چطوری کار می‌کنه؟'];
  }
  return picks.map((item) => `درباره «${item.title}» بیشتر توضیح بده`);
}
