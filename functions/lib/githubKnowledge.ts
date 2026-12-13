import type {
  CharacterConfig,
  KnowledgeChunk,
  KnowledgeIndex,
  ShowcaseItem,
} from '../../src/types/presenter';
import {
  chunkMarkdownText,
  mergeKnowledgeIndexes,
  parseGithubRepoSlug,
  sanitizeGithubBranch,
} from '../../src/lib/githubSync';

export interface GithubSyncEnv {
  GITHUB_REPO?: string;
  GITHUB_TOKEN?: string;
  GITHUB_BRANCH?: string;
}

export interface LoadedPresenterContent {
  character: Partial<CharacterConfig>;
  items: ShowcaseItem[];
  knowledgeIndex: KnowledgeIndex;
  source: 'github-live' | 'bundled';
  fetchedAt: string;
}

interface StaticFallbacks {
  character: Partial<CharacterConfig>;
  items: ShowcaseItem[];
  knowledgeIndex: KnowledgeIndex;
}

const CACHE_TTL_MS = 60_000;
const liveContentCache = new Map<string, { expiresAt: number; data: LoadedPresenterContent }>();

function buildGithubHeaders(token?: string, raw = true): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'luna-persian-3d-presenter',
    Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const cleanToken = token?.trim();
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }
  return headers;
}

async function fetchGithubRawText(
  slug: string,
  branch: string,
  filePath: string,
  token?: string,
  timeoutMs = 5500,
): Promise<string | null> {
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = `https://api.github.com/repos/${slug}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: buildGithubHeaders(token, true),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGithubRawJson<T>(
  slug: string,
  branch: string,
  filePath: string,
  token?: string,
): Promise<T | null> {
  const raw = await fetchGithubRawText(slug, branch, filePath, token);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function fetchLiveKnowledgeDocs(
  slug: string,
  branch: string,
  token?: string,
): Promise<KnowledgeChunk[]> {
  const listUrl = `https://api.github.com/repos/${slug}/contents/knowledge?ref=${encodeURIComponent(branch)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  let entries: Array<{ name?: string; path?: string; type?: string; size?: number }> = [];
  try {
    const res = await fetch(listUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: buildGithubHeaders(token, false),
    });
    if (!res.ok) return [];
    const parsed = await res.json();
    if (Array.isArray(parsed)) {
      entries = parsed as typeof entries;
    }
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }

  const textFiles = entries
    .filter(
      (entry) =>
        entry.type === 'file' &&
        typeof entry.path === 'string' &&
        typeof entry.name === 'string' &&
        /\.(md|txt)$/i.test(entry.name) &&
        (entry.size ?? 0) <= 250_000,
    )
    .slice(0, 12);

  if (textFiles.length === 0) return [];

  const fileResults = await Promise.all(
    textFiles.map(async (entry) => {
      const text = await fetchGithubRawText(slug, branch, entry.path!, token, 4500);
      if (!text) return [];
      const title = entry.name!.replace(/\.(md|txt)$/i, '');
      return chunkMarkdownText(entry.path!, title, text);
    }),
  );

  return fileResults.flat();
}

/**
 * Loads Luna's character prompt, showcase items, and knowledge base:
 * - If GITHUB_REPO is configured in Cloudflare Variables (plus GITHUB_TOKEN Secret for private repos),
 *   fetches live from GitHub with a 60-second in-memory cache and merges live knowledge/*.md/.txt docs!
 * - Otherwise (or if GitHub is unreachable), falls back cleanly to the bundled static assets.
 */
export async function loadPresenterContent(
  env: GithubSyncEnv,
  fallbacks: StaticFallbacks,
): Promise<LoadedPresenterContent> {
  const parsedRepo = parseGithubRepoSlug(env.GITHUB_REPO);
  if (!parsedRepo) {
    return {
      character: fallbacks.character,
      items: fallbacks.items,
      knowledgeIndex: fallbacks.knowledgeIndex,
      source: 'bundled',
      fetchedAt: new Date().toISOString(),
    };
  }

  const branch = sanitizeGithubBranch(env.GITHUB_BRANCH);
  const token = env.GITHUB_TOKEN?.trim();
  const cacheKey = `${parsedRepo.slug}@${branch}:${token ? 'auth' : 'pub'}`;
  const now = Date.now();
  const cached = liveContentCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const [ghChar, ghItems, ghIndex, ghLiveChunks] = await Promise.all([
    fetchGithubRawJson<Partial<CharacterConfig>>(parsedRepo.slug, branch, 'public/character.json', token),
    fetchGithubRawJson<ShowcaseItem[]>(parsedRepo.slug, branch, 'public/items.json', token),
    fetchGithubRawJson<KnowledgeIndex>(parsedRepo.slug, branch, 'public/knowledge-index.json', token),
    fetchLiveKnowledgeDocs(parsedRepo.slug, branch, token),
  ]);

  const anyLiveLoaded = Boolean(
    ghChar || (Array.isArray(ghItems) && ghItems.length > 0) || ghIndex || ghLiveChunks.length > 0,
  );

  const baseKnowledge =
    ghIndex && Array.isArray(ghIndex.chunks) ? ghIndex : fallbacks.knowledgeIndex;
  const mergedKnowledge = mergeKnowledgeIndexes(baseKnowledge, ghLiveChunks);

  const data: LoadedPresenterContent = {
    character: ghChar ? { ...fallbacks.character, ...ghChar } : fallbacks.character,
    items: Array.isArray(ghItems) && ghItems.length > 0 ? ghItems : fallbacks.items,
    knowledgeIndex: mergedKnowledge,
    source: anyLiveLoaded ? 'github-live' : 'bundled',
    fetchedAt: new Date().toISOString(),
  };

  liveContentCache.set(cacheKey, {
    expiresAt: now + CACHE_TTL_MS,
    data,
  });

  return data;
}
