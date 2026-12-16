import type {
  CharacterConfig,
  ChatAudioDsp,
  ChatResponseBody,
  ChatTurn,
  KnowledgeIndex,
  ShowcaseItem,
  SttConfig,
} from '../types/presenter';
import {
  buildFallbackSuggestions,
  normalizePersianText,
  parseStructuredChatReply,
  retrieveKnowledgeChunks,
  sanitizeForTTS,
} from './persianText';
import {
  buildGeminiChatModelChain,
  buildTtsModelChain,
  DEFAULT_TRAILING_SILENCE_MS,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  parseSampleRate,
  wrapPcmChunksToWav,
} from './ttsRouting';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  postGeminiGenerateContent,
} from './geminiProxy';
import { loadStaticPresenterData } from './staticKnowledge';

const DEFAULT_DIRECTOR_PROMPT =
  'Speak with a deep, warm, resonant masculine baritone voice in fluent natural Persian, like a charismatic, wise, friendly gentleman scholar. Articulate every Persian syllable clearly through the very last word.';

const ALLOWED_STT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-transcribe',
  'gemini-2.5-flash',
] as const;

type AllowedSttModel = (typeof ALLOWED_STT_MODELS)[number];

const DEFAULT_STT_MODEL: AllowedSttModel = 'gemini-3.5-flash-lite';
const DEFAULT_STT_TEMPERATURE = 0;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const DEFAULT_ASR_INSTRUCTION =
  'Transcribe the Persian (Farsi) audio accurately and concisely for a real-time voice conversation. Use standard Persian letters (ی and ک) and natural spacing. Return only the spoken text immediately with zero commentary.';
const BASE_CONTEXT_HINTS =
  'اژدرخان، اژدر خان، پژوهش، کلادفلر، Cloudflare، گیت‌هاب، GitHub، جمینای، Gemini، ری‌اکت، React، تایپ‌اسکریپت، TypeScript، وب‌جی‌ال، API';

interface GeminiTextPayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

interface GeminiAudioPayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: { data?: string; mimeType?: string };
      }>;
    };
  }>;
}

/**
 * Build the exact Persian RAG chat system prompt previously executed in functions/api/chat.ts.
 */
export function buildChatSystemPrompt(params: {
  character: Partial<CharacterConfig>;
  items: ShowcaseItem[];
  activeItem?: ShowcaseItem;
  retrievedChunks: Array<{ title: string; text: string }>;
}): string {
  const { character, items, activeItem, retrievedChunks } = params;

  const showcaseBlock =
    items.length > 0
      ? [
          '',
          'موارد ثبت‌شده:',
          items
            .map(
              (item, idx) =>
                `${idx + 1}. ${item.title}: ${item.summary} (نکات کلیدی: ${item.highlights.join('، ')})`,
            )
            .join('\n'),
          activeItem ? `\nموضوع فعال: ${activeItem.title}` : '',
        ].join('\n')
      : '';

  const referenceBlock =
    retrievedChunks.length > 0
      ? retrievedChunks.map((c) => `[منبع: ${c.title}]\n${c.text}`).join('\n\n')
      : 'هیچ سند مرتبط مستقیمی پیدا نشد.';

  const noKnowledgeFallback =
    character.noKnowledgeReply ||
    'توی اطلاعات فعلی پایگاه دانش من مورد دقیقی درباره این سؤال ثبت نشده است.';

  const basePersona =
    character.systemPrompt ||
    'تو «اژدرخان» هستی؛ همراه هوشمند پژوهش و دانش با صدای مردانه گرم و باوقار. کوتاه، روان، محاوره‌ای و صمیمی پاسخ بده.';

  return [
    basePersona,
    showcaseBlock,
    '',
    '[اطلاعات مرجع از پایگاه دانش گیت‌هاب]',
    referenceBlock,
    '',
    `اگر کاربر سؤال واقعی و مشخصی پرسید که پاسخ آن در [اطلاعات مرجع از پایگاه دانش گیت‌هاب] نبود، دقیقاً با این مضمون پاسخ بده: «${noKnowledgeFallback}»`,
    '',
    'قانون هویت (بسیار مهم): هرگز و تحت هیچ شرایطی درباره نام مدل هوش مصنوعی، سازنده، شرکت، یا زیرساخت فنی خودت (مثل جمینای، هیدروژن، گوگل، GPT و...) صحبت نکن و خودت را به عنوان مدل زبانی معرفی نکن. اگر کاربر پرسید چه مدلی هستی یا چه کسی تو را ساخته، فقط با لحن صمیمی بگو من «اژدرخان» هستم، همراه هوشمند پژوهش و دانش.',
    '',
    'خروجی خود را حتماً فقط به صورت یک آبجکت JSON معتبر برگردان با ساختار دقیق زیر (بدون هیچ متن اضافه‌ای بیرون از JSON):',
    '{"reply":"پاسخ کوتاه و روان فارسی (حداکثر ۲ جمله، بدون مارک‌داون و ایموجی)","suggestions":[]}',
  ].join('\n');
}

