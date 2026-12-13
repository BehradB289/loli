import type { CharacterConfig } from '../../src/types/presenter';
import {
  buildLiveTtsSystemInstruction,
  buildTtsCacheKey,
  buildTtsModelChain,
  buildVerbatimLiveTurn,
  DEFAULT_LIVE_TTS_MODEL,
  DEFAULT_TRAILING_SILENCE_MS,
  DEFAULT_TTS_SPEED,
  DEFAULT_TTS_VOICE,
  parseSampleRate,
  wrapPcmChunksToWav,
} from '../../src/lib/ttsRouting';

interface Env {
  GEMINI_API_KEY?: string;
  TTS_MODEL?: string;
  TTS_VOICE_NAME?: string;
  TTS_SPEED?: string;
  TTS_DIRECTOR_PROMPT?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
}

interface PagesContext {
  request: Request;
  env: Env;
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface CfWebSocket {
  accept: () => void;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
}

interface CfCacheStorage {
  default?: {
    match: (request: Request | string) => Promise<Response | undefined>;
    put: (request: Request | string, response: Response) => Promise<void>;
  };
}

const DIRECTOR_PROMPT =
  'Speak with a light, youthful, crystal-clear anime protagonist voice in fluent natural Persian. Articulate Persian vowels cleanly with a gentle airy pitch lift, cheerful innocence, and smooth fluid transitions without sounding artificial or overly exaggerated.';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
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

interface TtsSynthesisResult {
  ok: boolean;
  status: number;
  wavBytes?: Uint8Array;
  error?: string;
}

async function requestGeminiLiveTts(
  apiKey: string,
  model: string,
  text: string,
  voiceName: string,
  directorPrompt: string,
): Promise<TtsSynthesisResult> {
  const wsHttpUrl = `https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;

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

  return new Promise<TtsSynthesisResult>((resolve) => {
    const pcmChunks: Uint8Array[] = [];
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
        finish({
          ok: true,
          status: 200,
          wavBytes: wrapPcmChunksToWav(pcmChunks, sampleRate, DEFAULT_TRAILING_SILENCE_MS),
        });
      } else {
        finish({ ok: false, status: fallbackStatus, error: fallbackError });
      }
    };

    const finish = (res: TtsSynthesisResult) => {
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
        finalizeWithCollected('Live API TTS stream idle timeout', 504);
      }, 6500);
    };

    const schedulePostTurnFinish = (delayMs: number) => {
      if (postTurnTimer !== null) clearTimeout(postTurnTimer);
      const elapsedSinceTurnComplete = turnCompletedAt ? Date.now() - turnCompletedAt : 0;
      const clampedDelay = Math.max(40, Math.min(delayMs, 950 - elapsedSinceTurnComplete));
      postTurnTimer = setTimeout(() => {
        finalizeWithCollected('Live API turn completed without audio', 502);
      }, clampedDelay);
    };

    const hardTimeoutId = setTimeout(() => {
      finalizeWithCollected('Live API TTS timeout', 504);
    }, 28000);

    const sendSpeakTurn = () => {
      if (contentSent) return;
      contentSent = true;
      bumpIdleTimer();
      try {
        ws?.send(
          JSON.stringify({
            clientContent: {
              turns: [
                {
                  role: 'user',
                  parts: [{ text: buildVerbatimLiveTurn(text) }],
                },
              ],
              turnComplete: true,
            },
          }),
        );
      } catch (err) {
        finish({
          ok: false,
          status: 502,
          error: err instanceof Error ? err.message : 'Failed to send Live TTS content',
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
        sendSpeakTurn();
        return;
      }

      let gotAudio = false;
      const parts = msg.serverContent?.modelTurn?.parts ?? [];
      for (const part of parts) {
        if (part.inlineData?.data) {
          if (part.inlineData.mimeType) {
            sampleRate = parseSampleRate(part.inlineData.mimeType);
          }
          pcmChunks.push(base64ToUint8Array(part.inlineData.data));
          gotAudio = true;
        }
      }

      if (gotAudio) {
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
        // Wait 350ms after turnComplete so any final trailing PCM packet finishes arriving
        schedulePostTurnFinish(350);
        return;
      }

      if (msg.serverContent?.generationComplete && pcmChunks.length > 0 && drainTimer === null && !turnCompletedAt) {
        drainTimer = setTimeout(() => {
          finalizeWithCollected('Live API generationComplete drain timeout', 502);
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
            model: `models/${model}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
            systemInstruction: {
              parts: [{ text: buildLiveTtsSystemInstruction(directorPrompt) }],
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

async function requestGeminiUnaryTts(
  apiKey: string,
  model: string,
  text: string,
  voiceName: string,
  directorPrompt: string,
  useSpeechMetadata: boolean,
): Promise<TtsSynthesisResult> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const parts = useSpeechMetadata
    ? [{ text, speechMetadata: { style: directorPrompt } }]
    : [{ text: `${directorPrompt}\n\n${text}` }];

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'aistudio-build',
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    return { ok: false, status: response.status, error: errText };
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { data?: string; mimeType?: string };
        }>;
      };
    }>;
  };

  const audioPart = payload.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!audioPart?.inlineData?.data) {
    return { ok: false, status: 502, error: 'Empty audio response from Gemini TTS' };
  }

  const rawBytes = base64ToUint8Array(audioPart.inlineData.data);
  const sampleRate = parseSampleRate(audioPart.inlineData.mimeType);
  const wavBytes = wrapPcmChunksToWav([rawBytes], sampleRate, DEFAULT_TRAILING_SILENCE_MS);

  return {
    ok: true,
    status: 200,
    wavBytes,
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
        error: 'کلید GEMINI_API_KEY در تنظیمات کلادفلر تنظیم نشده است.',
        missingKey: true,
        fallbackToBrowserTTS: true,
      },
      503,
    );
  }

  let reqBody: {
    text?: string;
    voiceName?: string;
    directorPrompt?: string;
    speakingRate?: number;
  };

  try {
    reqBody = (await context.request.json()) as typeof reqBody;
  } catch {
    return jsonResponse({ error: 'بدنه درخواست صوتی نامعتبر است.', fallbackToBrowserTTS: true }, 400);
  }

  const text = typeof reqBody.text === 'string' ? reqBody.text.trim().slice(0, 1800) : '';
  if (!text) {
    return jsonResponse({ error: 'متن برای تبدیل به گفتار خالی است.' }, 400);
  }

  let character: Partial<CharacterConfig> = {};
  try {
    if (context.env.ASSETS) {
      const charRes = await context.env.ASSETS.fetch(
        new Request(new URL('/character.json', context.request.url)),
      );
      if (charRes.ok) {
        character = (await charRes.json()) as Partial<CharacterConfig>;
      }
    }
  } catch {
    // Use defaults
  }

  const envVoice = context.env.TTS_VOICE_NAME?.trim();
  const envPrompt = context.env.TTS_DIRECTOR_PROMPT?.trim();
  const envSpeed = Number(context.env.TTS_SPEED);

  const voiceName = envVoice || reqBody.voiceName || character.voiceName || DEFAULT_TTS_VOICE;
  const directorPrompt = envPrompt || reqBody.directorPrompt || character.voiceDirectorPrompt || DIRECTOR_PROMPT;
  const speed =
    (Number.isFinite(envSpeed) && envSpeed > 0.5 && envSpeed < 2.0 ? envSpeed : null) ||
    Number(reqBody.speakingRate ?? character.speakingRate ?? DEFAULT_TTS_SPEED) ||
    DEFAULT_TTS_SPEED;

  const ttsModelChain = buildTtsModelChain(context.env.TTS_MODEL);
  const dspHeader = {
    speed,
    warmthDb: character.audioDsp?.warmthDb ?? 0.5,
    clarityDb: character.audioDsp?.clarityGainDb ?? 1.5,
    airDb: character.audioDsp?.airDb ?? 2.5,
  };

  const edgeCache = (globalThis as unknown as { caches?: CfCacheStorage }).caches?.default;
  const cacheKey = buildTtsCacheKey({
    modelScope: ttsModelChain[0]?.model || DEFAULT_LIVE_TTS_MODEL,
    voiceName,
    speed,
    directorPrompt,
    text,
  });
  const cacheReq = new Request(`https://luna-tts-cache.internal/audio/${cacheKey}.wav`, {
    method: 'GET',
  });

  if (edgeCache) {
    try {
      const cached = await edgeCache.match(cacheReq);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set('X-TTS-Cache', 'HIT');
        hitHeaders.set('X-Audio-Dsp', JSON.stringify(dspHeader));
        return new Response(cached.body, {
          status: 200,
          headers: hitHeaders,
        });
      }
    } catch {
      // Cache lookup failure is non-fatal
    }
  }

  try {
    let lastError = '';
    let selectedModel = '';
    let selectedTransport = '';
    let result: TtsSynthesisResult = { ok: false, status: 503 };

    for (const candidate of ttsModelChain) {
      result =
        candidate.transport === 'live'
          ? await requestGeminiLiveTts(apiKey, candidate.model, text, voiceName, directorPrompt)
          : await requestGeminiUnaryTts(
              apiKey,
              candidate.model,
              text,
              voiceName,
              directorPrompt,
              candidate.useSpeechMetadata,
            );

      if (result.ok && result.wavBytes && result.wavBytes.byteLength > 44) {
        selectedModel = candidate.model;
        selectedTransport = candidate.transport;
        break;
      }

      lastError = `${candidate.model}:${result.status}`;
      if (result.status === 401) break;
    }

    if (!result.ok || !result.wavBytes || result.wavBytes.byteLength <= 44) {
      return jsonResponse(
        {
          fallbackToBrowserTTS: true,
          diagnosticCode: lastError || 'TTS_FAILED',
          error: 'سرویس صوتی جمینای در دسترس نیست.',
        },
        503,
      );
    }

    const audioBody = result.wavBytes.slice().buffer;
    const responseHeaders = {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'public, max-age=604800',
      'X-Voice-Preset': 'gemini-kawaii-light',
      'X-TTS-Model': selectedModel,
      'X-TTS-Transport': selectedTransport,
      'X-TTS-Cache': 'MISS',
      'X-Audio-Dsp': JSON.stringify(dspHeader),
    };

    const response = new Response(audioBody, {
      status: 200,
      headers: responseHeaders,
    });

    if (edgeCache) {
      const putPromise = edgeCache.put(cacheReq, response.clone()).catch(() => undefined);
      if (context.waitUntil) {
        context.waitUntil(putPromise);
      } else {
        await putPromise;
      }
    }

    return response;
  } catch {
    return jsonResponse(
      {
        fallbackToBrowserTTS: true,
        error: 'خطا در برقراری ارتباط با سرویس صوتی جمینای.',
      },
      503,
    );
  }
}
