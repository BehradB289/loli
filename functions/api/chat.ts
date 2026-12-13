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
import {
  buildGeminiChatModelChain,
  buildLiveChatModelChain,
  DEFAULT_TRAILING_SILENCE_MS,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  parseSampleRate,
  uint8ArrayToBase64,
  wrapPcmChunksToWav,
} from '../../src/lib/ttsRouting';
import { loadPresenterContent, type GithubSyncEnv } from '../lib/githubKnowledge';

export interface ChatEnv extends GithubSyncEnv {
  GEMINI_API_KEY?: string;
  LIVE_CHAT_MODEL?: string;
  GEMINI_CHAT_MODEL?: string;
  TTS_VOICE_NAME?: string;
  TTS_SPEED?: string;
  TTS_DIRECTOR_PROMPT?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
}

interface PagesContext {
  request: Request;
  env: ChatEnv;
}

interface CfWebSocket {
  accept: () => void;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
}

const DEFAULT_DIRECTOR_PROMPT =
  'Speak with a light, youthful, crystal-clear anime protagonist voice in fluent natural Persian. Keep a warm, friendly, bright tone and articulate every Persian syllable cleanly through the very last word.';

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(extraHeaders || {}),
    },
  });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeWsMessageData(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(data));
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return '';
}

async function loadStaticJson<T>(ctx: PagesContext, assetPath: string, fallback: T): Promise<T> {
  try {
    if (!ctx.env.ASSETS) return fallback;
    const url = new URL(assetPath, ctx.request.url);
    const res = await ctx.env.ASSETS.fetch(new Request(url));
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

interface LiveBrainVoiceResult {
  ok: boolean;
  status: number;
  reply?: string;
  wavBytes?: Uint8Array;
  error?: string;
}

async function requestGeminiLiveBrainVoice(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userMessage: string;
  voiceName: string;
}): Promise<LiveBrainVoiceResult> {
  const wsHttpUrl = `https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(params.apiKey)}`;

  let ws: CfWebSocket | null = null;
  try {
    const upgradeRes = (await fetch(wsHttpUrl, {
      headers: {
        Upgrade: 'websocket',
        'User-Agent': 'aistudio-build',
      },
    })) as Response & { webSocket?: CfWebSocket };

    if (!upgradeRes.webSocket) {
      const errText = await upgradeRes.text().catch(() => '');
      return {
        ok: false,
        status: upgradeRes.status || 502,
        error: errText || 'WebSocket upgrade rejected',
      };
    }

    ws = upgradeRes.webSocket;
    ws.accept();
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'WebSocket connect failed',
    };
  }

  return new Promise<LiveBrainVoiceResult>((resolve) => {
    const pcmChunks: Uint8Array[] = [];
    const transcriptParts: string[] = [];
    let sampleRate = 24000;
    let settled = false;
    let contentSent = false;
    let turnCompletedAt = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    let postTurnTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAllTimers = () => {
      clearTimeout(hardTimeoutId);
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (drainTimer !== null) clearTimeout(drainTimer);
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
    };

    const finalizeWithCollected = (fallbackError: string, fallbackStatus = 502) => {
      if (pcmChunks.length > 0) {
        const reply = sanitizeForTTS(transcriptParts.join(''));
        finish({
          ok: true,
          status: 200,
          reply,
          wavBytes: wrapPcmChunksToWav(pcmChunks, sampleRate, DEFAULT_TRAILING_SILENCE_MS),
        });
      } else {
        finish({ ok: false, status: fallbackStatus, error: fallbackError });
      }
    };

    const finish = (res: LiveBrainVoiceResult) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      try {
        ws?.close(1000, 'done');
      } catch {
        // Ignore close errors
      }
      resolve(res);
    };

    const bumpIdleTimer = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        finalizeWithCollected('Live chat stream idle timeout', 504);
      }, 6500);
    };

    const schedulePostTurnFinish = (delayMs: number) => {
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
      const elapsedSinceTurnComplete = turnCompletedAt ? Date.now() - turnCompletedAt : 0;
      const clampedDelay = Math.max(40, Math.min(delayMs, 1100 - elapsedSinceTurnComplete));
      postTurnTimer = setTimeout(() => {
        finalizeWithCollected('Live chat turn completed without audio', 502);
      }, clampedDelay);
    };

    const hardTimeoutId = setTimeout(() => {
      finalizeWithCollected('Live chat hard timeout', 504);
    }, 40000);

    const sendTurns = () => {
      if (contentSent) return;
      contentSent = true;
      bumpIdleTimer();
      try {
        const turns = [
          ...params.history.map((turn) => ({
            role: turn.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: turn.content }],
          })),
          {
            role: 'user',
            parts: [{ text: params.userMessage }],
          },
        ];

        ws?.send(
          JSON.stringify({
            clientContent: {
              turns,
              turnComplete: true,
            },
          }),
        );
      } catch (err) {
        finish({
          ok: false,
          status: 502,
          error: err instanceof Error ? err.message : 'Failed to send Live chat turns',
        });
      }
    };

    ws!.addEventListener('message', (rawEvent) => {
      const event = rawEvent as { data?: unknown };
      const textPayload = decodeWsMessageData(event.data);
      if (!textPayload) return;

      let msg: {
        setupComplete?: unknown;
        error?: { code?: number; message?: string };
        serverContent?: {
          turnComplete?: boolean;
          generationComplete?: boolean;
          outputTranscription?: { text?: string };
          modelTurn?: {
            parts?: Array<{
              inlineData?: { data?: string; mimeType?: string };
            }>;
          };
        };
      };

      try {
        msg = JSON.parse(textPayload) as typeof msg;
      } catch {
        return;
      }

      if (msg.error) {
        finish({
          ok: false,
          status: msg.error.code || 502,
          error: msg.error.message || 'Live API error payload',
        });
        return;
      }

      if (msg.setupComplete !== undefined) {
        sendTurns();
        return;
      }

      let gotFreshFrame = false;

      if (msg.serverContent?.outputTranscription?.text) {
        transcriptParts.push(msg.serverContent.outputTranscription.text);
        gotFreshFrame = true;
      }

      const parts = msg.serverContent?.modelTurn?.parts ?? [];
      for (const part of parts) {
        if (part.inlineData?.data) {
          if (part.inlineData.mimeType) {
            sampleRate = parseSampleRate(part.inlineData.mimeType);
          }
          pcmChunks.push(base64ToUint8Array(part.inlineData.data));
          gotFreshFrame = true;
        }
      }

      if (gotFreshFrame) {
        bumpIdleTimer();
        if (turnCompletedAt > 0) {
          schedulePostTurnFinish(200);
        }
      }

      if (msg.serverContent?.turnComplete) {
        if (drainTimer !== null) {
          clearTimeout(drainTimer);
          drainTimer = null;
        }
        if (!turnCompletedAt) {
          turnCompletedAt = Date.now();
        }
        // Drain trailing PCM + transcription frames for 500ms before closing WS so final syllables & captions are never cut off
        schedulePostTurnFinish(500);
        return;
      }

      if (msg.serverContent?.generationComplete && pcmChunks.length > 0 && drainTimer === null && !turnCompletedAt) {
        drainTimer = setTimeout(() => {
          finalizeWithCollected('Live chat generationComplete drain timeout', 502);
        }, 2200);
      }
    });

    ws!.addEventListener('close', (rawEvent) => {
      const closeEvt = rawEvent as { code?: number; reason?: string };
      if (pcmChunks.length > 0) {
        finalizeWithCollected('closed', 200);
      } else {
        const status = closeEvt.code === 1007 ? 400 : closeEvt.code === 1008 ? 403 : 502;
        finish({
          ok: false,
          status,
          error: closeEvt.reason || `Live WS closed (${closeEvt.code ?? 0})`,
        });
      }
    });

    ws!.addEventListener('error', () => {
      finalizeWithCollected('Live WS error', 502);
    });

    try {
      ws!.send(
        JSON.stringify({
          setup: {
            model: `models/${params.model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: params.voiceName },
                },
              },
            },
            outputAudioTranscription: {},
            systemInstruction: {
              parts: [{ text: params.systemInstruction }],
            },
          },
        }),
      );
    } catch (err) {
      finish({
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to send Live setup',
      });
    }
  });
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

  const rawMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
  if (!rawMessage) {
    return jsonResponse({ error: 'پیام کاربر خالی است.' }, 400);
  }

  const [staticChar, staticItems, staticKnowledge] = await Promise.all([
    loadStaticJson<Partial<CharacterConfig>>(context, '/character.json', {}),
    loadStaticJson<ShowcaseItem[]>(context, '/items.json', []),
    loadStaticJson<KnowledgeIndex>(context, '/knowledge-index.json', {
      generatedAt: '',
      totalDocuments: 0,
      totalChunks: 0,
      chunks: [],
    }),
  ]);

  const content = await loadPresenterContent(context.env, {
    character: staticChar,
    items: staticItems,
    knowledgeIndex: staticKnowledge,
  });

  const { character, items, knowledgeIndex } = content;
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

  const basePersona =
    character.systemPrompt ||
    'تو «لونا» هستی؛ مجری و راهنمای هوشمند سه‌بعدی فارسی. کوتاه، روان، محاوره‌ای و صمیمی پاسخ بده.';

  const directorPrompt =
    context.env.TTS_DIRECTOR_PROMPT?.trim() ||
    character.voiceDirectorPrompt ||
    DEFAULT_DIRECTOR_PROMPT;

  const liveSystemInstruction = [
    basePersona,
    '',
    `Voice style direction: ${directorPrompt}`,
    '',
    'آیتم‌ها و پروژه‌های فعلی ویترین:',
    showcaseSummary || 'موردی ثبت نشده است.',
    activeItem ? `\nبخش فعال فعلی در صفحه: ${activeItem.title}` : '',
    '',
    '[اطلاعات مرجع از پایگاه دانش گیت‌هاب]',
    referenceBlock,
    '',
    `اگر کاربر سؤال واقعی و مشخصی پرسید که پاسخ آن نه در [اطلاعات مرجع از پایگاه دانش گیت‌هاب] و نه در لیست ویترین بود، دقیقاً با این مضمون پاسخ بده: «${noKnowledgeFallback}»`,
    '',
    'قوانین گفتار زنده:',
    '- فقط به زبان فارسی محاوره‌ای، گرم، صمیمی و خیلی کوتاه (حداکثر ۲ جمله و کمتر از ۳۵ کلمه) صحبت کن.',
    '- هیچ کلمه انگلیسی اضافه، مارک‌داون، ایموجی یا JSON نگو؛ فقط پاسخ طبیعی و کامل خودت را تا آخرین کلمه بگو.',
  ].join('\n');

  const textFallbackSystemPrompt = [
    basePersona,
    '',
    'آیتم‌ها و پروژه‌های فعلی ویترین:',
    showcaseSummary || 'موردی ثبت نشده است.',
    activeItem ? `\nبخش فعال فعلی در صفحه: ${activeItem.title}` : '',
    '',
    '[اطلاعات مرجع از پایگاه دانش گیت‌هاب]',
    referenceBlock,
    '',
    `اگر کاربر سؤال واقعی و مشخصی پرسید که پاسخ آن نه در [اطلاعات مرجع از پایگاه دانش گیت‌هاب] و نه در لیست ویترین بود، دقیقاً با این مضمون پاسخ بده: «${noKnowledgeFallback}»`,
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
        .map((t) => ({ role: t.role, content: t.content.slice(0, 1000) }))
    : [];

  const geminiKey = context.env.GEMINI_API_KEY?.trim();
  const hasGeminiKey = Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');

  if (!hasGeminiKey || !geminiKey) {
    return jsonResponse({
      reply:
        'کلید GEMINI_API_KEY در تنظیمات کلادفلر ثبت نشده است. لطفاً کلید جمینای را در بخش Secrets کلادفلر وارد کنید.',
      suggestions: buildFallbackSuggestions(items, activeItem?.id),
      sources,
      knowledgeSource: content.source,
      diagnosticCode: 'MISSING_GEMINI_KEY',
    });
  }

  const voiceName = context.env.TTS_VOICE_NAME?.trim() || character.voiceName || DEFAULT_TTS_VOICE;
  const envSpeed = Number(context.env.TTS_SPEED);
  const speed =
    (Number.isFinite(envSpeed) && envSpeed > 0.5 && envSpeed < 2.0 ? envSpeed : null) ||
    Number(character.speakingRate ?? DEFAULT_TTS_SPEED) ||
    DEFAULT_TTS_SPEED;

  const audioDsp = {
    speed,
    warmthDb: character.audioDsp?.warmthDb ?? 0.5,
    clarityDb: character.audioDsp?.clarityGainDb ?? 1.5,
    airDb: character.audioDsp?.airDb ?? 2.5,
  };

  let lastDiagnostic = '';

  // 1. Primary: Unified Gemini Live Brain + Voice (Unlimited RPM/RPD, 1-shot Persian answer + full audio!)
  const liveModels = buildLiveChatModelChain(context.env.LIVE_CHAT_MODEL);
  for (const model of liveModels) {
    const liveRes = await requestGeminiLiveBrainVoice({
      apiKey: geminiKey,
      model,
      systemInstruction: liveSystemInstruction,
      history: safeHistory,
      userMessage: rawMessage,
      voiceName,
    });

    if (liveRes.ok && liveRes.wavBytes && liveRes.wavBytes.byteLength > 44 && liveRes.reply) {
      return jsonResponse(
        {
          reply: liveRes.reply,
          audioBase64: uint8ArrayToBase64(liveRes.wavBytes),
          audioDsp,
          suggestions: buildFallbackSuggestions(items, activeItem?.id),
          sources,
          provider: model,
          knowledgeSource: content.source,
        },
        200,
        {
          'X-Chat-Provider': model,
          'X-Knowledge-Source': content.source,
        },
      );
    }

    lastDiagnostic = `LIVE_${model}_${liveRes.status}`;
    if (liveRes.status === 401 || liveRes.status === 403) break;
  }

  // 2. Automatic Fallback: Gemini Text Generation (frontend seamlessly speaks reply via /api/tts)
  const fallbackModels = buildGeminiChatModelChain(context.env.GEMINI_CHAT_MODEL);
  const contents = [
    ...safeHistory.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    })),
    { role: 'user', parts: [{ text: rawMessage }] },
  ];

  for (const model of fallbackModels) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: textFallbackSystemPrompt }] },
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
          return jsonResponse(
            {
              reply: structured.reply,
              suggestions: structured.suggestions,
              sources,
              provider: model,
              knowledgeSource: content.source,
            },
            200,
            {
              'X-Chat-Provider': model,
              'X-Knowledge-Source': content.source,
            },
          );
        }
        lastDiagnostic = `GEMINI_EMPTY_${model}`;
      } else {
        lastDiagnostic = `GEMINI_HTTP_${res.status}_${model}`;
        if (res.status === 401 || res.status === 403) break;
      }
    } catch {
      lastDiagnostic = `GEMINI_NETWORK_${model}`;
    }
  }

  return jsonResponse({
    reply: sanitizeForTTS(
      character.fallbackReply ||
        'الان ارتباطم با سرور هوش مصنوعی موقتاً برقرار نشد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
    ),
    suggestions: buildFallbackSuggestions(items, activeItem?.id),
    sources,
    knowledgeSource: content.source,
    diagnosticCode: lastDiagnostic || 'UPSTREAM_FAILED',
  });
}
