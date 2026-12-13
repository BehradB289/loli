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

export interface WorkerEnv {
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  GEMINI_API_KEY?: string;
  TTS_VOICE_NAME?: string;
  ASSETS?: { fetch: (input: RequestInfo | URL) => Promise<Response> };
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/api/chat') {
      if (request.method === 'OPTIONS') return chatOptions();
      if (request.method === 'POST') return chatPost({ request, env });
      return methodNotAllowed();
    }

    if (pathname === '/api/tts') {
      if (request.method === 'OPTIONS') return ttsOptions();
      if (request.method === 'POST') return ttsPost({ request, env });
      return methodNotAllowed();
    }

    if (pathname === '/api/stt') {
      if (request.method === 'OPTIONS') return sttOptions();
      if (request.method === 'POST') return sttPost({ request, env });
      return methodNotAllowed();
    }

    if (pathname === '/api/health') {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
