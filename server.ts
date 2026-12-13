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
  buildLiveChatModelChain,
  buildLiveTtsSystemInstruction,
  buildTtsCacheKey,
  buildTtsModelChain,
  buildVerbatimLiveTurn,
  DEFAULT_LIVE_CHAT_MODEL,
  DEFAULT_LIVE_TTS_MODEL,
  DEFAULT_TRAILING_SILENCE_MS,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  parseSampleRate,
  uint8ArrayToBase64,
  wrapPcmChunksToWav,
} from './src/lib/ttsRouting.ts';
import { parseGithubRepoSlug, sanitizeGithubBranch } from './src/lib/githubSync.ts';
import { loadPresenterContent } from './functions/lib/githubKnowledge.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_DIR = path.join(__dirname, 'dist');

const CHOSEN_VOICE = DEFAULT_TTS_VOICE;
const CHOSEN_SPEED = DEFAULT_TTS_SPEED;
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

const liveAi = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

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

async function requestLiveBrainVoiceNode(params: {
  model: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userMessage: string;
  voiceName: string;
}): Promise<{ reply: string; wavBytes: Uint8Array } | null> {
  if (!liveAi) return null;

  return new Promise<{ reply: string; wavBytes: Uint8Array } | null>((resolve) => {
    const pcmChunks: Uint8Array[] = [];
    const transcriptParts: string[] = [];
    let sampleRate = 24000;
    let settled = false;
    let turnCompletedAt = 0;
    let sessionRef: { close: () => void } | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    let postTurnTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAllTimers = () => {
      clearTimeout(hardTimeoutId);
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (drainTimer !== null) clearTimeout(drainTimer);
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
    };

    const finalize = () => {
      if (pcmChunks.length > 0) {
        const reply = sanitizeForTTS(transcriptParts.join(''));
        finish({
          reply,
          wavBytes: wrapPcmChunksToWav(pcmChunks, sampleRate, DEFAULT_TRAILING_SILENCE_MS),
        });
      } else {
        finish(null);
      }
    };

    const finish = (val: { reply: string; wavBytes: Uint8Array } | null) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      try {
        sessionRef?.close();
      } catch {
        // Ignore close errors
      }
      resolve(val);
    };

    const bumpIdleTimer = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(finalize, 6500);
    };

    const schedulePostTurnFinish = (delayMs: number) => {
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
      const elapsed = turnCompletedAt ? Date.now() - turnCompletedAt : 0;
      const clamped = Math.max(40, Math.min(delayMs, 1100 - elapsed));
      postTurnTimer = setTimeout(finalize, clamped);
    };

    const hardTimeoutId = setTimeout(finalize, 40000);

    liveAi.live
      .connect({
        model: params.model,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: params.voiceName },
            },
          },
          outputAudioTranscription: {},
          systemInstruction: params.systemInstruction,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            let gotFresh = false;
            const transcriptChunk = message.serverContent?.outputTranscription?.text;
            if (transcriptChunk) {
              transcriptParts.push(transcriptChunk);
              gotFresh = true;
            }

            const parts = message.serverContent?.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                if (part.inlineData.mimeType) {
                  sampleRate = parseSampleRate(part.inlineData.mimeType);
                }
                const raw = Buffer.from(part.inlineData.data, 'base64');
                pcmChunks.push(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
                gotFresh = true;
              }
            }

            if (gotFresh) {
              bumpIdleTimer();
              if (turnCompletedAt > 0) {
                schedulePostTurnFinish(200);
              }
            }

            if (message.serverContent?.turnComplete) {
              if (drainTimer !== null) {
                clearTimeout(drainTimer);
                drainTimer = null;
              }
              if (!turnCompletedAt) turnCompletedAt = Date.now();
              schedulePostTurnFinish(500);
              return;
            }

            if (message.serverContent?.generationComplete && pcmChunks.length > 0 && drainTimer === null && !turnCompletedAt) {
              drainTimer = setTimeout(finalize, 2200);
            }
          },
          onerror: finalize,
          onclose: finalize,
        },
      })
      .then((session) => {
        sessionRef = session;
        if (settled) {
          session.close();
          return;
        }
        bumpIdleTimer();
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
        session.sendClientContent({
          turns,
          turnComplete: true,
        });
      })
      .catch(() => {
        finish(null);
      });
  });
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
    let turnCompletedAt = 0;
    let sessionRef: { close: () => void } | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    let postTurnTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAllTimers = () => {
      clearTimeout(hardTimeoutId);
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (drainTimer !== null) clearTimeout(drainTimer);
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
    };

    const finalize = () => {
      if (pcmChunks.length > 0) {
        finish(Buffer.from(wrapPcmChunksToWav(pcmChunks, sampleRate, DEFAULT_TRAILING_SILENCE_MS)));
      } else {
        finish(null);
      }
    };

    const finish = (buf: Buffer | null) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      try {
        sessionRef?.close();
      } catch {
        // Ignore close errors
      }
      resolve(buf);
    };

    const bumpIdleTimer = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(finalize, 6500);
    };

    const schedulePostTurnFinish = (delayMs: number) => {
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
      const elapsed = turnCompletedAt ? Date.now() - turnCompletedAt : 0;
      const clamped = Math.max(40, Math.min(delayMs, 950 - elapsed));
      postTurnTimer = setTimeout(finalize, clamped);
    };

    const hardTimeoutId = setTimeout(finalize, 28000);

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
            let gotAudio = false;
            const parts = message.serverContent?.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                if (part.inlineData.mimeType) {
                  sampleRate = parseSampleRate(part.inlineData.mimeType);
                }
                const raw = Buffer.from(part.inlineData.data, 'base64');
                pcmChunks.push(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
                gotAudio = true;
              }
            }

            if (gotAudio) {
              bumpIdleTimer();
              if (turnCompletedAt > 0) {
                schedulePostTurnFinish(200);
              }
            }

            if (message.serverContent?.turnComplete) {
              if (drainTimer !== null) {
                clearTimeout(drainTimer);
                drainTimer = null;
              }
              if (!turnCompletedAt) turnCompletedAt = Date.now();
              schedulePostTurnFinish(350);
              return;
            }

            if (message.serverContent?.generationComplete && pcmChunks.length > 0 && drainTimer === null && !turnCompletedAt) {
              drainTimer = setTimeout(finalize, 2200);
            }
          },
          onerror: finalize,
          onclose: finalize,
        },
      })
      .then((session) => {
        sessionRef = session;
        if (settled) {
          session.close();
          return;
        }
        bumpIdleTimer();
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: buildVerbatimLiveTurn(text) }] }],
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

