#!/usr/bin/env node
/**
 * Verify every local chapter file with the exact parser the reader uses.
 *
 * Catches the failure modes that made translations silently break:
 *   - UTF-8 BOM (browsers reject it in Response.json())
 *   - out-of-order verse numbers
 *   - empty chapters / placeholder payloads
 *
 * Usage: node scripts/verify-bibles.js
 */

import fs from 'fs/promises';
import path from 'path';
import { parseChapterJSON, isPlaceholder } from '../src/js/api.js';

const BIBLES_DIR = path.resolve(process.cwd(), 'public/bibles');

async function listDirs(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

async function main() {
  const translations = await listDirs(BIBLES_DIR);
  let total = 0;
  const failures = [];

  for (const translation of translations) {
    const translationDir = path.join(BIBLES_DIR, translation);
    const books = await listDirs(translationDir);
    let files = 0;

    for (const book of books) {
      const bookDir = path.join(translationDir, book);
      for (const file of await fs.readdir(bookDir)) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(bookDir, file);
        files++;
        total++;

        try {
          const verses = parseChapterJSON(await fs.readFile(filePath, 'utf8'));
          if (!verses.length) throw new Error('no usable verses');
          if (isPlaceholder(verses)) throw new Error('placeholder/duplicate text');
          for (let i = 1; i < verses.length; i++) {
            if (verses[i].verse < verses[i - 1].verse) throw new Error('verses out of order');
          }
        } catch (err) {
          failures.push(`${path.relative(process.cwd(), filePath)}: ${err.message}`);
        }
      }
    }

    console.log(`${translation.padEnd(5)} books=${String(books.length).padStart(2)} chapters=${String(files).padStart(4)}`);
  }

  console.log(`\nChecked ${total} chapter files.`);
  if (failures.length) {
    console.error(`${failures.length} failure(s):`);
    for (const line of failures.slice(0, 20)) console.error(`  - ${line}`);
    if (failures.length > 20) console.error(`  ... and ${failures.length - 20} more`);
    process.exitCode = 1;
    return;
  }
  console.log('All chapter files parse cleanly and are in canonical order.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
