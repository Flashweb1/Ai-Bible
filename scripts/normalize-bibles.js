#!/usr/bin/env node
/**
 * Normalize locally generated Bible chapter JSON.
 *
 * The XML → JSON conversion has been run with different tools over time.
 * Some outputs (notably NIV) were written with a UTF-8 BOM and with verses
 * in hash-map order. Browsers' `Response.json()` rejects a leading BOM, and
 * out-of-order verses render the chapter shuffled.
 *
 * This script makes every chapter file safe to consume:
 *   - strips any UTF-8 BOM
 *   - sorts verses by verse number
 *   - drops entries that have no text
 *   - writes UTF-8 without BOM, 2-space indent
 *
 * Usage:
 *   node scripts/normalize-bibles.js            # every translation
 *   node scripts/normalize-bibles.js niv kjv    # selected translations
 */

import fs from 'fs/promises';
import path from 'path';

const BIBLES_DIR = path.resolve(process.cwd(), 'public/bibles');
const BOM = '\uFEFF';

async function listDirs(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

function normalizeVerses(verses) {
  return verses
    .filter((v) => v && String(v.text ?? '').trim())
    .map((v) => ({ ...v, verse: Number(v.verse) }))
    .sort((a, b) => a.verse - b.verse);
}

async function main() {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const translations = (await listDirs(BIBLES_DIR)).filter(
    (t) => only.length === 0 || only.includes(t)
  );

  if (translations.length === 0) {
    console.error(`No matching translations found in ${BIBLES_DIR}`);
    process.exitCode = 1;
    return;
  }

  let scanned = 0;
  let rewritten = 0;
  let stripped = 0;
  let sorted = 0;
  const invalid = [];

  for (const translation of translations) {
    const translationDir = path.join(BIBLES_DIR, translation);
    const books = await listDirs(translationDir);

    for (const book of books) {
      const bookDir = path.join(translationDir, book);

      for (const file of await fs.readdir(bookDir)) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(bookDir, file);
        scanned++;

        const raw = await fs.readFile(filePath, 'utf8');
        const hadBom = raw.startsWith(BOM);
        const body = hadBom ? raw.slice(BOM.length) : raw;

        let verses;
        try {
          verses = JSON.parse(body);
        } catch (err) {
          invalid.push(`${path.relative(process.cwd(), filePath)}: ${err.message}`);
          continue;
        }

        if (!Array.isArray(verses)) {
          invalid.push(`${path.relative(process.cwd(), filePath)}: root is not an array`);
          continue;
        }

        const normalized = normalizeVerses(verses);
        const originalOrder = verses
          .filter((v) => v && String(v.text ?? '').trim())
          .map((v) => Number(v.verse));
        const wasSorted = normalized.every((v, i) => v.verse === originalOrder[i]);
        const out = JSON.stringify(normalized, null, 2) + '\n';

        if (hadBom) stripped++;
        if (!wasSorted) sorted++;

        if (out !== raw) {
          await fs.writeFile(filePath, out, 'utf8');
          rewritten++;
        }
      }
    }
  }

  console.log(`Scanned ${scanned} chapter files across ${translations.length} translation(s).`);
  console.log(`Rewrote ${rewritten} (BOM removed: ${stripped}, verse order fixed: ${sorted}).`);
  if (invalid.length) {
    console.error(`\n${invalid.length} file(s) could not be parsed:`);
    for (const line of invalid.slice(0, 20)) console.error(`  - ${line}`);
    if (invalid.length > 20) console.error(`  ... and ${invalid.length - 20} more`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