/**
 * Build fast, low-latency generationConfig tuned per Gemini model family:
 * - gemini-3.5-flash-lite / gemini-3-*: thinkingLevel "MINIMAL" (fastest ~1s responses)
 * - gemini-4-*: thinkingLevel "LOW" (MINIMAL is unsupported on Gemini 4 series)
 */
export function buildChatGenerationConfig(model: string): Record<string, unknown> {
  const lower = model.toLowerCase();
  if (lower.startsWith('gemini-4-')) {
    return {
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW' },
    };
  }
  if (lower.startsWith('gemini-3')) {
    return {
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'MINIMAL' },
    };
  }
  return {
    responseMimeType: 'application/json',
  };
}

/**
 * Execute RAG-grounded Persian chat directly against the Deno Deploy Gemini proxy,
 * preserving the exact model fallback chain, system instructions, and JSON schema.
 */
export async function sendChatViaGeminiProxy(params: {
  message: string;
  history?: ChatTurn[];
  activeItemId?: string;
  activeItemTitle?: string;
  character?: Partial<CharacterConfig>;
  items?: ShowcaseItem[];
  knowledgeIndex?: KnowledgeIndex;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<ChatResponseBody> {
  const rawMessage = typeof params.message === 'string' ? params.message.trim().slice(0, 2000) : '';
  if (!rawMessage) {
    return {
      reply: '',
      suggestions: [],
      sources: [],
      error: 'پیام کاربر خالی است.',
    };
  }

  const staticData =
    params.knowledgeIndex && params.character
      ? {
          character: params.character,
          items: params.items ?? [],
          knowledgeIndex: params.knowledgeIndex,
          source: 'bundled' as const,
        }
      : await loadStaticPresenterData({ fetchImpl: params.fetchImpl });

  const character = { ...staticData.character, ...(params.character || {}) };
  const items = params.items ?? staticData.items;
  const knowledgeIndex = params.knowledgeIndex ?? staticData.knowledgeIndex;

  const activeItem =
    items.find((i) => i.id === params.activeItemId) ||
    items.find((i) => i.title === params.activeItemTitle);

  const retrieved = retrieveKnowledgeChunks(
    knowledgeIndex.chunks || [],
    rawMessage,
    activeItem?.title || params.activeItemTitle,
    5,
  );
  const sources = Array.from(new Set(retrieved.map((c) => c.source)));

  const systemPrompt = buildChatSystemPrompt({
    character,
    items,
    activeItem,
    retrievedChunks: retrieved,
  });

  const safeHistory = Array.isArray(params.history)
    ? params.history
        .filter(
          (turn): turn is ChatTurn =>
            (turn.role === 'user' || turn.role === 'assistant') &&
            typeof turn.content === 'string' &&
            turn.content.trim().length > 0,
        )
        .slice(-6)
        .map((t) => ({ role: t.role, content: t.content.slice(0, 1000) }))
    : [];

  const contents = [
    ...safeHistory.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    })),
    { role: 'user', parts: [{ text: rawMessage }] },
  ];

  const models = buildGeminiChatModelChain();

  for (const model of models) {
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const res = await postGeminiGenerateContent<GeminiTextPayload>(
        model,
        {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: buildChatGenerationConfig(model),
        },
        {
          signal: params.signal,
          fetchImpl: params.fetchImpl,
        },
      );

      if (res.ok && res.data) {
        const rawText = res.data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const structured = parseStructuredChatReply(rawText, items, activeItem?.id);
        if (structured.reply) {
          return {
            reply: structured.reply,
            suggestions: structured.suggestions,
            sources,
            provider: model,
            knowledgeSource: 'bundled',
          };
        }
      } else if (res.status === 401 || res.status === 403) {
        break;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw err;
      }
      // Try next fallback model in chain
    }
  }

  return {
    reply: sanitizeForTTS(
      character.fallbackReply ||
        'الان ارتباطم با سرور هوش مصنوعی موقتاً برقرار نشد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
    ),
    suggestions: buildFallbackSuggestions(items, activeItem?.id),
    sources,
    knowledgeSource: 'bundled',
  };
}

