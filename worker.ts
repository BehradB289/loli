import type { CharacterConfig, KnowledgeIndex, ShowcaseItem } from './src/types/presenter';
import {
  onRequestOptions as chatOptions,
  onRequestPost as chatPost,
  type ChatEnv,
} from './functions/api/chat';
import {
  onRequestOptions as ttsOptions,
  onRequestPost as ttsPost,
} from './functions/api/tts';
import {
  onRequestOptions as sttOptions,
  onRequestPost as sttPost,
} from './functions/api/stt';
import { loadPresenterContent } from './functions/lib/githubKnowledge';
import {
  buildLiveChatModelChain,
  buildTtsModelChain,
  DEFAULT_LIVE_CHAT_MODEL,
  DEFAULT_LIVE_TTS_MODEL,
  DEFAULT_TTS_VOICE,
} from './src/lib/ttsRouting';
import { parseGithubRepoSlug, sanitizeGithubBranch } from './src/lib/githubSync';

export interface WorkerEnv extends ChatEnv {
  TTS_MODEL?: string;
  STT_MODEL?: string;
}

interface WorkerExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

function methodNotAllowed(allow = 'POST, OPTIONS'): Response {
  return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Allow: allow,
    },
  });
}

async function readStaticAssetJson<T>(
  request: Request,
  env: WorkerEnv,
  assetPath: string,
  fallback: T,
): Promise<T> {
  if (!env.ASSETS) return fallback;
  try {
    const res = await env.ASSETS.fetch(new Request(new URL(assetPath, request.url)));
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

async function handleContent(request: Request, env: WorkerEnv): Promise<Response> {
  const [staticChar, staticItems, staticKnowledge] = await Promise.all([
    readStaticAssetJson<Partial<CharacterConfig>>(request, env, '/character.json', {}),
    readStaticAssetJson<ShowcaseItem[]>(request, env, '/items.json', []),
    readStaticAssetJson<KnowledgeIndex>(request, env, '/knowledge-index.json', {
      generatedAt: '',
      totalDocuments: 0,
      totalChunks: 0,
      chunks: [],
    }),
  ]);

  const content = await loadPresenterContent(env, {
    character: staticChar,
    items: staticItems,
    knowledgeIndex: staticKnowledge,
  });

  return new Response(
    JSON.stringify({
      character: content.character,
      items: content.items,
      source: content.source,
      fetchedAt: content.fetchedAt,
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=30',
      },
    },
  );
}

async function handleHealth(request: Request, env: WorkerEnv): Promise<Response> {
  const [staticChar, staticItems, staticKnowledge] = await Promise.all([
    readStaticAssetJson<Partial<CharacterConfig>>(request, env, '/character.json', {}),
    readStaticAssetJson<ShowcaseItem[]>(request, env, '/items.json', []),
    readStaticAssetJson<KnowledgeIndex>(request, env, '/knowledge-index.json', {
      generatedAt: '',
      totalDocuments: 0,
      totalChunks: 0,
      chunks: [],
    }),
  ]);

  const content = await loadPresenterContent(env, {
    character: staticChar,
    items: staticItems,
    knowledgeIndex: staticKnowledge,
  });

  const liveChatChain = buildLiveChatModelChain(env.LIVE_CHAT_MODEL);
  const ttsChain = buildTtsModelChain(env.TTS_MODEL);
  const parsedRepo = parseGithubRepoSlug(env.GITHUB_REPO);

  return new Response(
    JSON.stringify({
      ok: true,
      hasGeminiKey: Boolean(env.GEMINI_API_KEY?.trim() && env.GEMINI_API_KEY.trim() !== 'MY_GEMINI_API_KEY'),
      hasAssets: Boolean(env.ASSETS),
      githubSync: {
        enabled: Boolean(parsedRepo),
        repo: parsedRepo?.slug || null,
        branch: parsedRepo ? sanitizeGithubBranch(env.GITHUB_BRANCH) : null,
        hasGithubToken: Boolean(env.GITHUB_TOKEN?.trim()),
        activeSource: content.source,
      },
      activeConfig: {
        liveChatModel: liveChatChain[0] || DEFAULT_LIVE_CHAT_MODEL,
        ttsModel: ttsChain[0]?.model || DEFAULT_LIVE_TTS_MODEL,
        ttsTransport: ttsChain[0]?.transport || 'live',
        ttsVoiceName: env.TTS_VOICE_NAME?.trim() || DEFAULT_TTS_VOICE,
        ttsSpeed: env.TTS_SPEED?.trim() || '1.03',
        sttModel: env.STT_MODEL?.trim() || 'gemini-3.5-flash-lite',
      },
      knowledgeChunks: content.knowledgeIndex.totalChunks || content.knowledgeIndex.chunks?.length || 0,
      itemsCount: content.items.length,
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

    if (pathname === '/api/content') {
      if (request.method === 'GET') return handleContent(request, env);
      return methodNotAllowed('GET');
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
