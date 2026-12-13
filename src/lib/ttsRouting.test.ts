import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiChatModelChain,
  buildLiveChatModelChain,
  buildLiveTtsSystemInstruction,
  buildTtsCacheKey,
  buildTtsModelChain,
  buildVerbatimLiveTurn,
  detectTtsTransport,
  normalizeModelId,
  splitTtsChunks,
  uint8ArrayToBase64,
  wrapPcmChunksToWav,
} from './ttsRouting';

test('detectTtsTransport classifies Live API and standard TTS models accurately', () => {
  assert.equal(detectTtsTransport('gemini-4-live'), 'live');
  assert.equal(detectTtsTransport('gemini-3.8-live'), 'live');
  assert.equal(detectTtsTransport('gemini-2.5-flash-native-audio-preview-12-2025'), 'live');
  assert.equal(detectTtsTransport('gemini-3.8-flash-lite-tts'), 'generateContent');
  assert.equal(detectTtsTransport('gemini-3.8-flash-tts'), 'generateContent');
  assert.equal(detectTtsTransport('gemini-2.5-flash-preview-tts'), 'generateContent');
});

test('normalizeModelId strips models/ prefix and rejects unsafe characters', () => {
  assert.equal(normalizeModelId('models/gemini-4-live'), 'gemini-4-live');
  assert.equal(normalizeModelId('  gemini-3.8-flash-tts  '), 'gemini-3.8-flash-tts');
  assert.equal(normalizeModelId('bad model/with spaces'), '');
  assert.equal(normalizeModelId(''), '');
});

test('buildLiveChatModelChain defaults to 1M-TPM gemini-2.5 native audio then gemini-4-live', () => {
  const defaults = buildLiveChatModelChain();
  assert.deepEqual(defaults, [
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-4-live',
  ]);

  const override = buildLiveChatModelChain('models/gemini-3.8-live');
  assert.equal(override[0], 'gemini-3.8-live');
  assert.equal(override[1], 'gemini-2.5-flash-native-audio-preview-12-2025');

  // Ignores non-live model IDs for live chat chain
  const ignored = buildLiveChatModelChain('gemini-2.5-flash');
  assert.equal(ignored[0], 'gemini-2.5-flash-native-audio-preview-12-2025');
});

test('buildTtsModelChain defaults to zero-cutoff 2.5 native audio first with unary TTS fallbacks', () => {
  const chain = buildTtsModelChain();
  assert.equal(chain[0].model, 'gemini-2.5-flash-native-audio-preview-12-2025');
  assert.equal(chain[0].transport, 'live');
  assert.ok(chain.some((c) => c.transport === 'generateContent' && c.model === 'gemini-3.8-flash-lite-tts'));
});

