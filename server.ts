import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import type {
  CharacterConfig,
  ChatRequestBody,
  KnowledgeIndex,
  ShowcaseItem,
} from './src/types/presenter.ts';
import {
  buildFallbackSuggestions,
  normalizePersianText,
  parseStructuredChatReply,
  retrieveKnowledgeChunks,
  sanitizeForTTS,
} from './src/lib/persianText.ts';
import {
  buildGeminiChatModelChain,
  buildLiveTtsSystemInstruction,
  buildTtsCacheKey,
  buildTtsModelChain,
  DEFAULT_LIVE_TTS_MODEL,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  isRawIpUrl,
  parseSampleRate,
  wrapLiveSpeakTurn,
  wrapPcmChunksToWav,
} from './src/lib/ttsRouting.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_DIR = path.join(__dirname, 'dist');

const DEFAULT_LLM_BASE_URL = 'http://16.192.220.89:20128/v1';
const DEFAULT_LLM_MODEL = 'b2-reader-combo';
const CHOSEN_VOICE = 'Leda';
const CHOSEN_SPEED = 1.03;
const DIRECTOR_PROMPT =
  'Speak with a light, youthful, crystal-clear anime protagonist voice in fluent natural Persian. Articulate Persian vowels cleanly with a gentle airy pitch lift, cheerful innocence, and smooth fluid transitions without sounding artificial or overly exaggerated.';
const BASE_CONTEXT_HINTS =
  'لونا، کلادفلر، Cloudflare Pages، گیت‌هاب، GitHub، جمینای، Gemini، ری‌اکت، React، تایپ‌اسکریپت، TypeScript، وب‌جی‌ال، API';
const DEFAULT_ASR_INSTRUCTION =
  'Transcribe the Persian (Farsi) audio accurately and concisely for a real-time voice conversation. Use standard Persian letters (ی and ک) and natural spacing. Return only the spoken text immediately with zero commentary.';

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const ttsAi = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const liveAi = ttsAi;

const MAX_TTS_CACHE_ENTRIES = 120;
const ttsMemoryCache = new Map<
  string,
  { wavBuffer: Buffer; model: string; transport: string }
>();

function getCachedTts(key: string) {
  const hit = ttsMemoryCache.get(key);
  if (!hit) return null;
  ttsMemoryCache.delete(key);
  ttsMemoryCache.set(key, hit);
  return hit;
}

function setCachedTts(
  key: string,
  entry: { wavBuffer: Buffer; model: string; transport: string },
) {
  if (ttsMemoryCache.size >= MAX_TTS_CACHE_ENTRIES) {
    const oldest = ttsMemoryCache.keys().next().value;
    if (oldest) ttsMemoryCache.delete(oldest);
  }
  ttsMemoryCache.set(key, entry);
}

async function requestLiveTtsNode(
  model: string,
  text: string,
  voiceName: string,
  directorPrompt: string,
): Promise<Buffer | null> {
  if (!liveAi) return null;

  return new Promise<Buffer | null>((resolve) => {
    const pcmChunks: Uint8Array[] = [];
    let sampleRate = 24000;
    let settled = false;
    let sessionRef: { close: () => void } | null = null;

    const finish = (buf: Buffer | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      try {
        sessionRef?.close();
      } catch {
        // Ignore close errors
      }
      resolve(buf);
    };

    const timeoutId = setTimeout(() => {
      if (pcmChunks.length > 0) {
        finish(Buffer.from(wrapPcmChunksToWav(pcmChunks, sampleRate)));
      } else {
        finish(null);
      }
    }, 15000);

    liveAi.live
      .connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          systemInstruction: buildLiveTtsSystemInstruction(directorPrompt),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const parts = message.serverContent?.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                if (part.inlineData.mimeType) {
                  sampleRate = parseSampleRate(part.inlineData.mimeType);
                }
                const raw = Buffer.from(part.inlineData.data, 'base64');
                pcmChunks.push(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
              }
            }

            if (
              message.serverContent?.turnComplete ||
              (message.serverContent?.generationComplete && pcmChunks.length > 0)
            ) {
              if (pcmChunks.length > 0) {
                finish(Buffer.from(wrapPcmChunksToWav(pcmChunks, sampleRate)));
              } else {
                finish(null);
              }
            }
          },
          onerror: () => {
            if (pcmChunks.length > 0) {
              finish(Buffer.from(wrapPcmChunksToWav(pcmChunks, sampleRate)));
            } else {
              finish(null);
            }
          },
          onclose: () => {
            if (pcmChunks.length > 0) {
              finish(Buffer.from(wrapPcmChunksToWav(pcmChunks, sampleRate)));
            } else {
              finish(null);
            }
          },
        },
      })
      .then((session) => {
        sessionRef = session;
        if (settled) {
          session.close();
          return;
        }
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: wrapLiveSpeakTurn(text) }] }],
          turnComplete: true,
        });
      })
      .catch(() => {
        finish(null);
      });
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
});

