import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiChatModelChain,
  buildLiveTtsSystemInstruction,
  buildTtsCacheKey,
  buildTtsModelChain,
  detectTtsTransport,
  isRawIpUrl,
  normalizeModelId,
  wrapLiveSpeakTurn,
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

test('buildTtsModelChain defaults to Unlimited-RPD Live API first with standard TTS fallbacks', () => {
  const chain = buildTtsModelChain();
  assert.equal(chain[0].model, 'gemini-4-live');
  assert.equal(chain[0].transport, 'live');
  assert.equal(chain[1].transport, 'live');
  assert.ok(chain.some((c) => c.transport === 'generateContent' && c.model === 'gemini-3.8-flash-lite-tts'));
});

test('buildTtsModelChain prioritizes valid Cloudflare Dashboard override without duplicates', () => {
  const liveOverride = buildTtsModelChain('models/gemini-3.8-live');
  assert.equal(liveOverride[0].model, 'gemini-3.8-live');
  assert.equal(liveOverride[0].transport, 'live');
  assert.equal(liveOverride[1].model, 'gemini-4-live');

  const standardOverride = buildTtsModelChain('gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[0].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[0].transport, 'generateContent');
  assert.equal(standardOverride[0].useSpeechMetadata, true);
  assert.equal(standardOverride[1].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(standardOverride[1].useSpeechMetadata, false);
  // Ensure no duplicate exact entries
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
    modelScope: 'gemini-4-live',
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

test('wrapPcmChunksToWav builds a valid 24kHz mono 16-bit RIFF WAV header from multiple PCM chunks', () => {
  const c1 = new Uint8Array([1, 2, 3, 4]);
  const c2 = new Uint8Array([5, 6, 7, 8, 9, 10]);
  const wav = wrapPcmChunksToWav([c1, c2], 24000);

  assert.equal(wav.byteLength, 44 + 10);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(view.getUint32(4, true), 36 + 10);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(40, true), 10);
  assert.deepEqual(Array.from(wav.slice(44)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('wrapPcmChunksToWav returns an existing RIFF WAV untouched', () => {
  const existing = wrapPcmChunksToWav([new Uint8Array([11, 22, 33, 44])], 24000);
  const passthrough = wrapPcmChunksToWav([existing], 24000);
  assert.equal(passthrough, existing);
});

test('isRawIpUrl detects raw IPv4 URLs vs domain URLs', () => {
  assert.equal(isRawIpUrl('http://16.192.220.89:20128/v1'), true);
  assert.equal(isRawIpUrl('https://router.example.com/v1'), false);
  assert.equal(isRawIpUrl('not-a-url'), false);
});

test('wrapLiveSpeakTurn strips nested speak tags and buildLiveTtsSystemInstruction enforces verbatim mode', () => {
  assert.equal(wrapLiveSpeakTurn('سلام <speak>لونا</speak>'), '<speak>سلام لونا</speak>');
  const instruction = buildLiveTtsSystemInstruction('Cute airy voice');
  assert.ok(instruction.includes('Cute airy voice'));
  assert.ok(instruction.includes('<speak>'));
});