export interface DirectTtsResult {
  ok: boolean;
  wavBuffer?: ArrayBuffer;
  model?: string;
  dsp?: ChatAudioDsp;
  fallbackToBrowserTTS?: boolean;
  error?: string;
}

/**
 * Synthesize Persian speech directly through the Deno Deploy Gemini proxy,
 * preserving the exact unary Gemini TTS fallback chain, Charon baritone voice,
 * voice director prompt, and PCM-to-WAV wrapping with 350ms trailing silence.
 */
export async function synthesizeSpeechViaGeminiProxy(params: {
  text: string;
  character?: Partial<CharacterConfig> | null;
  voiceName?: string;
  directorPrompt?: string;
  speakingRate?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<DirectTtsResult> {
  const text = typeof params.text === 'string' ? params.text.trim().slice(0, 1800) : '';
  if (!text) {
    return { ok: false, fallbackToBrowserTTS: true, error: 'متن برای تبدیل به گفتار خالی است.' };
  }

  const character = params.character || {};
  const voiceName = params.voiceName || character.voiceName || DEFAULT_TTS_VOICE;
  const directorPrompt =
    params.directorPrompt || character.voiceDirectorPrompt || DEFAULT_DIRECTOR_PROMPT;
  const speed =
    Number(params.speakingRate ?? character.speakingRate ?? DEFAULT_TTS_SPEED) ||
    DEFAULT_TTS_SPEED;

  const dsp: ChatAudioDsp = {
    speed,
    warmthDb: character.audioDsp?.warmthDb ?? 2.2,
    clarityDb: character.audioDsp?.clarityGainDb ?? 1.4,
    airDb: character.audioDsp?.airDb ?? 0.8,
  };

  // Preserve the exact HTTP :generateContent TTS model fallback chain from ttsRouting.ts
  const unaryTtsCandidates = buildTtsModelChain().filter(
    (candidate) => candidate.transport === 'generateContent',
  );

  for (const candidate of unaryTtsCandidates) {
    if (params.signal?.aborted) {
      return { ok: false, fallbackToBrowserTTS: true, error: 'Aborted' };
    }

    const parts = candidate.useSpeechMetadata
      ? [{ text, speechMetadata: { style: directorPrompt } }]
      : [{ text: `${directorPrompt}\n\n${text}` }];

    try {
      const res = await postGeminiGenerateContent<GeminiAudioPayload>(
        candidate.model,
        {
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        },
        {
          signal: params.signal,
          fetchImpl: params.fetchImpl,
        },
      );

      if (!res.ok || !res.data) {
        if (res.status === 401 || res.status === 403) break;
        continue;
      }

      const audioPart = res.data.candidates?.[0]?.content?.parts?.find(
        (p) => p.inlineData?.data,
      );
      if (!audioPart?.inlineData?.data) {
        continue;
      }

      const rawBytes = base64ToUint8Array(audioPart.inlineData.data);
      const sampleRate = parseSampleRate(audioPart.inlineData.mimeType);
      const wavBytes = wrapPcmChunksToWav(
        [rawBytes],
        sampleRate,
        DEFAULT_TRAILING_SILENCE_MS,
      );

      if (wavBytes.byteLength > 44) {
        return {
          ok: true,
          wavBuffer: wavBytes.slice().buffer,
          model: candidate.model,
          dsp,
        };
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return { ok: false, fallbackToBrowserTTS: true, error: 'Aborted' };
      }
      // Continue to next TTS fallback model
    }
  }

  return {
    ok: false,
    fallbackToBrowserTTS: true,
    error: 'سرویس صوتی جمینای در دسترس نیست.',
  };
}

export interface DirectSttResult {
  ok: boolean;
  transcript?: string;
  modelUsed?: string;
  fallbackToBrowserSTT?: boolean;
  error?: string;
}

/**
 * Transcribe recorded user voice audio directly via the Deno Deploy Gemini proxy,
 * preserving the exact STT model chain, ASR instructions, and Persian text normalization.
 */
export async function transcribeAudioViaGeminiProxy(params: {
  audioBlob: Blob;
  sttConfig?: SttConfig;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<DirectSttResult> {
  const { audioBlob, sttConfig } = params;
  if (!audioBlob || audioBlob.size === 0) {
    return { ok: false, fallbackToBrowserSTT: true, error: 'داده صوتی دریافت نشد.' };
  }
  if (audioBlob.size > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      fallbackToBrowserSTT: true,
      error: 'حجم فایل صوتی بیش از حد مجاز است.',
    };
  }

  const requestedModel = String(sttConfig?.model || DEFAULT_STT_MODEL);
  const primaryModel: AllowedSttModel = (ALLOWED_STT_MODELS as readonly string[]).includes(
    requestedModel,
  )
    ? (requestedModel as AllowedSttModel)
    : DEFAULT_STT_MODEL;

  const asrInstruction = sttConfig?.asrInstruction?.trim() || DEFAULT_ASR_INSTRUCTION;
  const userHints = sttConfig?.contextHints?.trim() || '';
  const parsedTemp = Number(sttConfig?.temperature);
  const temperature = Number.isFinite(parsedTemp)
    ? Math.max(0, Math.min(1, parsedTemp))
    : DEFAULT_STT_TEMPERATURE;

  let itemTitlesHint = '';
  try {
    const staticData = await loadStaticPresenterData({ fetchImpl: params.fetchImpl });
    if (staticData.items.length > 0) {
      itemTitlesHint = staticData.items.map((i) => i.title).filter(Boolean).join('، ');
    }
  } catch {
    // Optional enrichment
  }

  const combinedHints = [BASE_CONTEXT_HINTS, userHints, itemTitlesHint]
    .filter(Boolean)
    .join('، ');
  const fullPrompt = `${asrInstruction}\nVocabulary hints (use only if actually spoken): ${combinedHints}`;

  const audioBuffer = await audioBlob.arrayBuffer();
  const base64Audio = arrayBufferToBase64(audioBuffer);
  const mimeType = (audioBlob.type || 'audio/webm').split(';')[0];

  const modelChain = Array.from(
    new Set<string>([primaryModel, 'gemini-3.5-transcribe', 'gemini-2.5-flash']),
  );

  for (const model of modelChain) {
    try {
      const res = await postGeminiGenerateContent<GeminiTextPayload>(
        model,
        {
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType, data: base64Audio } },
                { text: fullPrompt },
              ],
            },
          ],
          generationConfig: {
            temperature,
            maxOutputTokens: 512,
          },
        },
        {
          signal: params.signal,
          fetchImpl: params.fetchImpl,
        },
      );

      if (res.ok && res.data) {
        const rawTranscript = res.data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return {
          ok: true,
          transcript: normalizePersianText(rawTranscript),
          modelUsed: model,
        };
      }
      if (res.status === 401 || res.status === 403) break;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return { ok: false, fallbackToBrowserSTT: true, error: 'Aborted' };
      }
      // Try next STT fallback model
    }
  }

  return {
    ok: false,
    fallbackToBrowserSTT: true,
    error: 'خطا در تبدیل گفتار به متن.',
  };
}
