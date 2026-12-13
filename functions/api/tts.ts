import type { CharacterConfig } from '../../src/types/presenter';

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
}

const DEFAULT_TTS_MODEL_CHAIN: ReadonlyArray<{ model: string; useSpeechMetadata: boolean }> = [
  { model: 'gemini-3.8-flash-tts', useSpeechMetadata: true },
  { model: 'gemini-3.8-flash-lite-tts', useSpeechMetadata: true },
  { model: 'gemini-3.8-flash-lite-tts', useSpeechMetadata: false },
  { model: 'gemini-2.5-flash-preview-tts', useSpeechMetadata: false },
];

const SAFE_MODEL_RE = /^[a-zA-Z0-9._-]{2,80}$/;

function buildTtsModelChain(envModelRaw?: string): Array<{ model: string; useSpeechMetadata: boolean }> {
  const custom = envModelRaw?.trim() || '';
  const chain: Array<{ model: string; useSpeechMetadata: boolean }> = [];
  if (custom && SAFE_MODEL_RE.test(custom)) {
    const preferMetadata = !/2\.5/i.test(custom);
    chain.push({ model: custom, useSpeechMetadata: preferMetadata });
    if (preferMetadata) {
      chain.push({ model: custom, useSpeechMetadata: false });
    }
  }
  for (const item of DEFAULT_TTS_MODEL_CHAIN) {
    if (!chain.some((c) => c.model === item.model && c.useSpeechMetadata === item.useSpeechMetadata)) {
      chain.push(item);
    }
  }
  return chain;
}

const CHOSEN_VOICE = 'Leda';
const CHOSEN_SPEED = 1.03;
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

function parseSampleRate(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  return match ? Number(match[1]) || 24000 : 24000;
}

function geminiAudioToWavBytes(base64Data: string, mimeType?: string): Uint8Array {
  const rawBytes = base64ToUint8Array(base64Data);
  const isAlreadyWav =
    rawBytes.length >= 12 &&
    rawBytes[0] === 0x52 &&
    rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 &&
    rawBytes[3] === 0x46;

  if (isAlreadyWav || mimeType?.toLowerCase().includes('audio/wav')) {
    return rawBytes;
  }

  const sampleRate = parseSampleRate(mimeType);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = rawBytes.length;

  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  wav.set(rawBytes, 44);

  return wav;
}

async function requestGeminiTts(
  apiKey: string,
  model: string,
  text: string,
  voiceName: string,
  directorPrompt: string,
  useSpeechMetadata: boolean,
): Promise<{ ok: boolean; status: number; data?: string; mimeType?: string; error?: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const parts = useSpeechMetadata
    ? [{ text, speechMetadata: { style: directorPrompt } }]
    : [{ text: `${directorPrompt}\n\n${text}` }];

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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

  return {
    ok: true,
    status: 200,
    data: audioPart.inlineData.data,
    mimeType: audioPart.inlineData.mimeType,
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

  const voiceName = envVoice || reqBody.voiceName || character.voiceName || CHOSEN_VOICE;
  const directorPrompt = envPrompt || reqBody.directorPrompt || character.voiceDirectorPrompt || DIRECTOR_PROMPT;
  const speed =
    (Number.isFinite(envSpeed) && envSpeed > 0.5 && envSpeed < 2.0 ? envSpeed : null) ||
    Number(reqBody.speakingRate ?? character.speakingRate ?? CHOSEN_SPEED) ||
    CHOSEN_SPEED;

  const ttsModelChain = buildTtsModelChain(context.env.TTS_MODEL);

  try {
    let lastError = '';
    let selectedModel = '';
    let result: { ok: boolean; status: number; data?: string; mimeType?: string; error?: string } = {
      ok: false,
      status: 503,
    };

    for (const candidate of ttsModelChain) {
      result = await requestGeminiTts(
        apiKey,
        candidate.model,
        text,
        voiceName,
        directorPrompt,
        candidate.useSpeechMetadata,
      );
      if (result.ok && result.data) {
        selectedModel = candidate.model;
        break;
      }
      lastError = `${candidate.model}:${result.status}`;
      if (result.status === 401 || result.status === 403) break;
    }

    if (!result.ok || !result.data) {
      return jsonResponse(
        {
          fallbackToBrowserTTS: true,
          diagnosticCode: lastError || 'TTS_FAILED',
          error: 'سرویس صوتی جمینای در دسترس نیست.',
        },
        503,
      );
    }

    const wavBytes = geminiAudioToWavBytes(result.data, result.mimeType);
    const dspHeader = {
      speed,
      warmthDb: character.audioDsp?.warmthDb ?? 0.5,
      clarityDb: character.audioDsp?.clarityGainDb ?? 1.5,
      airDb: character.audioDsp?.airDb ?? 2.5,
    };

    return new Response(wavBytes.slice().buffer, {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Cache-Control': 'public, max-age=86400',
        'X-Voice-Preset': 'gemini-kawaii-light',
        'X-TTS-Model': selectedModel,
        'X-Audio-Dsp': JSON.stringify(dspHeader),
      },
    });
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