async function readPublicJson<T>(filename: string, fallback: T): Promise<T> {
  try {
    const target = path.resolve(PUBLIC_DIR, filename);
    if (!target.startsWith(PUBLIC_DIR + path.sep)) return fallback;
    const raw = await fs.readFile(target, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function ensureWavBuffer(rawBuffer: Buffer, mimeType?: string): Buffer {
  const bytes = new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
  return Buffer.from(wrapPcmChunksToWav([bytes], parseSampleRate(mimeType)));
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', async (_req, res) => {
    const [knowledgeIndex, items] = await Promise.all([
      readPublicJson<KnowledgeIndex>('knowledge-index.json', {
        generatedAt: '',
        totalDocuments: 0,
        totalChunks: 0,
        chunks: [],
      }),
      readPublicJson<ShowcaseItem[]>('items.json', []),
    ]);
    const llmBaseUrl = (process.env.LLM_BASE_URL || DEFAULT_LLM_BASE_URL).replace(/\/$/, '');
    const ttsChain = buildTtsModelChain(process.env.TTS_MODEL);
    const geminiChatChain = buildGeminiChatModelChain(process.env.GEMINI_CHAT_MODEL);
    res.json({
      ok: true,
      hasLlmKey: Boolean(process.env.LLM_API_KEY?.trim() && process.env.LLM_API_KEY.trim() !== 'YOUR_LLM_API_KEY'),
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      hasAssets: true,
      activeConfig: {
        llmBaseUrl,
        isRawIpLlmUrl: isRawIpUrl(llmBaseUrl),
        llmModel: process.env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL,
        geminiChatModel: geminiChatChain[0],
        ttsModel: ttsChain[0]?.model || DEFAULT_LIVE_TTS_MODEL,
        ttsTransport: ttsChain[0]?.transport || 'live',
        ttsVoiceName: process.env.TTS_VOICE_NAME?.trim() || DEFAULT_TTS_VOICE,
        ttsSpeed: process.env.TTS_SPEED?.trim() || String(DEFAULT_TTS_SPEED),
        sttModel: process.env.STT_MODEL?.trim() || 'gemini-3.5-flash-lite',
      },
      knowledgeChunks: knowledgeIndex.totalChunks || knowledgeIndex.chunks?.length || 0,
      itemsCount: items.length,
    });
  });

  // POST /api/chat — External 9Router LLM + Build-Time RAG + Gemini fallback
  app.post('/api/chat', async (req, res) => {
    const body = (req.body || {}) as ChatRequestBody;
    const rawMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    if (!rawMessage) {
      res.status(400).json({ error: 'پیام کاربر خالی است.' });
      return;
    }

    const [character, items, knowledgeIndex] = await Promise.all([
      readPublicJson<Partial<CharacterConfig>>('character.json', {}),
      readPublicJson<ShowcaseItem[]>('items.json', []),
      readPublicJson<KnowledgeIndex>('knowledge-index.json', {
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

    const llmBaseUrl = (process.env.LLM_BASE_URL || DEFAULT_LLM_BASE_URL).replace(/\/$/, '');
    const llmApiKey = process.env.LLM_API_KEY?.trim();
    const llmModel = process.env.LLM_MODEL || DEFAULT_LLM_MODEL;

    // 1. External 9Router if configured
    if (llmApiKey && llmApiKey !== 'YOUR_LLM_API_KEY') {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 18000);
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
        clearTimeout(timer);

        if (upstream.ok) {
          const data = (await upstream.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const content = data.choices?.[0]?.message?.content || '';
          const structured = parseStructuredChatReply(content, items, activeItem?.id);
          if (structured.reply) {
            res.json({
              reply: structured.reply,
              suggestions: structured.suggestions,
              sources,
            });
            return;
          }
        }
      } catch {
        // Fall through to Gemini SDK fallback
      }
    }

    // 2. Server-Side Gemini SDK fallback cascade
    if (ai) {
      const contents = [
        ...safeHistory.map((turn) => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        })),
        { role: 'user', parts: [{ text: rawMessage }] },
      ];

      for (const model of buildGeminiChatModelChain(process.env.GEMINI_CHAT_MODEL)) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction: systemPrompt,
              responseMimeType: 'application/json',
            },
          });

          const rawText = response.text || '';
          const structured = parseStructuredChatReply(rawText, items, activeItem?.id);
          if (structured.reply) {
            res.setHeader('X-Chat-Provider', model);
            res.json({
              reply: structured.reply,
              suggestions: structured.suggestions,
              sources,
              provider: model,
            });
            return;
          }
        } catch (err) {
          console.warn(`[server /api/chat] Gemini fallback error (${model}):`, (err as Error)?.message);
        }
      }
    }

    res.json({
      reply: sanitizeForTTS(
        character.fallbackReply ||
          'الان ارتباطم با سرور اطلاعات قطع شد. لطفاً چند لحظه دیگه دوباره امتحان کن.',
      ),
      suggestions: buildFallbackSuggestions(items, activeItem?.id),
      sources,
    });
  });

  // POST /api/tts — Unlimited-RPD Gemini Live API Native Audio + LRU Cache + Standard TTS Fallback
  app.post('/api/tts', async (req, res) => {
    if (!ttsAi) {
      res.status(503).json({
        error: 'کلید GEMINI_API_KEY در تنظیمات سرور وارد نشده است.',
        missingKey: true,
        fallbackToBrowserTTS: true,
      });
      return;
    }

    const reqBody = (req.body || {}) as {
      text?: string;
      voiceName?: string;
      directorPrompt?: string;
      speakingRate?: number;
    };

    const text = typeof reqBody.text === 'string' ? reqBody.text.trim().slice(0, 1800) : '';
    if (!text) {
      res.status(400).json({ error: 'متن برای تبدیل به گفتار خالی است.' });
      return;
    }

    const character = await readPublicJson<Partial<CharacterConfig>>('character.json', {});
    const envVoice = process.env.TTS_VOICE_NAME?.trim();
    const envPrompt = process.env.TTS_DIRECTOR_PROMPT?.trim();
    const envSpeed = Number(process.env.TTS_SPEED);

    const voiceName = envVoice || reqBody.voiceName || character.voiceName || CHOSEN_VOICE;
    const directorPrompt = envPrompt || reqBody.directorPrompt || character.voiceDirectorPrompt || DIRECTOR_PROMPT;
    const speed =
      (Number.isFinite(envSpeed) && envSpeed > 0.5 && envSpeed < 2.0 ? envSpeed : null) ||
      Number(reqBody.speakingRate ?? character.speakingRate ?? CHOSEN_SPEED) ||
      CHOSEN_SPEED;

    const candidates = buildTtsModelChain(process.env.TTS_MODEL);
    const dspHeader = JSON.stringify({
      speed,
      warmthDb: character.audioDsp?.warmthDb ?? 0.5,
      clarityDb: character.audioDsp?.clarityGainDb ?? 1.5,
      airDb: character.audioDsp?.airDb ?? 2.5,
    });

    const cacheKey = buildTtsCacheKey({
      modelScope: candidates[0]?.model || DEFAULT_LIVE_TTS_MODEL,
      voiceName,
      speed,
      directorPrompt,
      text,
    });

    const cached = getCachedTts(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.setHeader('X-Voice-Preset', 'gemini-kawaii-light');
      res.setHeader('X-TTS-Model', cached.model);
      res.setHeader('X-TTS-Transport', cached.transport);
      res.setHeader('X-TTS-Cache', 'HIT');
      res.setHeader('X-Audio-Dsp', dspHeader);
      res.status(200).send(cached.wavBuffer);
      return;
    }

    const tryUnaryModel = async (model: string, useMetadata: boolean): Promise<Buffer | null> => {
      const response = await ttsAi.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: useMetadata
              ? [{ text, speechMetadata: { style: directorPrompt } } as Record<string, unknown>]
              : [{ text: `${directorPrompt}\n\n${text}` }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const part = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      if (!part?.inlineData?.data) return null;
      return ensureWavBuffer(Buffer.from(part.inlineData.data, 'base64'), part.inlineData.mimeType);
    };

    try {
      let wavBuffer: Buffer | null = null;
      let selectedModel = '';
      let selectedTransport = '';

      for (const candidate of candidates) {
        wavBuffer =
          candidate.transport === 'live'
            ? await requestLiveTtsNode(candidate.model, text, voiceName, directorPrompt).catch(() => null)
            : await tryUnaryModel(candidate.model, candidate.useSpeechMetadata).catch(() => null);

        if (wavBuffer && wavBuffer.byteLength > 44) {
          selectedModel = candidate.model;
          selectedTransport = candidate.transport;
          break;
        }
      }

      if (!wavBuffer || wavBuffer.byteLength <= 44) {
        res.status(503).json({
          fallbackToBrowserTTS: true,
          error: 'سرویس صوتی جمینای پاسخ صوتی بازنگرداند.',
        });
        return;
      }

      setCachedTts(cacheKey, {
        wavBuffer,
        model: selectedModel,
        transport: selectedTransport,
      });

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.setHeader('X-Voice-Preset', 'gemini-kawaii-light');
      res.setHeader('X-TTS-Model', selectedModel);
      res.setHeader('X-TTS-Transport', selectedTransport);
      res.setHeader('X-TTS-Cache', 'MISS');
      res.setHeader('X-Audio-Dsp', dspHeader);
      res.status(200).send(wavBuffer);
    } catch {
      res.status(503).json({
        fallbackToBrowserTTS: true,
        error: 'خطا در تولید صدای فارسی جمینای.',
      });
    }
  });

  // POST /api/stt — g35-lite-instant Persian ASR
  app.post('/api/stt', upload.single('audio'), async (req, res) => {
    if (!ai) {
      res.status(503).json({
        error: 'کلید GEMINI_API_KEY در تنظیمات سرور وارد نشده است.',
        missingKey: true,
        fallbackToBrowserSTT: true,
      });
      return;
    }

    const file = req.file;
    if (!file || file.size === 0) {
      res.status(400).json({ error: 'فایل صوتی دریافت نشد.' });
      return;
    }

    const allowedModels = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-transcribe'];
    const reqModel = String(req.body?.model || 'gemini-3.5-flash-lite');
    const primaryModel = allowedModels.includes(reqModel) ? reqModel : 'gemini-3.5-flash-lite';
    const asrInstruction = String(req.body?.asrInstruction || '').trim() || DEFAULT_ASR_INSTRUCTION;
    const userHints = String(req.body?.contextHints || '').trim();
    const items = await readPublicJson<ShowcaseItem[]>('items.json', []);
    const itemHints = items.map((i) => i.title).filter(Boolean).join('، ');
    const fullPrompt = `${asrInstruction}\nVocabulary hints (use only if actually spoken): ${[BASE_CONTEXT_HINTS, userHints, itemHints].filter(Boolean).join('، ')}`;

    const mimeType = (file.mimetype || 'audio/webm').split(';')[0];
    const base64Audio = file.buffer.toString('base64');

    const runStt = async (model: string) => {
      const response = await ai.models.generateContent({
        model,
        contents: {
          parts: [
            { inlineData: { mimeType, data: base64Audio } },
            { text: fullPrompt },
          ],
        },
      });
      return normalizePersianText(response.text || '');
    };

    try {
      let transcript = '';
      let modelUsed = primaryModel;
      try {
        transcript = await runStt(primaryModel);
      } catch {
        modelUsed = 'gemini-3.5-transcribe';
        transcript = await runStt(modelUsed);
      }
      res.json({ transcript, modelUsed });
    } catch {
      res.status(503).json({
        fallbackToBrowserSTT: true,
        error: 'خطا در تبدیل گفتار فارسی به متن.',
      });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`[luna-server] Listening on http://0.0.0.0:${port}`);
  });
}

createServer().catch((err) => {
  console.error('[luna-server] Fatal startup error:', err);
  process.exit(1);
});