async function loadNodeContent() {
  const [staticChar, staticItems, staticKnowledge] = await Promise.all([
    readPublicJson<Partial<CharacterConfig>>('character.json', {}),
    readPublicJson<ShowcaseItem[]>('items.json', []),
    readPublicJson<KnowledgeIndex>('knowledge-index.json', {
      generatedAt: '',
      totalDocuments: 0,
      totalChunks: 0,
      chunks: [],
    }),
  ]);

  return loadPresenterContent(
    {
      GITHUB_REPO: process.env.GITHUB_REPO,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      GITHUB_BRANCH: process.env.GITHUB_BRANCH,
    },
    {
      character: staticChar,
      items: staticItems,
      knowledgeIndex: staticKnowledge,
    },
  );
}

function ensureWavBuffer(rawBuffer: Buffer, mimeType?: string): Buffer {
  const bytes = new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
  return Buffer.from(wrapPcmChunksToWav([bytes], parseSampleRate(mimeType), DEFAULT_TRAILING_SILENCE_MS));
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/content', async (_req, res) => {
    const content = await loadNodeContent();
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json({
      character: content.character,
      items: content.items,
      source: content.source,
      fetchedAt: content.fetchedAt,
    });
  });

  app.get('/api/health', async (_req, res) => {
    const content = await loadNodeContent();
    const liveChatChain = buildLiveChatModelChain(process.env.LIVE_CHAT_MODEL);
    const ttsChain = buildTtsModelChain(process.env.TTS_MODEL);
    const parsedRepo = parseGithubRepoSlug(process.env.GITHUB_REPO);

    res.json({
      ok: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      hasAssets: true,
      githubSync: {
        enabled: Boolean(parsedRepo),
        repo: parsedRepo?.slug || null,
        branch: parsedRepo ? sanitizeGithubBranch(process.env.GITHUB_BRANCH) : null,
        hasGithubToken: Boolean(process.env.GITHUB_TOKEN?.trim()),
        activeSource: content.source,
      },
      activeConfig: {
        liveChatModel: liveChatChain[0] || DEFAULT_LIVE_CHAT_MODEL,
        ttsModel: ttsChain[0]?.model || DEFAULT_LIVE_TTS_MODEL,
        ttsTransport: ttsChain[0]?.transport || 'live',
        ttsVoiceName: process.env.TTS_VOICE_NAME?.trim() || DEFAULT_TTS_VOICE,
        ttsSpeed: process.env.TTS_SPEED?.trim() || String(DEFAULT_TTS_SPEED),
        sttModel: process.env.STT_MODEL?.trim() || 'gemini-3.5-flash-lite',
      },
      knowledgeChunks: content.knowledgeIndex.totalChunks || content.knowledgeIndex.chunks?.length || 0,
      itemsCount: content.items.length,
    });
  });

  // POST /api/chat — Unified Gemini Live Brain + Voice + GitHub Knowledge Sync
  app.post('/api/chat', async (req, res) => {
    const body = (req.body || {}) as ChatRequestBody;
    const rawMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    if (!rawMessage) {
      res.status(400).json({ error: 'پیام کاربر خالی است.' });
      return;
    }

    const content = await loadNodeContent();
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
      process.env.TTS_DIRECTOR_PROMPT?.trim() ||
      character.voiceDirectorPrompt ||
      DIRECTOR_PROMPT;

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
      : [];

    const voiceName = process.env.TTS_VOICE_NAME?.trim() || character.voiceName || CHOSEN_VOICE;
    const envSpeed = Number(process.env.TTS_SPEED);
    const speed =
      (Number.isFinite(envSpeed) && envSpeed > 0.5 && envSpeed < 2.0 ? envSpeed : null) ||
      Number(character.speakingRate ?? CHOSEN_SPEED) ||
      CHOSEN_SPEED;

    const audioDsp = {
      speed,
      warmthDb: character.audioDsp?.warmthDb ?? 0.5,
      clarityDb: character.audioDsp?.clarityGainDb ?? 1.5,
      airDb: character.audioDsp?.airDb ?? 2.5,
    };

    // 1. Primary: Unified Gemini Live Brain + Voice (Unlimited RPM/RPD)
    if (liveAi) {
      for (const model of buildLiveChatModelChain(process.env.LIVE_CHAT_MODEL)) {
        const liveRes = await requestLiveBrainVoiceNode({
          model,
          systemInstruction: liveSystemInstruction,
          history: safeHistory,
          userMessage: rawMessage,
          voiceName,
        }).catch(() => null);

        if (liveRes && liveRes.reply && liveRes.wavBytes.byteLength > 44) {
          res.setHeader('X-Chat-Provider', model);
          res.setHeader('X-Knowledge-Source', content.source);
          res.json({
            reply: liveRes.reply,
            audioBase64: uint8ArrayToBase64(liveRes.wavBytes),
            audioDsp,
            suggestions: buildFallbackSuggestions(items, activeItem?.id),
            sources,
            provider: model,
            knowledgeSource: content.source,
          });
          return;
        }
      }
    }

    // 2. Fallback: Gemini Text Generation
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
              systemInstruction: textFallbackSystemPrompt,
              responseMimeType: 'application/json',
            },
          });

          const rawText = response.text || '';
          const structured = parseStructuredChatReply(rawText, items, activeItem?.id);
          if (structured.reply) {
            res.setHeader('X-Chat-Provider', model);
            res.setHeader('X-Knowledge-Source', content.source);
            res.json({
              reply: structured.reply,
              suggestions: structured.suggestions,
              sources,
              provider: model,
              knowledgeSource: content.source,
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
      knowledgeSource: content.source,
    });
  });

  // POST /api/tts — Zero-Cutoff Unlimited-RPD Native Audio Verbatim TTS + LRU Cache
  app.post('/api/tts', async (req, res) => {
    if (!liveAi) {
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
      const response = await liveAi.models.generateContent({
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
    const content = await loadNodeContent();
    const itemHints = content.items.map((i) => i.title).filter(Boolean).join('، ');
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
