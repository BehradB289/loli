import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mammoth from 'mammoth';
import * as cheerio from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const KNOWLEDGE_DIR = path.join(ROOT_DIR, 'knowledge');
const OUTPUT_FILE = path.join(ROOT_DIR, 'public', 'knowledge-index.json');

const TARGET_CHUNK_SIZE = 650;
const CHUNK_OVERLAP = 120;
const FETCH_TIMEOUT_MS = 10000;

const STOP_WORDS = new Set([
  'در', 'به', 'از', 'که', 'می', 'این', 'را', 'با', 'برای', 'آن', 'یک', 'و', 'یا',
  'تا', 'بر', 'هم', 'است', 'بود', 'شد', 'شود', 'کند', 'های', 'ها', 'خود', 'اما',
  'اگر', 'نیز', 'پس', 'هر', 'چه', 'چون', 'روی', 'توی', 'دارد', 'دارند', 'باید',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'can', 'will',
]);

function normalizePersian(input) {
  return String(input || '')
    .replace(/\u064A/g, '\u06CC') // Arabic Yeh -> Persian Yeh
    .replace(/\u0649/g, '\u06CC') // Alef Maksura -> Persian Yeh
    .replace(/\u0643/g, '\u06A9') // Arabic Kaf -> Persian Kaf
    .replace(/\u06C0/g, '\u0647') // Heh with Yeh above -> Heh
    .replace(/\u0629/g, '\u0647') // Teh Marbuta -> Heh
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripMarkdown(md) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>-]{1,3}/g, ' ')
    .trim();
}

function tokenize(text) {
  const normalized = normalizePersian(text).toLowerCase();
  const matches = normalized.match(/[\u0600-\u06FFa-z0-9\u200C]+/g) || [];
  const unique = new Set();
  for (const raw of matches) {
    const token = raw.replace(/^\u200C+|\u200C+$/g, '');
    if (token.length >= 2 && !STOP_WORDS.has(token)) {
      unique.add(token);
    }
  }
  return Array.from(unique);
}

function splitIntoChunks(rawText, targetSize = TARGET_CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const clean = normalizePersian(rawText);
  if (!clean) return [];
  if (clean.length <= targetSize) return [clean];

  const sentences = clean
    .split(/(?<=[.؟!؛\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';

  for (const sentence of sentences) {
    if (current.length + sentence.length + 1 <= targetSize) {
      current = current ? `${current} ${sentence}` : sentence;
    } else {
      if (current) {
        chunks.push(current.trim());
        const tail = current.slice(Math.max(0, current.length - overlap)).trim();
        current = tail ? `${tail} ${sentence}` : sentence;
      } else {
        // Very long single sentence fallback
        for (let i = 0; i < sentence.length; i += targetSize - overlap) {
          chunks.push(sentence.slice(i, i + targetSize).trim());
        }
        current = '';
      }
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks.filter((c) => c.length > 0);
}

function isSafePublicUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('169.254.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function walkFiles(dir) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

async function extractPdfText(filePath) {
  const buffer = await fs.readFile(filePath);
  const pdfModule = await import('pdf-parse');
  const parser = pdfModule.default || pdfModule.PDFParse || pdfModule;
  if (typeof parser === 'function') {
    try {
      const result = await parser(buffer);
      return result?.text || '';
    } catch {
      const instance = new parser({ data: buffer });
      const result = await instance.getText();
      return result?.text || '';
    }
  }
  return '';
}

async function extractUrlDocument(url) {
  if (!isSafePublicUrl(url)) {
    console.warn(`[build-knowledge] Skipping unsafe or private URL: ${url}`);
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LunaKnowledgeIndexer/1.0)',
        Accept: 'text/html, text/plain;q=0.9',
      },
    });
    if (!res.ok) {
      console.warn(`[build-knowledge] URL returned HTTP ${res.status}: ${url}`);
      return null;
    }
    const html = await res.text();
    const $ = cheerio.load(html);
    $('script, style, nav, footer, header, aside, noscript, iframe, svg').remove();
    const title = normalizePersian($('title').first().text()) || url;
    const bodyText = normalizePersian($('main').text() || $('article').text() || $('body').text());
    if (!bodyText) return null;
    return { source: url, sourceType: 'url', title, text: bodyText };
  } catch (err) {
    console.warn(`[build-knowledge] Failed to fetch URL (${url}): ${err?.message || err}`);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function buildKnowledgeIndex() {
  await fs.mkdir(KNOWLEDGE_DIR, { recursive: true });
  await fs.mkdir(path.dirname(OUTPUT_FILE), { recursive: true });

  const files = await walkFiles(KNOWLEDGE_DIR);
  const documents = [];

  for (const filePath of files) {
    const relPath = path.relative(KNOWLEDGE_DIR, filePath).replace(/\\/g, '/');
    const baseName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    try {
      if (baseName.toLowerCase() === 'links.txt') {
        const rawLinks = await fs.readFile(filePath, 'utf-8');
        const urls = rawLinks
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#') && /^https?:\/\//i.test(line));

        for (const url of urls) {
          const doc = await extractUrlDocument(url);
          if (doc) documents.push(doc);
        }
      } else if (ext === '.pdf') {
        const text = normalizePersian(await extractPdfText(filePath));
        if (text) {
          documents.push({
            source: relPath,
            sourceType: 'pdf',
            title: path.basename(filePath, ext),
            text,
          });
        }
      } else if (ext === '.docx') {
        const result = await mammoth.extractRawText({ path: filePath });
        const text = normalizePersian(result.value || '');
        if (text) {
          documents.push({
            source: relPath,
            sourceType: 'docx',
            title: path.basename(filePath, ext),
            text,
          });
        }
      } else if (ext === '.md' || ext === '.txt') {
        const raw = await fs.readFile(filePath, 'utf-8');
        const firstHeading = raw.match(/^#\s+(.+)$/m)?.[1];
        const clean = normalizePersian(ext === '.md' ? stripMarkdown(raw) : raw);
        if (clean) {
          documents.push({
            source: relPath,
            sourceType: ext === '.md' ? 'md' : 'txt',
            title: normalizePersian(firstHeading || path.basename(filePath, ext)),
            text: clean,
          });
        }
      }
    } catch (err) {
      console.warn(`[build-knowledge] Warning processing ${relPath}: ${err?.message || err}`);
    }
  }

  const chunks = [];
  let counter = 1;

  for (const doc of documents) {
    const parts = splitIntoChunks(doc.text);
    for (const part of parts) {
      chunks.push({
        id: `chunk-${String(counter).padStart(3, '0')}`,
        source: doc.source,
        sourceType: doc.sourceType,
        title: doc.title,
        text: part,
        tokens: tokenize(`${doc.title} ${part}`),
      });
      counter += 1;
    }
  }

  const indexPayload = {
    generatedAt: new Date().toISOString(),
    totalDocuments: documents.length,
    totalChunks: chunks.length,
    chunks,
  };

  await fs.writeFile(OUTPUT_FILE, JSON.stringify(indexPayload, null, 2), 'utf-8');
  console.log(
    `[build-knowledge] Indexed ${documents.length} document(s) into ${chunks.length} chunk(s) -> public/knowledge-index.json`,
  );
}

buildKnowledgeIndex().catch((err) => {
  console.error('[build-knowledge] Unexpected error:', err);
  process.exitCode = 1;
});
