import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateBilabialClosure,
  getSafeHref,
  normalizePersianText,
  parseStructuredChatReply,
  retrieveKnowledgeChunks,
  sanitizeForTTS,
  splitPersianSentences,
  toPersianDigits,
} from './persianText';
import type { KnowledgeChunk, ShowcaseItem } from '../types/presenter';

test('normalizePersianText converts Arabic Yeh/Kaf and normalizes spacing', () => {
  assert.equal(normalizePersianText('كتاب  جميل   علي  ي'), 'کتاب جمیل علی ی');
  assert.equal(normalizePersianText('لونا\r\n\r\n\r\nخوش آمدی'), 'لونا\n\nخوش آمدی');
});

test('toPersianDigits formats ASCII digits into Persian numerals', () => {
  assert.equal(toPersianDigits('1 / 3'), '۱ / ۳');
  assert.equal(toPersianDigits(2026), '۲۰۲۶');
});

test('sanitizeForTTS strips markdown, bullets, URLs, and emojis', () => {
  const dirty = '**سلام** #لونا! 🚀 به لینک https://example.com سر بزن\n- مورد اول';
  const clean = sanitizeForTTS(dirty);
  assert.equal(clean.includes('**'), false);
  assert.equal(clean.includes('#'), false);
  assert.equal(clean.includes('https://'), false);
  assert.equal(clean.includes('🚀'), false);
  assert.ok(clean.includes('سلام'));
});

test('splitPersianSentences merges very short clauses and preserves natural boundaries', () => {
  const text = 'سلام! من لونا هستم و راهنمای هوشمند شما. روی هر بخش کلیک کن تا توضیح بدم.';
  const sentences = splitPersianSentences(text, 16);
  assert.equal(sentences.length, 2);
  assert.ok(sentences[0].includes('سلام!'));
  assert.ok(sentences[0].includes('لونا'));
});

test('retrieveKnowledgeChunks ranks exact phrase and active item matches highest', () => {
  const chunks: KnowledgeChunk[] = [
    {
      id: 'c1',
      source: 'guide.md',
      sourceType: 'md',
      title: 'صدای استودیویی',
      text: 'اکولایزر سه‌بانده و صدای Leda برای لونا تنظیم شده است.',
      tokens: ['اکولایزر', 'صدا', 'لونا'],
    },
    {
      id: 'c2',
      source: 'guide.md',
      sourceType: 'md',
      title: 'پایگاه دانش گیت‌هاب',
      text: 'فایل‌های PDF و Word به صورت خودکار نمایه‌سازی می‌شوند.',
      tokens: ['پایگاه', 'دانش', 'گیت‌هاب', 'فایل', 'pdf', 'word'],
    },
  ];

  const hits = retrieveKnowledgeChunks(chunks, 'چطور فایل PDF به پایگاه دانش اضافه کنم؟', 'پایگاه دانش گیت‌هاب');
  assert.equal(hits[0]?.id, 'c2');
});

test('estimateBilabialClosure peaks on Persian bilabial consonants (ب، پ، م)', () => {
  const sentence = 'سلام بابا';
  const atMem = estimateBilabialClosure(sentence, 0.4); // near 'م'
  const atSpace = estimateBilabialClosure('آآآآآآآآآ', 0.5);
  assert.ok(atMem > 0.2);
  assert.equal(atSpace, 0);
});

test('getSafeHref permits http/https/relative paths and blocks javascript: and data:', () => {
  assert.equal(getSafeHref('https://cloudflare.com/pages'), 'https://cloudflare.com/pages');
  assert.equal(getSafeHref('/assets/preview.png'), '/assets/preview.png');
  assert.equal(getSafeHref('javascript:alert(1)'), null);
  assert.equal(getSafeHref('data:text/html,<script>alert(1)</script>'), null);
});

test('parseStructuredChatReply parses valid JSON reply + suggestions and falls back safely', () => {
  const items: ShowcaseItem[] = [
    {
      id: 'item-1',
      badge: 'اول',
      title: 'هوش مصنوعی ابری',
      summary: 'خلاصه',
      highlights: ['نکته'],
      accentColor: '#f59e0b',
      cameraYaw: -0.2,
      autoPrompt: 'معرفی',
    },
  ];
  const parsed = parseStructuredChatReply(
    '{"reply":"**سلام!** این بخش عالیه.","suggestions":["سؤال اول؟","سؤال دوم؟"]}',
    items,
  );
  assert.equal(parsed.reply, 'سلام! این بخش عالیه.');
  assert.deepEqual(parsed.suggestions, ['سؤال اول؟', 'سؤال دوم؟']);
});
