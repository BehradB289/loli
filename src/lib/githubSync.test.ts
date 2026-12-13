import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkMarkdownText,
  mergeKnowledgeIndexes,
  parseGithubRepoSlug,
  sanitizeGithubBranch,
} from './githubSync';
import type { KnowledgeIndex } from '../types/presenter';

test('parseGithubRepoSlug accepts owner/repo and github.com URLs and rejects unsafe inputs', () => {
  assert.deepEqual(parseGithubRepoSlug('ali/luna-presenter'), {
    owner: 'ali',
    repo: 'luna-presenter',
    slug: 'ali/luna-presenter',
  });
  assert.deepEqual(parseGithubRepoSlug('https://github.com/ali/luna-presenter.git'), {
    owner: 'ali',
    repo: 'luna-presenter',
    slug: 'ali/luna-presenter',
  });
  assert.equal(parseGithubRepoSlug('https://evil.example.com/ali/repo'), null);
  assert.equal(parseGithubRepoSlug('../etc/passwd'), null);
  assert.equal(parseGithubRepoSlug('single-part'), null);
  assert.equal(parseGithubRepoSlug(''), null);
});

test('sanitizeGithubBranch validates branch names and falls back to main', () => {
  assert.equal(sanitizeGithubBranch('main'), 'main');
  assert.equal(sanitizeGithubBranch('release/v2.0'), 'release/v2.0');
  assert.equal(sanitizeGithubBranch('../secret'), 'main');
  assert.equal(sanitizeGithubBranch(''), 'main');
});

test('chunkMarkdownText produces clean Persian chunks with tokens', () => {
  const md = `# قیمت پروژه آلفا\n\nقیمت پکیج پایه پنج میلیون تومان است.\n\nپشتیبانی کامل روی کلادفلر فعال است.`;
  const chunks = chunkMarkdownText('knowledge/pricing.md', 'pricing', md, 80);
  assert.ok(chunks.length >= 1);
  assert.equal(chunks[0].source, 'knowledge/pricing.md');
  assert.equal(chunks[0].sourceType, 'md');
  assert.ok(chunks.some((c) => c.text.includes('پنج میلیون تومان')));
  assert.ok(chunks[0].tokens.length > 0);
});

test('mergeKnowledgeIndexes replaces stale markdown sources while keeping PDF chunks intact', () => {
  const base: KnowledgeIndex = {
    generatedAt: '2026-01-01T00:00:00Z',
    totalDocuments: 2,
    totalChunks: 2,
    chunks: [
      {
        id: 'old-md',
        source: 'knowledge/guide.md',
        sourceType: 'md',
        title: 'guide',
        text: 'قدیمی',
        tokens: ['قدیمی'],
      },
      {
        id: 'keep-pdf',
        source: 'knowledge/catalog.pdf',
        sourceType: 'pdf',
        title: 'catalog',
        text: 'کاتالوگ پی دی اف',
        tokens: ['کاتالوگ'],
      },
    ],
  };

  const live = chunkMarkdownText('knowledge/guide.md', 'guide', 'متن جدید گیت‌هاب');
  const merged = mergeKnowledgeIndexes(base, live);

  assert.equal(merged.totalDocuments, 2);
  assert.equal(merged.totalChunks, 2);
  assert.ok(merged.chunks.some((c) => c.text.includes('متن جدید گیت‌هاب')));
  assert.ok(!merged.chunks.some((c) => c.text.includes('قدیمی')));
  assert.ok(merged.chunks.some((c) => c.source === 'knowledge/catalog.pdf'));
});
