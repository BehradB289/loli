import {
  onRequestOptions as chatOptions,
  onRequestPost as chatPost,
} from './functions/api/chat';
import {
  onRequestOptions as ttsOptions,
  onRequestPost as ttsPost,
} from './functions/api/tts';
import {
  onRequestOptions as sttOptions,
  onRequestPost as sttPost,
} from './functions/api/stt';
import {
  buildGeminiChatModelChain,
  buildTtsModelChain,
  DEFAULT_LIVE_TTS_MODEL,
  DEFAULT_TTS_VOICE,
  isRawIpUrl,
} from './src/lib/ttsRouting';

export interface WorkerEnv {
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_CHAT_MODEL?: string;
  TTS_MODEL?: string;
  TTS_VOICE_NAME?: string;
  TTS_SPEED?: string;
  TTS_DIRECTOR_PROMPT?: string;
  STT_MODEL?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
}

interface WorkerExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

function methodNotAllowed(): Response {
  return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Allow: 'POST, OPTIONS',
    },
  });
}

async function handleHealth(request: Request, env: WorkerEnv): Promise<Response> {
  let knowledgeChunks = 0;
  let itemsCount = 0;
  if (env.ASSETS) {
    try {
      const [kRes, iRes] = await Promise.all([
        env.ASSETS.fetch(new Request(new URL('/knowledge-index.json', request.url))),
        env.ASSETS.fetch(new Request(new URL('/items.json', request.url))),
      ]);
      if (kRes.ok) {
        const kData = (await kRes.json()) as { totalChunks?: number; chunks?: unknown[] };
        knowledgeChunks = kData.totalChunks ?? kData.chunks?.length ?? 0;
      }
      if (iRes.ok) {
        const iData = (await iRes.json()) as unknown[];
        itemsCount = Array.isArray(iData) ? iData.length : 0;
      }
    } catch {
      // Non-fatal
    }
  }

  const llmBaseUrl = (env.LLM_BASE_URL?.trim() || 'http://16.192.220.89:20128/v1').replace(/\/$/, '');
  const ttsChain = buildTtsModelChain(env.TTS_MODEL);
  const geminiChatChain = buildGeminiChatModelChain(env.GEMINI_CHAT_MODEL);

  return new Response(
    JSON.stringify({
      ok: true,
      hasLlmKey: Boolean(env.LLM_API_KEY?.trim() && env.LLM_API_KEY.trim() !== 'YOUR_LLM_API_KEY'),
      hasGeminiKey: Boolean(env.GEMINI_API_KEY?.trim() && env.GEMINI_API_KEY.trim() !== 'MY_GEMINI_API_KEY'),
      hasAssets: Boolean(env.ASSETS),
      activeConfig: {
        llmBaseUrl,
        isRawIpLlmUrl: isRawIpUrl(llmBaseUrl),
        llmModel: env.LLM_MODEL?.trim() || 'b2-reader-combo',
        geminiChatModel: geminiChatChain[0],
        ttsModel: ttsChain[0]?.model || DEFAULT_LIVE_TTS_MODEL,
        ttsTransport: ttsChain[0]?.transport || 'live',
        ttsVoiceName: env.TTS_VOICE_NAME?.trim() || DEFAULT_TTS_VOICE,
        ttsSpeed: env.TTS_SPEED?.trim() || '1.03',
        sttModel: env.STT_MODEL?.trim() || 'gemini-3.5-flash-lite',
      },
      knowledgeChunks,
      itemsCount,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx?: WorkerExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/api/chat') {
      if (request.method === 'OPTIONS') return chatOptions();
      if (request.method === 'POST') return chatPost({ request, env });
      return methodNotAllowed();
    }

    if (pathname === '/api/tts') {
      if (request.method === 'OPTIONS') return ttsOptions();
      if (request.method === 'POST') {
        return ttsPost({
          request,
          env,
          waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
        });
      }
      return methodNotAllowed();
    }

    if (pathname === '/api/stt') {
      if (request.method === 'OPTIONS') return sttOptions();
      if (request.method === 'POST') return sttPost({ request, env });
      return methodNotAllowed();
    }

    if (pathname === '/api/health') {
      return handleHealth(request, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
