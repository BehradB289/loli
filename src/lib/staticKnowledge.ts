import type {
  CharacterConfig,
  KnowledgeIndex,
  ShowcaseItem,
} from '../types/presenter';
import { resolvePublicAssetUrl } from './geminiProxy';

export interface StaticPresenterData {
  character: Partial<CharacterConfig>;
  items: ShowcaseItem[];
  knowledgeIndex: KnowledgeIndex;
  source: 'bundled';
  loadedAt: string;
}

const EMPTY_KNOWLEDGE_INDEX: KnowledgeIndex = {
  generatedAt: '',
  totalDocuments: 0,
  totalChunks: 0,
  chunks: [],
};

let cachedData: StaticPresenterData | null = null;
let inflightPromise: Promise<StaticPresenterData> | null = null;

async function fetchStaticJson<T>(
  assetPath: string,
  fallback: T,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  try {
    const res = await fetchImpl(resolvePublicAssetUrl(assetPath), {
      cache: 'no-cache',
    });
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

/**
 * Load static character config, items, and knowledge-index.json directly from
 * base-aware public assets (100% static GitHub Pages compatible, zero /api/* calls).
 */
export async function loadStaticPresenterData(options?: {
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<StaticPresenterData> {
  if (cachedData && !options?.forceRefresh) {
    return cachedData;
  }
  if (inflightPromise && !options?.forceRefresh) {
    return inflightPromise;
  }

  const fetchImpl = options?.fetchImpl ?? fetch;

  const loader = Promise.all([
    fetchStaticJson<Partial<CharacterConfig>>('character.json', {}, fetchImpl),
    fetchStaticJson<ShowcaseItem[]>('items.json', [], fetchImpl),
    fetchStaticJson<KnowledgeIndex>(
      'knowledge-index.json',
      EMPTY_KNOWLEDGE_INDEX,
      fetchImpl,
    ),
  ]).then(([character, items, knowledgeIndex]) => {
    const data: StaticPresenterData = {
      character: character && typeof character === 'object' ? character : {},
      items: Array.isArray(items) ? items : [],
      knowledgeIndex:
        knowledgeIndex && Array.isArray(knowledgeIndex.chunks)
          ? knowledgeIndex
          : EMPTY_KNOWLEDGE_INDEX,
      source: 'bundled',
      loadedAt: new Date().toISOString(),
    };
    cachedData = data;
    inflightPromise = null;
    return data;
  });

  inflightPromise = loader;
  return loader;
}

export function clearStaticPresenterCache(): void {
  cachedData = null;
  inflightPromise = null;
}
