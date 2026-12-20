#!/usr/bin/env node
/**
 * Build the local YLT translation from the public-domain HelloAO Bible API.
 *
 * YLT is public domain, but was previously network-only: it had no files in
 * public/bibles, so it failed offline and whenever the external APIs were
 * slow or rate-limited. This downloads the complete YLT text once and writes
 * the same per-chapter JSON format used by the other local translations.
 *
 * Usage: node scripts/fetch-ylt.js
 */

import fs from 'fs/promises';
import path from 'path';
import { BOOKS } from '../src/js/data.js';

const API = 'https://bible.helloao.org/api/eng_ylt/complete.json';
const OUTPUT_DIR = path.resolve(process.cwd(), 'public/bibles/ylt');

/** Flatten HelloAO's nested inline content into plain text. */
function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).join('');
  if (typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (content.content) return textOf(content.content);
  }
  return '';
}

async function main() {
  console.log(`Downloading ${API} ...`);
  const response = await fetch(API, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data.books) || data.books.length !== 66) {
    throw new Error(`Expected 66 books, got ${data.books?.length}`);
  }

  let chapters = 0;
  let verses = 0;
  const missing = [];

  for (const book of data.books) {
    const meta = BOOKS.find((b) => b.ab3 === book.id);
    if (!meta) {
      missing.push(`${book.id} (${book.name})`);
      continue;
    }

    const bookDir = path.join(OUTPUT_DIR, meta.ab3.toLowerCase());
    await fs.mkdir(bookDir, { recursive: true });

    for (const chapter of book.chapters) {
      const chapterNumber = chapter.chapter?.number ?? chapter.number;
      const list = (chapter.chapter?.content || [])
        .filter((item) => item.type === 'verse')
        .map((item) => ({ verse: Number(item.number), text: textOf(item.content).trim() }))
        .filter((v) => Number.isFinite(v.verse) && v.text)
        .sort((a, b) => a.verse - b.verse);

      await fs.writeFile(
        path.join(bookDir, `${chapterNumber}.json`),
        JSON.stringify(list, null, 2) + '\n',
        'utf8'
      );
      chapters++;
      verses += list.length;
    }
  }

  console.log(`Wrote ${chapters} chapters / ${verses} verses to ${path.relative(process.cwd(), OUTPUT_DIR)}`);
  if (missing.length) {
    console.error(`Unmatched HelloAO book ids: ${missing.join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
