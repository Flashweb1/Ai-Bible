import { BOOKS } from './data.js';
import { BIBLE_CACHE, parseChapterJSON } from './api.js';

/** Every chapter URL for a translation (66 books, 1,189 chapters). */
export function chapterUrls(tKey) {
  const urls = [];
  for (const b of BOOKS) {
    for (let c = 1; c <= b.ch; c++) {
      urls.push(`/bibles/${tKey}/${b.ab3.toLowerCase()}/${c}.json`);
    }
  }
  return urls;
}

export const offlineSupported = () => typeof caches !== 'undefined';

/** How many chapters of a translation are stored for offline use. */
export async function cachedChapterCount(tKey) {
  if (!offlineSupported()) return 0;
  const cache = await caches.open(BIBLE_CACHE);
  const keys = await cache.keys();
  const prefix = `/bibles/${tKey}/`;
  return keys.filter((r) => new URL(r.url).pathname.startsWith(prefix)).length;
}

/**
 * Download a whole translation into the cache the service worker serves from.
 * Skips chapters already stored; rejects bad payloads (e.g. an HTML fallback
 * page returned with status 200) so they are never cached.
 * Returns { done, failed, total }.
 */
export async function downloadTranslation(tKey, onProgress, signal) {
  const cache = await caches.open(BIBLE_CACHE);
  const urls = chapterUrls(tKey);
  const total = urls.length;
  let done = 0;
  let failed = 0;
  let next = 0;

  const worker = async () => {
    while (next < urls.length && !signal?.aborted) {
      const url = urls[next++];
      try {
        if (!(await cache.match(url))) {
          const res = await fetch(url);
          if (!res.ok) throw new Error(String(res.status));
          parseChapterJSON(await res.clone().text()); // throws on non-chapter payloads
          await cache.put(url, res);
        }
      } catch {
        failed++;
      }
      done++;
      onProgress?.({ done, total, failed });
    }
  };

  await Promise.all(Array.from({ length: 6 }, worker));
  return { done, failed, total };
}

export async function removeTranslation(tKey) {
  const cache = await caches.open(BIBLE_CACHE);
  const prefix = `/bibles/${tKey}/`;
  for (const req of await cache.keys()) {
    if (new URL(req.url).pathname.startsWith(prefix)) await cache.delete(req);
  }
}

/** Ask the browser not to evict our offline data under storage pressure. */
export async function requestPersistentStorage() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
