import type { ShowcaseItem } from '../../src/types/presenter';
import { normalizePersianText } from '../../src/lib/persianText';

interface Env {
  GEMINI_API_KEY?: string;
  STT_MODEL?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
}

interface PagesContext {
  request: Request;
  env: Env;
}

const ALLOWED_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-transcribe',
  'gemini-2.5-flash',
] as const;
type AllowedGeminiModel = (typeof ALLOWED_MODELS)[number];

const DEFAULT_MODEL: AllowedGeminiModel = 'gemini-3.5-flash-lite';
const DEFAULT_TEMPERATURE = 0;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const DEFAULT_ASR_INSTRUCTION =
  'Transcribe the Persian (Farsi) audio accurately and concisely for a real-time voice conversation. Use standard Persian letters (ی and ک) and natural spacing. Return only the spoken text immediately with zero commentary.';
const BASE_CONTEXT_HINTS =
  'اژدرخان، اژدر خان، پژوهش، کلادفلر، Cloudflare، گیت‌هاب، GitHub، جمینای، Gemini، ری‌اکت، React، تایپ‌اسکریپت، TypeScript، وب‌جی‌ال، API';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function callGeminiStt(
  apiKey: string,
  model: string,
  mimeType: string,
  base64Audio: string,
  prompt: string,
  temperature: number,
): Promise<{ ok: boolean; status: number; transcript?: string; error?: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType, data: base64Audio } },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        temperature,
        maxOutputTokens: 512,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: errText };
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  const rawTranscript = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return {
    ok: true,
    status: 200,
    transcript: normalizePersianText(rawTranscript),
  };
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
  const apiKey = context.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return jsonResponse(
      {
        error: 'کلید GEMINI_API_KEY در تنظیمات کلادفلر وارد نشده است.',
        missingKey: true,
        fallbackToBrowserSTT: true,
      },
      503,
    );
  }

  let formData: FormData;
  try {
    formData = await context.request.formData();
  } catch {
    return jsonResponse(
      { error: 'فایل صوتی ارسالی نامعتبر است.', fallbackToBrowserSTT: true },
      400,
    );
  }

  const audioField = formData.get('audio');
  if (!(audioField instanceof Blob) || audioField.size === 0) {
    return jsonResponse({ error: 'داده صوتی دریافت نشد.' }, 400);
  }

  if (audioField.size > MAX_AUDIO_BYTES) {
    return jsonResponse({ error: 'حجم فایل صوتی بیش از حد مجاز است.' }, 413);
  }

  const requestedModel = String(formData.get('model') || DEFAULT_MODEL);
  const primaryModel: AllowedGeminiModel = (ALLOWED_MODELS as readonly string[]).includes(requestedModel)
    ? (requestedModel as AllowedGeminiModel)
    : DEFAULT_MODEL;

  const asrInstruction =
    String(formData.get('asrInstruction') || '').trim() || DEFAULT_ASR_INSTRUCTION;
  const userHints = String(formData.get('contextHints') || '').trim();
  const parsedTemp = Number(formData.get('temperature'));
  const temperature = Number.isFinite(parsedTemp) ? Math.max(0, Math.min(1, parsedTemp)) : DEFAULT_TEMPERATURE;

  let itemTitlesHint = '';
  try {
    if (context.env.ASSETS) {
      const itemsRes = await context.env.ASSETS.fetch(
        new Request(new URL('/items.json', context.request.url)),
      );
      if (itemsRes.ok) {
        const items = (await itemsRes.json()) as ShowcaseItem[];
        itemTitlesHint = items.map((i) => i.title).filter(Boolean).join('، ');
      }
    }
  } catch {
    // Optional enrichment
  }

  const combinedHints = [BASE_CONTEXT_HINTS, userHints, itemTitlesHint].filter(Boolean).join('، ');
  const fullPrompt = `${asrInstruction}\nVocabulary hints (use only if actually spoken): ${combinedHints}`;

  const audioBuffer = await audioField.arrayBuffer();
  const base64Audio = arrayBufferToBase64(audioBuffer);
  const mimeType = (audioField.type || 'audio/webm').split(';')[0];

  const envSttModel = context.env.STT_MODEL?.trim() || '';
  const safeEnvModel = /^[a-zA-Z0-9._-]{2,80}$/.test(envSttModel) ? envSttModel : '';

  const modelChain: string[] = Array.from(
    new Set<string>(
      [safeEnvModel, primaryModel, 'gemini-3.5-transcribe', 'gemini-2.5-flash'].filter(Boolean),
    ),
  );

  try {
    let result: { ok: boolean; status: number; transcript?: string; error?: string } = {
      ok: false,
      status: 503,
    };
    let modelUsed: string = primaryModel;

    for (const model of modelChain) {
      result = await callGeminiStt(apiKey, model, mimeType, base64Audio, fullPrompt, temperature);
      if (result.ok) {
        modelUsed = model;
        break;
      }
      if (result.status === 401 || result.status === 403) break;
    }

    if (!result.ok) {
      return jsonResponse(
        {
          fallbackToBrowserSTT: true,
          error: 'خطا در تبدیل گفتار به متن.',
        },
        503,
      );
    }

    return jsonResponse({
      transcript: result.transcript || '',
      modelUsed,
    });
  } catch {
    return jsonResponse(
      {
        fallbackToBrowserSTT: true,
        error: 'ارتباط با سرویس تشخیص گفتار جمینای برقرار نشد.',
      },
      503,
    );
  }
}
