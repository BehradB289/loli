export type TtsTransport = 'live' | 'generateContent';

export interface TtsCandidate {
  model: string;
  transport: TtsTransport;
  useSpeechMetadata: boolean;
}

export const DEFAULT_LIVE_TTS_MODEL = 'gemini-4-live';
export const DEFAULT_TTS_VOICE = 'Leda';
export const DEFAULT_TTS_SPEED = 1.03;

export const DEFAULT_TTS_MODEL_CHAIN: ReadonlyArray<TtsCandidate> = [
  // Primary: Unlimited RPM & Unlimited RPD Live API native audio models
  { model: 'gemini-4-live', transport: 'live', useSpeechMetadata: false },
  { model: 'gemini-2.5-flash-native-audio-preview-12-2025', transport: 'live', useSpeechMetadata: false },
  // Automatic fallback: Standard unary TTS models if Live API ever errors
  { model: 'gemini-3.8-flash-lite-tts', transport: 'generateContent', useSpeechMetadata: true },
  { model: 'gemini-3.8-flash-tts', transport: 'generateContent', useSpeechMetadata: true },
  { model: 'gemini-2.5-flash-preview-tts', transport: 'generateContent', useSpeechMetadata: false },
];

export const DEFAULT_GEMINI_CHAT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
] as const;

const SAFE_MODEL_RE = /^[a-zA-Z0-9._-]{2,80}$/;

/**
 * Strip optional "models/" prefix and validate model identifier characters.
 */
export function normalizeModelId(raw?: string): string {
  if (!raw) return '';
  const stripped = raw.trim().replace(/^models\//i, '');
  return SAFE_MODEL_RE.test(stripped) ? stripped : '';
}

/**
 * Classify whether a Gemini model ID uses the Live API WebSocket transport
 * (BidiGenerateContent) or the unary generateContent TTS endpoint.
 */
export function detectTtsTransport(model: string): TtsTransport {
  return /(?:^|[-_.])(live|native-audio)(?:[-_.]|$)/i.test(model) ? 'live' : 'generateContent';
}

/**
 * Build the ordered TTS failover chain, prioritizing an explicit env TTS_MODEL
 * (if valid) followed by Unlimited-RPD Live API models and standard TTS fallbacks.
 */
export function buildTtsModelChain(envModelRaw?: string): TtsCandidate[] {
  const custom = normalizeModelId(envModelRaw);
  const chain: TtsCandidate[] = [];

  if (custom) {
    const transport = detectTtsTransport(custom);
    if (transport === 'live') {
      chain.push({ model: custom, transport: 'live', useSpeechMetadata: false });
    } else {
      const preferMetadata = !/2\.5/i.test(custom);
      chain.push({ model: custom, transport: 'generateContent', useSpeechMetadata: preferMetadata });
      if (preferMetadata) {
        chain.push({ model: custom, transport: 'generateContent', useSpeechMetadata: false });
      }
    }
  }

  for (const item of DEFAULT_TTS_MODEL_CHAIN) {
    if (
      !chain.some(
        (c) =>
          c.model === item.model &&
          c.transport === item.transport &&
          c.useSpeechMetadata === item.useSpeechMetadata,
      )
    ) {
      chain.push(item);
    }
  }

  return chain;
}

/**
 * Build the ordered Gemini fallback chat model chain, honoring an optional
 * GEMINI_CHAT_MODEL override from Cloudflare Dashboard / env.
 */
export function buildGeminiChatModelChain(envModelRaw?: string): string[] {
  const custom = normalizeModelId(envModelRaw);
  const chain: string[] = [];
  if (custom) chain.push(custom);
  for (const model of DEFAULT_GEMINI_CHAT_MODELS) {
    if (!chain.includes(model)) chain.push(model);
  }
  return chain;
}

/**
 * Strict verbatim narrator system instruction so a conversational Live API model
 * behaves like a pure Persian voice actor without adding replies or filler words.
 */
export function buildLiveTtsSystemInstruction(directorPrompt: string): string {
  return [
    'You are a strict verbatim Persian (Farsi) voice-over narrator for an anime presenter named Luna.',
    `Voice style direction: ${directorPrompt}`,
    'MANDATORY RULES:',
    '1. Speak ONLY the exact Persian text inside <speak>...</speak> word-for-word.',
    '2. NEVER answer questions in the text, NEVER greet the user unless the greeting is inside <speak>, and NEVER add any extra commentary, intro, or outro.',
    '3. Keep the tone natural, warm, bright, cute, and fluent in colloquial Persian.',
    '4. Stop speaking immediately after finishing the final word inside <speak>...</speak>.',
  ].join('\n');
}

export function wrapLiveSpeakTurn(text: string): string {
  const clean = text.replace(/<\/?speak>/gi, '').trim();
  return `<speak>${clean}</speak>`;
}

/**
 * Detect if a base URL points to a raw IPv4 literal (e.g. http://16.192.220.89:20128/v1),
 * which Cloudflare Workers outbound fetch frequently blocks or drops.
 */
export function isRawIpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Synchronous deterministic 96-bit fingerprint for edge/memory TTS audio caching.
 */
export function buildTtsCacheKey(params: {
  modelScope: string;
  voiceName: string;
  speed: number;
  directorPrompt: string;
  text: string;
}): string {
  const payload = [
    'v2',
    params.modelScope.trim().toLowerCase(),
    params.voiceName.trim().toLowerCase(),
    params.speed.toFixed(2),
    params.directorPrompt.trim(),
    params.text.trim(),
  ].join('\u001f');

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  let h3 = 5381;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = (((h3 << 5) + h3) ^ ch) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${h3.toString(16).padStart(8, '0')}-${payload.length}`;
}

export function parseSampleRate(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  return match ? Number(match[1]) || 24000 : 24000;
}

/**
 * Concatenate one or more raw 16-bit LE mono PCM chunks into a standard RIFF/WAVE file.
 * If a single chunk is already a valid RIFF WAV container, returns it unchanged.
 */
export function wrapPcmChunksToWav(chunks: Uint8Array[], sampleRate = 24000): Uint8Array {
  if (chunks.length === 1) {
    const first = chunks[0];
    if (
      first.length >= 12 &&
      first[0] === 0x52 &&
      first[1] === 0x49 &&
      first[2] === 0x46 &&
      first[3] === 0x46
    ) {
      return first;
    }
  }

  let dataSize = 0;
  for (const chunk of chunks) {
    dataSize += chunk.byteLength;
  }

  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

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

  let offset = 44;
  for (const chunk of chunks) {
    wav.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return wav;
}