test('buildTtsModelChain prioritizes valid Cloudflare Dashboard override without duplicates', () => {
  const liveOverride = buildTtsModelChain('models/gemini-3.8-live');
  assert.equal(liveOverride[0].model, 'gemini-3.8-live');
  assert.equal(liveOverride[0].transport, 'live');
  assert.equal(liveOverride[1].model, 'gemini-2.5-flash-native-audio-preview-12-2025');

  const standardOverride = buildTtsModelChain('gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[0].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[0].transport, 'generateContent');
  assert.equal(standardOverride[0].useSpeechMetadata, true);
  assert.equal(standardOverride[1].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[1].useSpeechMetadata, false);
  const keys = standardOverride.map((c) => `${c.model}:${c.transport}:${c.useSpeechMetadata}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('buildGeminiChatModelChain honors custom override and keeps defaults', () => {
  const chain = buildGeminiChatModelChain('gemini-3.5-flash-lite');
  assert.equal(chain[0], 'gemini-3.5-flash-lite');
  assert.ok(chain.includes('gemini-4-hydrogen'));
  assert.equal(new Set(chain).size, chain.length);
});

test('buildTtsCacheKey changes whenever model, voice, speed, or text changes', () => {
  const base = {
    modelScope: 'gemini-2.5-flash-native-audio-preview-12-2025',
    voiceName: 'Leda',
    speed: 1.03,
    directorPrompt: 'Cute Persian',
    text: 'سلام من لونا هستم',
  };
  const k1 = buildTtsCacheKey(base);
  const k2 = buildTtsCacheKey({ ...base });
  const kVoice = buildTtsCacheKey({ ...base, voiceName: 'Kore' });
  const kModel = buildTtsCacheKey({ ...base, modelScope: 'gemini-3.8-flash-tts' });
  const kText = buildTtsCacheKey({ ...base, text: 'سلام دنیا' });

  assert.equal(k1, k2);
  assert.notEqual(k1, kVoice);
  assert.notEqual(k1, kModel);
  assert.notEqual(k1, kText);
});

test('wrapPcmChunksToWav builds a valid 24kHz mono 16-bit RIFF WAV header with default 350ms silence tail', () => {
  const c1 = new Uint8Array([1, 2, 3, 4]);
  const c2 = new Uint8Array([5, 6, 7, 8, 9, 10]);
  const wav = wrapPcmChunksToWav([c1, c2], 24000, 0);

  assert.equal(wav.byteLength, 44 + 10);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(view.getUint32(4, true), 36 + 10);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(40, true), 10);
  assert.deepEqual(Array.from(wav.slice(44)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const padded = wrapPcmChunksToWav([c1, c2], 24000);
  // 350ms at 24kHz 16-bit mono = 8400 samples = 16800 bytes
  assert.equal(padded.byteLength, 44 + 10 + 16800);
  assert.equal(padded[padded.byteLength - 1], 0);
  assert.equal(padded[padded.byteLength - 2], 0);
});

test('wrapPcmChunksToWav returns an existing RIFF WAV untouched', () => {
  const existing = wrapPcmChunksToWav([new Uint8Array([11, 22, 33, 44])], 24000, 0);
  const passthrough = wrapPcmChunksToWav([existing], 24000);
  assert.equal(passthrough, existing);
});

test('splitTtsChunks keeps short replies unified and splits long Persian replies smoothly', () => {
  const shortReply = 'سلام! من لونا هستم. خیلی خوشحالم که اینجایی و می‌تونم کمکت کنم.';
  assert.deepEqual(splitTtsChunks(shortReply, 220), [shortReply]);

  const longReply =
    'سلام خیلی خوش اومدی به دنیای هوشمند ما! پروژه اول ما یک سامانه پردازش ابری فوق‌سریع روی کلادفلر هست که بدون هیچ تأخیری به کاربرها جواب می‌ده. پروژه دوم هم پایگاه دانش خودکار هست که فایل‌های پی‌دی‌اف و ورد رو مستقیم می‌خونه و حافظه لونا رو به‌روز نگه می‌داره.';
  const chunks = splitTtsChunks(longReply, 170);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(' '), longReply);
});

test('buildVerbatimLiveTurn strips speak tags and uses clean verbatim prefix', () => {
  assert.equal(buildVerbatimLiveTurn('سلام <speak>لونا</speak>'), 'Read verbatim in Persian: سلام لونا');
  const instruction = buildLiveTtsSystemInstruction('Cute airy voice');
  assert.ok(instruction.includes('Cute airy voice'));
  assert.ok(instruction.includes('Read verbatim in Persian:'));
  assert.ok(!instruction.includes('<speak>'));
});

test('uint8ArrayToBase64 encodes WAV bytes accurately', () => {
  const wav = wrapPcmChunksToWav([new Uint8Array([1, 2, 3, 4])], 24000, 0);
  const b64 = uint8ArrayToBase64(wav);
  assert.equal(Buffer.from(b64, 'base64').toString('ascii', 0, 4), 'RIFF');
  assert.equal(Buffer.from(b64, 'base64').byteLength, wav.byteLength);
});
