import { useState, useEffect } from 'react';
import { HIGHLIGHT_OVERRIDES } from '../data/highlightOverrides.js';

// The worker does the YouTube search. The app used to fall back to searching
// itself, which meant shipping the API keys to everyone who opened the page.
const WORKER_URL = import.meta.env.VITE_WALL_API_URL || '';
const CACHE_KEY = 'yt_hl_v12';

const inFlight = new Map();

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
}
function writeCache(obj) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(obj)); } catch {}
}

async function resolveVideoId(cacheKey, home, away, hs, as_) {
  const cache = readCache();
  if (cache[cacheKey]) return cache[cacheKey];

  // Static overrides for matches where FIFA's YouTube title uses a different country name
  const overrideId = HIGHLIGHT_OVERRIDES[`${home}|${away}`];
  if (overrideId) {
    const c = readCache(); c[cacheKey] = overrideId; writeCache(c);
    return overrideId;
  }

  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);

  const hasScore = hs != null && as_ != null;
  const params = new URLSearchParams({ home, away });
  if (hasScore) { params.set('hs', String(hs)); params.set('as', String(as_)); }

  const promise = (async () => {
    // Worker first — shared R2 cache means one API call per match across all users
    if (WORKER_URL) {
      try {
        const r = await fetch(`${WORKER_URL}/highlight?${params}`);
        const j = await r.json();
        if (j?.videoId) {
          const c = readCache(); c[cacheKey] = j.videoId; writeCache(c);
          inFlight.delete(cacheKey);
          return j.videoId;
        }
      } catch { /* no highlight this time */ }
    }

    inFlight.delete(cacheKey);
    return null;
  })();

  inFlight.set(cacheKey, promise);
  return promise;
}

export function useYouTubeHighlight(home, away, enabled, homeScore, awayScore) {
  const hasScore = homeScore != null && awayScore != null;
  const cacheKey = hasScore ? `${home}|${away}|${homeScore}-${awayScore}` : `${home}|${away}`;

  const [videoId, setVideoId] = useState(() =>
    enabled ? readCache()[cacheKey] || null : null
  );

  useEffect(() => {
    if (!enabled || !WORKER_URL) return;
    let alive = true;
    resolveVideoId(cacheKey, home, away, homeScore, awayScore).then((id) => {
      if (alive && id) setVideoId(id);
    });
    return () => { alive = false; };
  }, [cacheKey, enabled]);

  return videoId ? `https://www.youtube.com/watch?v=${videoId}` : null;
}
