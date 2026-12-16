export type TtsTransport = 'live' | 'generateContent';

export interface TtsCandidate {
  model: string;
  transport: TtsTransport;
  useSpeechMetadata: boolean;
}

export const DEFAULT_LIVE_CHAT_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';
export const DEFAULT_LIVE_TTS_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';
export const DEFAULT_TTS_VOICE = 'Charon';
export const DEFAULT_TTS_SPEED = 1.0;
export const DEFAULT_TRAILING_SILENCE_MS = 350;

export const DEFAULT_LIVE_CHAT_MODELS = [
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-4-live',
] as const;

export const DEFAULT_TTS_MODEL_CHAIN: ReadonlyArray<TtsCandidate> = [
  // Primary: Unlimited RPM/RPD + 1M TPM Native Audio model — verified 100% verbatim Persian with zero trailing cutoff
  { model: 'gemini-2.5-flash-native-audio-preview-12-2025', transport: 'live', useSpeechMetadata: false },
  // Automatic fallback: Standard unary TTS models if Live API ever errors
  { model: 'gemini-3.8-flash-lite-tts', transport: 'generateContent', useSpeechMetadata: true },
  { model: 'gemini-3.8-flash-tts', transport: 'generateContent', useSpeechMetadata: true },
  { model: 'gemini-2.5-flash-preview-tts', transport: 'generateContent', useSpeechMetadata: false },
];

export const DEFAULT_GEMINI_TEXT_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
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
 * Build the ordered Unified Live Chat (Brain + Voice) model chain,
 * prioritizing an explicit Cloudflare LIVE_CHAT_MODEL override.
 */
export function buildLiveChatModelChain(envModelRaw?: string): string[] {
  const custom = normalizeModelId(envModelRaw);
  const chain: string[] = [];
  if (custom && detectTtsTransport(custom) === 'live') {
    chain.push(custom);
  }
  for (const model of DEFAULT_LIVE_CHAT_MODELS) {
    if (!chain.includes(model)) chain.push(model);
  }
  return chain;
}

/**
 * Build the ordered TTS failover chain, prioritizing an explicit env TTS_MODEL
 * (if valid) followed by Unlimited-RPD native audio Live API and standard TTS fallbacks.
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
 * Build the ordered Gemini text fallback chat model chain (used only if Live API fails).
 */
export function buildGeminiChatModelChain(envModelRaw?: string): string[] {
  const custom = normalizeModelId(envModelRaw);
  const chain: string[] = [];
  if (custom) chain.push(custom);
  for (const model of DEFAULT_GEMINI_TEXT_FALLBACK_MODELS) {
    if (!chain.includes(model)) chain.push(model);
  }
  return chain;
}

/**
 * Clean verbatim narrator system instruction without XML tags (prevents Live API
 * from replying conversationally or truncating the final syllable).
 */
export function buildLiveTtsSystemInstruction(directorPrompt: string): string {
  return [
    'You are a strict verbatim Persian (Farsi) male voice actor for a warm, dignified gentleman scholar named Ajdarkhan.',
    `Voice style direction: ${directorPrompt}`,
    'MANDATORY RULES:',
    '1. Read aloud ONLY the exact Persian text after "Read verbatim in Persian:", word-for-word, completely through the very last syllable.',
    '2. NEVER answer questions in the text, NEVER add greetings or commentary, and NEVER skip or shorten the ending.',
    '3. Keep the delivery natural, warm, bright, cute, and fluent in colloquial Persian.',
  ].join('\n');
}

export function buildVerbatimLiveTurn(text: string): string {
  const clean = text.replace(/<\/?speak>/gi, '').replace(/\s+/g, ' ').trim();
  return `Read verbatim in Persian: ${clean}`;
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
    'v3',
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
 * Group Persian text into smooth speech chunks sized for Live API streaming
 * (avoids choppy 1-clause splits AND prevents ultra-long turns from timing out).
 */
export function splitTtsChunks(text: string, maxChunkChars = 220): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkChars) return [cleaned];

  const rawSentences = cleaned
    .split(/(?<=[.!؟?!؛\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSentences.length <= 1) {
    const clauses = cleaned
      .split(/(?<=[،,])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (clauses.length > 1) {
      return packPieces(clauses, maxChunkChars);
    }
    const words = cleaned.split(' ');
    return packPieces(words, maxChunkChars);
  }

  return packPieces(rawSentences, maxChunkChars);
}

function packPieces(pieces: string[], maxChars: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (!current) {
      current = piece;
    } else if (current.length + 1 + piece.length <= maxChars) {
      current = `${current} ${piece}`;
    } else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Concatenate one or more raw 16-bit LE mono PCM chunks into a standard RIFF/WAVE file.
 * Appends trailing silence (default 350ms) so browser and Bluetooth audio hardware
 * never clip the final Persian syllable or consonant.
 * If a single chunk is already a valid RIFF WAV container, returns it unchanged.
 */
export function wrapPcmChunksToWav(
  chunks: Uint8Array[],
  sampleRate = 24000,
  trailingSilenceMs = DEFAULT_TRAILING_SILENCE_MS,
): Uint8Array {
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

  let pcmSize = 0;
  for (const chunk of chunks) {
    pcmSize += chunk.byteLength;
  }

  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const padSamples = Math.max(0, Math.round((sampleRate * trailingSilenceMs) / 1000));
  const padBytes = padSamples * blockAlign;
  const dataSize = pcmSize + padBytes;
  const byteRate = sampleRate * blockAlign;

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

/**
 * Stack-safe Uint8Array -> Base64 encoder compatible with Cloudflare Workers and Node.js.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
