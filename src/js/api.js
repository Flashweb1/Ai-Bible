import { BOOKS, TRANSLATIONS } from './data.js';

const cache = new Map();
export const BIBLE_CACHE = 'scripturai-bibles-v3';

const HAO_TID = {
  kjv: 'KJV',
  niv: 'NIV2011',
  esv: 'ESV',
  nkjv: 'NKJV',
  nlt: 'NLT',
  nasb: 'NASB',
  net: 'NET',
  amp: 'AMP',
  msg: 'MSG',
  web: 'WEB',
  asv: 'ASV',
  ylt: 'YLT'
};

function cleanText(text) {
  return text
    .replace(/<S>\d+<\/S>/g, '')
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/[GH]\d{1,4}|\b\d{1,5}\b/g, '')
    .replace(/\s*[a-z]+: (or|Heb|Gk|Gr|Lat|Lit|meaning).+$/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\[\s+/g, '[')
    .replace(/\s+\]/g, ']')
    .trim();
}

function getLocal(key) {
  try {
    const raw = localStorage.getItem('sc-v:' + key);
    if (!raw) return null;
    const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const verses = normalizeVerses(data);
    if (!verses.length || isPlaceholder(verses)) {
      localStorage.removeItem('sc-v:' + key);
      return null;
    }
    return { verses, source: Array.isArray(data) ? 'cached' : (data.source || 'cached') };
  } catch {
    return null;
  }
}
function setLocal(key, data) {
  try {
    localStorage.setItem('sc-v:' + key, JSON.stringify(data));
  } catch (e) {
    console.warn('[API] localStorage write failed for', key, e.message);
  }
}

/**
 * Normalize any chapter payload into a clean, canonically ordered verse list.
 * Accepts a raw array or an object with a `verses` array.
 */
export function normalizeVerses(input) {
  const list = Array.isArray(input) ? input : input?.verses;
  if (!Array.isArray(list)) return [];
  return list
    .filter((v) => v && String(v.text ?? '').trim())
    .map((v) => ({ verse: Number(v.verse), text: String(v.text).trim() }))
    .filter((v) => Number.isFinite(v.verse))
    .sort((a, b) => a.verse - b.verse);
}

/**
 * Some remote sources respond with HTTP 200 and a chapter-sized payload that
 * is not scripture at all (e.g. Bolls Life's notice for licensed translations).
 * Detect those so they are never shown or cached as Bible text.
 */
export function isPlaceholder(verses) {
  if (!verses.length) return true;
  const texts = verses.map((v) => v.text.trim());
  const joined = texts.join(' ');
  if (/prohibited me from using/i.test(joined) ||
      /bolls\.life is developed/i.test(joined) ||
      /choose truly free translations/i.test(joined)) {
    return true;
  }
  // A real chapter never has the exact same text for every single verse.
  return texts.length >= 3 && texts.every((t) => t === texts[0]);
}

/** Parse a chapter file, tolerating a UTF-8 BOM written by older tooling. */
export function parseChapterJSON(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return normalizeVerses(JSON.parse(clean));
}


/** Cache a URL + Response in the Service Worker's BIBLE_CACHE */
async function cacheInSW(url, response) {
  try {
    if ('caches' in window) {
      const cache = await caches.open(BIBLE_CACHE);
      await cache.put(url, response);
    }
  } catch (e) {
    // Fallback: try postMessage to SW
    try {
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CACHE_BIBLE_CHAPTER', url });
      }
    } catch {}
  }
}

/** Drop a chapter from the SW cache so a bad payload is never served again. */
async function removeFromSW(url) {
  try {
    if ('caches' in window) {
      const cache = await caches.open(BIBLE_CACHE);
      await cache.delete(url);
    }
  } catch {}
}

