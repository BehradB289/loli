import type {
  CharacterConfig,
  ChatRequestBody,
  KnowledgeIndex,
  ShowcaseItem,
} from '../../src/types/presenter';
import {
  buildFallbackSuggestions,
  parseStructuredChatReply,
  retrieveKnowledgeChunks,
  sanitizeForTTS,
} from '../../src/lib/persianText';

interface Env {
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  GEMINI_API_KEY?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
}

interface PagesContext {
  request: Request;
  env: Env;
}

const DEFAULT_LLM_BASE_URL = 'http://16.192.220.89:20128/v1';
const DEFAULT_LLM_MODEL = 'b2-reader-combo';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function loadStaticJson<T>(ctx: PagesContext, assetPath: string, fallback: T): Promise<T> {
  try {
    if (!ctx.env.ASSETS) return fallback;
    const url = new URL(assetPath, ctx.request.url);
    const res = await ctx.env.ASSETS.fetch(url);
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

export async function onRequestOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  let body: ChatRequestBody;
  try {
    body = (await context.request.json()) as ChatRequestBody;
  } catch {
    return jsonResponse({ error: 'بدنه درخواست نامعتبر است.' }, 400);
  }

  const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (!rawMessage) {
    return jsonResponse({ error: 'پیام کاربر خالی است.' }, 400);
  }

  const [character, items, knowledgeIndex] = await Promise.all([
    loadStaticJson<Partial<CharacterConfig>>(context, '/character.json', {}),
    loadStaticJson<ShowcaseItem[]>(context, '/items.json', []),
    loadStaticJson<KnowledgeIndex>(context, '/knowledge-index.json', {
      generatedAt: '',
      totalDocuments: 0,
      totalChunks: 0,
      chunks: [],
    }),
  ]);

  const activeItem =
    items.find((i) => i.id === body.activeItemId) ||
    items.find((i) => i.title === body.activeItemTitle);

  const retrieved = retrieveKnowledgeChunks(
    knowledgeIndex.chunks || [],
    rawMessage,
    activeItem?.title || body.activeItemTitle,
    5,
  );

  const sources = Array.from(new Set(retrieved.map((c) => c.source)));

  const showcaseSummary = items
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.title}: ${item.summary} (نکات کلیدی: ${item.highlights.join('، ')})`,
    )
    .join('\n');

  const referenceBlock =
    retrieved.length > 0
      ? retrieved.map((c) => `[منبع: ${c.title}]\n${c.text}`).join('\n\n')
      : 'هیچ سند مرتبط مستقیمی پیدا نشد.';

  const noKnowledgeFallback =
    character.noKnowledgeReply ||
    'توی اطلاعات فعلی من مورد دقیقی درباره این سؤال ثبت نشده، اما می‌تونم بخش‌های ویترین رو کامل برات توضیح بدم.';

  const systemPrompt = [
    character.systemPrompt ||
      'تو «لونا» هستی؛ مجری و راهنمای هوشمند سه‌بعدی فارسی. کوتاه، روان، محاوره‌ای و بدون ایموجی یا علامت مارک‌داون پاسخ بده.',
    '',
    'آیتم‌های فعلی ویترین:',
    showcaseSummary || 'موردی ثبت نشده است.',
    activeItem ? `\nبخش فعال فعلی در صفحه: ${activeItem.title}` : '',
    '',
    '[اطلاعات مرجع]',
    referenceBlock,
    '',
    `اگر کاربر سؤال واقعی و مشخصی پرسید که پاسخ آن نه در [اطلاعات مرجع] و نه در لیست ویترین بود، دقیقاً با این مضمون پاسخ بده: «${noKnowledgeFallback}»`,
    '',
    'خروجی خود را حتماً فقط به صورت یک آبجکت JSON معتبر برگردان با ساختار دقیق زیر (بدون هیچ متن اضافه‌ای بیرون از JSON):',
    '{"reply":"پاسخ کوتاه و روان فارسی (حداکثر ۲ تا ۳ جمله، بدون مارک‌داون و ایموجی)","suggestions":["سؤال پیگیری کوتاه اول به فارسی","سؤال پیگیری کوتاه دوم به فارسی"]}',
  ].join('\n');

  const safeHistory = Array.isArray(body.history)
    ? body.history
        .filter(
          (turn): turn is { role: 'user' | 'assistant'; content: string } =>
            (turn.role === 'user' || turn.role === 'assistant') &&
            typeof turn.content === 'string' &&
            turn.content.trim().length > 0,
        )
        .slice(-6)
    : [];

  const llmBaseUrl = (context.env.LLM_BASE_URL || DEFAULT_LLM_BASE_URL).replace(/\/$/, '');
  const llmApiKey = context.env.LLM_API_KEY?.trim();
  const llmModel = context.env.LLM_MODEL || DEFAULT_LLM_MODEL;

  const fallbackReply = sanitizeForTTS(
    character.fallbackReply ||
      'الان ارتباطم با سرور اطلاعات قطع شد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
  );

  // 1. Primary External 9Router OpenAI-Compatible LLM Brain
  if (llmApiKey) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 22000);
      const upstream = await fetch(`${llmBaseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmApiKey}`,
        },
        body: JSON.stringify({
          model: llmModel,
          temperature: character.temperature ?? 0.45,
          max_tokens: character.maxTokens ?? 320,
          messages: [
            { role: 'system', content: systemPrompt },
            ...safeHistory,
            { role: 'user', content: rawMessage },
          ],
        }),
      });
      clearTimeout(timeout);

      if (upstream.ok) {
        const data = (await upstream.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content || '';
        const structured = parseStructuredChatReply(content, items, activeItem?.id);
        if (structured.reply) {
          return jsonResponse({
            reply: structured.reply,
            suggestions: structured.suggestions,
            sources,
          });
        }
      }
    } catch {
      // Fall through to Gemini fallback if configured
    }
  }

  // 2. Server-side Gemini Fallback if GEMINI_API_KEY is available
  const geminiKey = context.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    try {
      const contents = [
        ...safeHistory.map((turn) => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        })),
        { role: 'user', parts: [{ text: rawMessage }] },
      ];

      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: {
              responseMimeType: 'application/json',
            },
          }),
        },
      );

      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const structured = parseStructuredChatReply(rawText, items, activeItem?.id);
        if (structured.reply) {
          return jsonResponse({
            reply: structured.reply,
            suggestions: structured.suggestions,
            sources,
          });
        }
      }
    } catch {
      // Fall through to clean error fallback
    }
  }

  return jsonResponse({
    reply: fallbackReply,
    suggestions: buildFallbackSuggestions(items, activeItem?.id),
    sources,
  });
}
