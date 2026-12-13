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

export interface VisemeWeights {
  aa: number;
  oh: number;
  ou: number;
  ee: number;
  ih: number;
  closure: number;
}

/**
 * Hard anti-clipping viseme budget for VRM/VRoid/chibi models.
 * Mouth morph targets are additive in VRM; capping the total sum to <= maxTotal
 * guarantees the lower jaw never over-opens or clips through the chin/neck mesh.
 */
export function normalizeVisemeBudget(
  raw: { aa: number; oh: number; ou: number; ee: number; ih: number },
  maxTotal = 0.54,
  maxSingle = 0.48,
): { aa: number; oh: number; ou: number; ee: number; ih: number } {
  let aa = Math.max(0, Math.min(maxSingle, raw.aa));
  let oh = Math.max(0, Math.min(maxSingle, raw.oh));
  let ou = Math.max(0, Math.min(maxSingle, raw.ou));
  let ee = Math.max(0, Math.min(maxSingle, raw.ee));
  let ih = Math.max(0, Math.min(maxSingle, raw.ih));

  const total = aa + oh + ou + ee + ih;
  if (total > maxTotal && total > 1e-5) {
    const scale = maxTotal / total;
    aa *= scale;
    oh *= scale;
    ou *= scale;
    ee *= scale;
    ih *= scale;
  }

  return { aa, oh, ou, ee, ih };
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

interface PhonemeShape {
  aa: number;
  oh: number;
  ou: number;
  ee: number;
  ih: number;
  closure: number;
}

function classifyPersianChar(ch: string, prev: string, next: string): PhonemeShape {
  // Pause / word break -> soft relaxed closure between words
  if (ch === ' ' || ch === '\u200C' || ch === '،' || ch === ',' || ch === '.' || ch === '؟' || ch === '!' || ch === '؛') {
    return { aa: 0, oh: 0, ou: 0, ee: 0, ih: 0, closure: 1 };
  }
  // Bilabial & labiodental closures (lips touch briefly: ب پ م ف)
  if (ch === 'ب' || ch === 'پ' || ch === 'م' || ch === 'ف') {
    return { aa: 0.04, oh: 0, ou: 0, ee: 0, ih: 0, closure: 0.95 };
  }
  // Long/open Persian 'â' / 'a' vowels
  if (ch === 'آ' || ch === 'ا' || ch === 'أ' || ch === 'إ' || ch === 'ع') {
    return { aa: 0.92, oh: 0.08, ou: 0, ee: 0, ih: 0, closure: 0 };
  }
  // Rounded 'u' / 'o' vowel (و inside/end of syllable) vs consonant 'v' at start of word
  if (ch === 'و' || ch === 'ؤ') {
    const isWordInitial = !prev || prev === ' ';
    if (isWordInitial && next && next !== ' ') {
      return { aa: 0.14, oh: 0.18, ou: 0.35, ee: 0, ih: 0, closure: 0.45 };
    }
    return { aa: 0.06, oh: 0.42, ou: 0.58, ee: 0, ih: 0, closure: 0 };
  }
  // Bright spread 'i' / 'y' vowel
  if (ch === 'ی' || ch === 'ئ') {
    return { aa: 0.05, oh: 0, ou: 0, ee: 0.32, ih: 0.65, closure: 0 };
  }
  // Final silent-he (-e) or breathy 'ه/ح' -> gentle mid-open 'e/a'
  if (ch === 'ه' || ch === 'ح') {
    const isFinal = !next || next === ' ' || next === '،' || next === '.';
    return isFinal
      ? { aa: 0.25, oh: 0, ou: 0, ee: 0.68, ih: 0.08, closure: 0 }
      : { aa: 0.45, oh: 0.12, ou: 0, ee: 0.25, ih: 0, closure: 0.12 };
  }
  // Sibilants & dentals (س ش ز ژ ص ض چ ج ت د ط ظ) -> narrow spread 'ih/ee'
  if ('سشزژصضچجتدثذطظ'.includes(ch)) {
    return { aa: 0.12, oh: 0, ou: 0, ee: 0.24, ih: 0.48, closure: 0.35 };
  }
  // Velar/uvular/liquid consonants (ک گ ق خ غ ر ل ن) -> soft transitional 'a/e'
  if ('کگقخغرلن'.includes(ch)) {
    return { aa: 0.38, oh: 0.18, ou: 0, ee: 0.22, ih: 0.08, closure: 0.28 };
  }
  // Latin vowels fallback
  const lower = ch.toLowerCase();
  if (lower === 'a') return { aa: 0.9, oh: 0.08, ou: 0, ee: 0, ih: 0, closure: 0 };
  if (lower === 'o') return { aa: 0.1, oh: 0.78, ou: 0.18, ee: 0, ih: 0, closure: 0 };
  if (lower === 'u') return { aa: 0.04, oh: 0.22, ou: 0.74, ee: 0, ih: 0, closure: 0 };
  if (lower === 'e') return { aa: 0.18, oh: 0, ou: 0, ee: 0.72, ih: 0.12, closure: 0 };
  if (lower === 'i') return { aa: 0.06, oh: 0, ou: 0, ee: 0.26, ih: 0.68, closure: 0 };

  return { aa: 0.32, oh: 0.12, ou: 0, ee: 0.2, ih: 0.1, closure: 0.25 };
}

/**
 * Sample silky co-articulated Persian syllable viseme weights at progress [0..1].
 * Smoothly blends neighboring characters with a smoothstep kernel so Persian
 * syllables open, shape vowels (aa/oh/ou/ee/ih), and close naturally between words.
 */
export function samplePersianSyllableViseme(
  sentence: string,
  progress01: number,
  audioAmplitude01 = 1,
): VisemeWeights {
  const amp = Math.max(0, Math.min(1, audioAmplitude01));
  if (!sentence || amp < 0.02 || progress01 <= 0 || progress01 >= 1) {
    return { aa: 0, oh: 0, ou: 0, ee: 0, ih: 0, closure: 1 };
  }

  const clean = normalizePersianText(sentence).replace(/\s+/g, ' ');
  const len = clean.length;
  if (len === 0) {
    return { aa: 0, oh: 0, ou: 0, ee: 0, ih: 0, closure: 1 };
  }

  const pos = progress01 * (len - 1);
  const idx0 = Math.max(0, Math.min(len - 1, Math.floor(pos)));
  const idx1 = Math.min(len - 1, idx0 + 1);
  const frac = pos - idx0;
  // Smoothstep co-articulation blend between consecutive Persian phonemes
  const blend = frac * frac * (3 - 2 * frac);

  const s0 = classifyPersianChar(clean[idx0], clean[idx0 - 1] ?? '', clean[idx0 + 1] ?? '');
  const s1 = classifyPersianChar(clean[idx1], clean[idx1 - 1] ?? '', clean[idx1 + 1] ?? '');

  const lerp = (a: number, b: number) => a + (b - a) * blend;
  const closure = lerp(s0.closure, s1.closure);

  // Subtle syllable modulation wave so consonants & vowels breathe rhythmically (~5.2 syllables/sec feel)
  const syllableBreath = 0.72 + 0.28 * Math.sin(pos * Math.PI * 0.9);
  const openScale = amp * (1 - closure * 0.86) * syllableBreath * 0.54;

  const normalized = normalizeVisemeBudget({
    aa: lerp(s0.aa, s1.aa) * openScale,
    oh: lerp(s0.oh, s1.oh) * openScale,
    ou: lerp(s0.ou, s1.ou) * openScale,
    ee: lerp(s0.ee, s1.ee) * openScale,
    ih: lerp(s0.ih, s1.ih) * openScale,
  });

  return {
    ...normalized,
    closure,
  };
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