async function fetchJSON(url, ms = 8000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getChapter(bookNum, chapter, translation) {
  const book = BOOKS.find(b => b.num == bookNum);
  if (!book) throw new Error("Book not found");

  // Ensure translation key is lowercase for consistent caching and lookups
  const tKey = translation.toLowerCase();
  const cacheKey = `${book.ab}:${chapter}:${tKey}`;

  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const local = getLocal(cacheKey);
  if (local) {
    cache.set(cacheKey, local);
    return local;
  }

  const tid = HAO_TID[tKey];
  const baseUrl = import.meta.env.BASE_URL || '/';
  const localUrl = `${baseUrl}bibles/${tKey}/${book.ab3.toLowerCase()}/${chapter}.json`;

  // ── Step 1: Always try the local file first (works offline, fastest) ────────
  const localController = new AbortController();
  const localTimer = setTimeout(() => localController.abort(), 3000);
  try {
    const response = await fetch(localUrl, { signal: localController.signal });
    if (response.ok) {
      const clone = response.clone();
      let verses = [];
      try {
        verses = parseChapterJSON(await response.text());
      } catch {
        verses = [];
      }
      if (verses.length && !isPlaceholder(verses)) {
        const result = { verses, source: 'local file' };
        cache.set(cacheKey, result);
        setLocal(cacheKey, result);
        cacheInSW(localUrl, clone);
        return result;
      }
      // A cached/invalid local payload would otherwise be served forever by
      // the service worker's cache-first strategy.
      await removeFromSW(localUrl);
    }
  } catch {
    // local file not available for this translation — fall through to network
  } finally {
    clearTimeout(localTimer);
  }

  // ── Step 2: No local file — require network ──────────────────────────────────
  if (!navigator.onLine) {
    throw new Error(`offline:${book.n} ${chapter} is not available offline. Open it while connected to cache it.`);
  }

  // Race the external APIs — first valid response wins
  const race = [];

  // Bolls Life API - best source for modern translations
  if (tid) {
    race.push(
      fetchJSON(`https://bolls.life/get-text/${tid}/${book.num}/${chapter}/`)
        .then(d => {
          const verses = normalizeVerses(
            Array.isArray(d) ? d.map(v => ({ verse: v.verse, text: cleanText(v.text) })) : []
          );
          if (isPlaceholder(verses)) throw new Error("Invalid Bolls response");
          return { verses, source: 'Bolls Life' };
        })
    );
  }

  race.push(
    fetchJSON(`https://bible-api.com/${book.ab.replace(/\+/g, ' ')}+${chapter}?translation=${tKey}`)
      .then(d => {
        const verses = normalizeVerses((d?.verses || []).map(v => ({ verse: v.verse, text: cleanText(v.text) })));
        if (isPlaceholder(verses)) throw new Error("Empty verses");
        return { verses, source: 'Bible API' };
      })
  );

  race.push(
    fetchJSON(`https://api.getbible.net/v2/${tKey}/${book.num}/${chapter}.json`)
      .then(d => {
        const verses = normalizeVerses(
          Object.values(d?.verses || {}).map(v => ({ verse: v.verse, text: cleanText(v.text) }))
        );
        if (isPlaceholder(verses)) throw new Error("Empty verses");
        return { verses, source: 'GetBible' };
      })
  );

  const winner = await Promise.any(race).catch(() => {
    const label = TRANSLATIONS[tKey] || translation.toUpperCase();
    throw new Error(`${label} is not available for ${book.n} ${chapter}. Try another translation.`);
  });

  const normalizedWinner = {
    verses: normalizeVerses(winner),
    source: winner.source || 'unknown'
  };
  cache.set(cacheKey, normalizedWinner);
  setLocal(cacheKey, normalizedWinner);
  // Cache in SW for offline use
  try {
    const swBody = JSON.stringify(normalizedWinner.verses);
    const swResp = new Response(swBody, { status: 200, headers: { 'Content-Type': 'application/json' } });
    cacheInSW(localUrl, swResp);
  } catch {}
  return normalizedWinner;
}

/**
 * Helper to get the correct API base URL
 */
function getApiBase() {
  const envUrl = import.meta.env.VITE_API_URL || '';
  if (!envUrl) return '';
  // Normalize: Remove trailing slashes and the /api suffix if the user included it
  return envUrl.replace(/\/+$/, '').replace(/\/api$/, '');
}

export async function askAI(messages, systemPrompt) {
  // Use relative path in dev to leverage Vite proxy, or absolute URL in prod
  const endpoint = `${getApiBase()}/api/ai/ask`;

  console.log(`[API] Fetching AI Response from: ${endpoint}`);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, systemPrompt }),
      signal: ac.signal,
    });

    if (!res.ok) {
      const text = await res.text();
      let msg;
      try { msg = JSON.parse(text).error; } catch { msg = text || `Server error (${res.status})`; }
      throw new Error(msg);
    }
    
    const data = await res.json();
    return data.response;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI request timed out. Please try again.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function askAIStream(messages, systemPrompt, onToken, externalSignal) {
  const endpoint = `${getApiBase()}/api/ai/ask/stream`;

  console.log(`[API] Opening AI Stream at: ${endpoint}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  if (externalSignal) {
    externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, systemPrompt }),
    signal: controller.signal,
  }).catch((e) => { clearTimeout(timeout); throw e; });

  clearTimeout(timeout);

  if (!res) throw new Error('No response from AI server');
  if (!res.ok) {
    const text = await res.text().catch(() => `Server error (${res?.status})`);
    throw new Error(text || `Server error (${res.status})`);
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    throw new Error('Server did not return a readable stream for AI responses');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine || !trimmedLine.startsWith('data:')) continue;
      
      // Remove 'data: ' prefix (handles both 'data:' and 'data: ')
      const jsonStr = trimmedLine.replace(/^data:\s*/, '');
      
      try {
        const data = JSON.parse(jsonStr);
        if (data.done) return;
        if (data.token !== undefined && data.token !== null) onToken(data.token);
      } catch (e) {
        // Silent catch for partial JSON chunks, will be picked up in next read
      }
    }
  }
}

/**
 * Fetches commentary for a specific chapter to provide context for the AI.
 * @param {string} commentaryId - e.g., 'matthew_henry'
 */
export async function getCommentary(commentaryId, bookAb3, chapter) {
  const data = await fetchJSON(`https://bible.helloao.org/api/${commentaryId}/${bookAb3}/${chapter}.json`);
  if (!data) return null;
  
  // Format the commentary content into a string for the AI
  return data.chapter.content
    .filter(c => c.type === 'commentary')
    .map(c => {
      if (Array.isArray(c.content)) return c.content.join(' ');
      return c.text || c.content || '';
    })
    .join('\n\n');
}
