import type { KnowledgeChunk, KnowledgeIndex } from '../types/presenter';
import { normalizePersianText, tokenizeQuery } from './persianText';

const REPO_SLUG_RE = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const SAFE_BRANCH_RE = /^[A-Za-z0-9_./-]{1,120}$/;

export interface ParsedGithubRepo {
  owner: string;
  repo: string;
  slug: string;
}

/**
 * Safely parse a GitHub repository identifier from either "owner/repo" or a github.com URL.
 * Rejects path traversal, arbitrary hosts, or malformed strings.
 */
export function parseGithubRepoSlug(raw?: string): ParsedGithubRepo | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') {
        return null;
      }
      cleaned = parsed.pathname.replace(/^\/+|\/+$/g, '');
    } catch {
      return null;
    }
  }

  cleaned = cleaned.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  const match = cleaned.match(REPO_SLUG_RE);
  if (!match) return null;
  const [, owner, repo] = match;
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    return null;
  }
  return { owner, repo, slug: `${owner}/${repo}` };
}

export function sanitizeGithubBranch(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || !SAFE_BRANCH_RE.test(trimmed) || trimmed.includes('..')) {
    return 'main';
  }
  return trimmed;
}

/**
 * Strip lightweight markdown formatting while keeping headings and Persian text intact.
 */
function cleanMarkdownForSpeech(raw: string): string {
  return normalizePersianText(
    raw
      .replace(/\r\n/g, '\n')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_~>]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  );
}

/**
 * Split a live GitHub markdown/txt document into searchable knowledge chunks.
 */
export function chunkMarkdownText(
  source: string,
  title: string,
  rawText: string,
  maxChars = 750,
): KnowledgeChunk[] {
  const cleaned = cleanMarkdownForSpeech(rawText);
  if (!cleaned) return [];

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const grouped: string[] = [];
  let buffer = '';
  for (const para of paragraphs) {
    if (!buffer) {
      buffer = para;
    } else if (buffer.length + 2 + para.length <= maxChars) {
      buffer = `${buffer}\n${para}`;
    } else {
      grouped.push(buffer);
      buffer = para;
    }
  }
  if (buffer) grouped.push(buffer);

  const sourceType: KnowledgeChunk['sourceType'] = source.toLowerCase().endsWith('.txt')
    ? 'txt'
    : 'md';

  return grouped.map((text, idx) => ({
    id: `gh-${source}-${idx + 1}`,
    source,
    sourceType,
    title,
    text,
    tokens: tokenizeQuery(`${title} ${text}`),
  }));
}

/**
 * Merge live GitHub markdown/txt chunks into a base knowledge index,
 * replacing stale chunks from the same file while preserving binary-indexed docs (PDF/DOCX).
 */
export function mergeKnowledgeIndexes(
  baseIndex: KnowledgeIndex,
  liveChunks: KnowledgeChunk[],
): KnowledgeIndex {
  if (liveChunks.length === 0) return baseIndex;

  const replacedSources = new Set(liveChunks.map((c) => c.source.toLowerCase()));
  const preserved = (baseIndex.chunks || []).filter(
    (chunk) => !replacedSources.has(chunk.source.toLowerCase()),
  );
  const merged = [...liveChunks, ...preserved];
  const uniqueSources = new Set(merged.map((c) => c.source.toLowerCase()));

  return {
    generatedAt: new Date().toISOString(),
    totalDocuments: uniqueSources.size,
    totalChunks: merged.length,
    chunks: merged,
  };
}
