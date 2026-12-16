import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_PROXY_API_KEY,
  GEMINI_PROXY_BASE_URL,
  buildGeminiGenerateContentUrl,
  buildGeminiProxyHeaders,
  resolvePublicAssetUrl,
} from './geminiProxy';
import {
  sendChatViaGeminiProxy,
  synthesizeSpeechViaGeminiProxy,
  transcribeAudioViaGeminiProxy,
} from './geminiServices';
import { uint8ArrayToBase64 } from './ttsRouting';

test('buildGeminiGenerateContentUrl targets Deno proxy without ?key= query param', () => {
  const url = buildGeminiGenerateContentUrl('gemini-4-hydrogen');
  assert.equal(
    url,
    `${GEMINI_PROXY_BASE_URL}/v1beta/models/gemini-4-hydrogen:generateContent`,
  );
  assert.equal(url.includes('?key='), false);
});

test('buildGeminiGenerateContentUrl strips models/ prefix and trailing slash', () => {
  const url = buildGeminiGenerateContentUrl(
    'models/gemini-3.8-flash-lite-tts',
    'https://zesty-terrapin-8641.behradb2xbox.deno.net/',
  );
  assert.equal(
    url,
    'https://zesty-terrapin-8641.behradb2xbox.deno.net/v1beta/models/gemini-3.8-flash-lite-tts:generateContent',
  );
});

test('buildGeminiProxyHeaders injects exact x-goog-api-key header', () => {
  const headers = buildGeminiProxyHeaders();
  assert.equal(headers['Content-Type'], 'application/json');
  assert.equal(headers['x-goog-api-key'], GEMINI_PROXY_API_KEY);
});

test('resolvePublicAssetUrl safely resolves across root, relative ./, and GitHub Pages subpath bases', () => {
  assert.equal(resolvePublicAssetUrl('avatar.vrm', './'), './avatar.vrm');
  assert.equal(resolvePublicAssetUrl('/avatar.vrm', './'), './avatar.vrm');
  assert.equal(resolvePublicAssetUrl('knowledge-index.json', '/my-repo/'), '/my-repo/knowledge-index.json');
  assert.equal(resolvePublicAssetUrl('/character.json', '/'), '/character.json');
});

test('sendChatViaGeminiProxy prioritizes fast gemini-3.5-flash-lite (MINIMAL) before gemini-4-hydrogen (LOW) and hides model identity', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, headers, body });

    if (url.includes('gemini-3.5-flash-lite')) {
      return new Response(JSON.stringify({ error: 'rate limit' }), { status: 429 });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: '{"reply":"اژدرخان همراه پژوهشی شماست.","suggestions":[]}' }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const result = await sendChatViaGeminiProxy({
    message: 'اژدرخان کیست؟',
    character: {
      systemPrompt: 'تو اژدرخان هستی.',
      noKnowledgeReply: 'اطلاعاتی ثبت نشده.',
    },
    items: [],
    knowledgeIndex: {
      generatedAt: '2026-01-01',
      totalDocuments: 1,
      totalChunks: 1,
      chunks: [
        {
          id: 'c1',
          source: 'guide.md',
          sourceType: 'md',
          title: 'معرفی اژدرخان',
          text: 'اژدرخان همراه هوشمند پژوهش و دانش است.',
          tokens: ['اژدرخان', 'همراه', 'پژوهش', 'دانش'],
        },
      ],
    },
    fetchImpl: mockFetch,
  });

  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith('/v1beta/models/gemini-3.5-flash-lite:generateContent'));
  assert.ok(calls[1].url.endsWith('/v1beta/models/gemini-4-hydrogen:generateContent'));
  assert.deepEqual(calls[0].body.generationConfig, {
    responseMimeType: 'application/json',
    thinkingConfig: { thinkingLevel: 'MINIMAL' },
  });
  assert.deepEqual(calls[1].body.generationConfig, {
    responseMimeType: 'application/json',
    thinkingConfig: { thinkingLevel: 'LOW' },
  });
  const sysText = JSON.stringify(calls[0].body.systemInstruction);
  assert.ok(sysText.includes('قانون هویت'));
  assert.equal(calls[0].headers['x-goog-api-key'], GEMINI_PROXY_API_KEY);
  assert.equal(calls[0].url.includes('?key='), false);
  assert.equal(result.reply, 'اژدرخان همراه پژوهشی شماست.');
  assert.equal(result.provider, 'gemini-4-hydrogen');
  assert.deepEqual(result.sources, ['guide.md']);
});

test('synthesizeSpeechViaGeminiProxy wraps raw PCM into RIFF WAV with 350ms trailing silence', async () => {
  const pcmBytes = new Uint8Array(4800); // 100ms @ 24kHz 16-bit mono
  const pcmBase64 = uint8ArrayToBase64(pcmBytes);

  const calls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('gemini-3.8-flash-lite-tts') || url.includes('gemini-3.8-flash-tts')) {
      return new Response('unavailable', { status: 503 });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/L16;codec=pcm;rate=24000',
                    data: pcmBase64,
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const res = await synthesizeSpeechViaGeminiProxy({
    text: 'سلام پژوهشگر عزیز',
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.model, 'gemini-2.5-flash-preview-tts');
  assert.equal(calls.length, 3);
  assert.ok(res.wavBuffer);
  const view = new Uint8Array(res.wavBuffer);
  // RIFF header
  assert.equal(String.fromCharCode(view[0], view[1], view[2], view[3]), 'RIFF');
  // 44 header + 4800 pcm + 16800 (350ms @ 24kHz * 2 bytes)
  assert.equal(view.byteLength, 44 + 4800 + 16800);
});

test('transcribeAudioViaGeminiProxy sends inline base64 audio to STT model chain and normalizes Persian', async () => {
  const audioBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm;codecs=opus' });
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('items.json') || url.includes('character.json') || url.includes('knowledge-index.json')) {
      return new Response('[]', { status: 200 });
    }
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: 'سلام اژدرخان عزيز كجايى' }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const res = await transcribeAudioViaGeminiProxy({
    audioBlob,
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(res.transcript, 'سلام اژدرخان عزیز کجایی');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['x-goog-api-key'], GEMINI_PROXY_API_KEY);
});
