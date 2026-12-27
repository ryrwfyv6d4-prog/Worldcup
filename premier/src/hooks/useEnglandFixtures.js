import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { TEAMS } from '../data/england2027.js';
import { computeMidseasonRanks, setMidseasonRanks } from '../utils/odds.js';
import { parseLeagueTxt } from '../utils/leagueFeed.js';
import { SOURCES, ESPN_BASE, mergeEspn, espnGamesFrom } from '../utils/fixturesCore.js';
import {
  readStore, writeStore, toFetch, missingMonths, liveAsOf, gamesOf, withAnswers,
} from '../utils/espnStore.js';

// The feed plumbing lives in utils/fixturesCore.js so the worker's recap and
// the CI checks run exactly the same code as the app, and what this phone has
// been told so far lives in utils/espnStore.js.

// Bumped whenever the parser changes shape. Fixtures are cached ALREADY
// PARSED, so a parser fix does nothing for anyone still holding a good-looking
// cache entry written by the old one.
const CACHE_KEY = 'epl_fixtures_cache_v4';
const CACHE_TTL = 30 * 60 * 1000;
const POLL_GAP = 55 * 1000;

// Cached fixtures are only worth keeping if every club in them is still a club
// we recognise. Deliberately an exact check rather than resolveClub: the parser
// pins every name to canonical before caching, so anything merely resolvable
// came from an older parser and the whole entry has to go.
const KNOWN_CLUBS = new Set(TEAMS.map((t) => t.name));
function cacheLooksSane(fixtures) {
  return Array.isArray(fixtures) && fixtures.length > 0
    && fixtures.every((f) => KNOWN_CLUBS.has(f?.homeTeam?.name) && KNOWN_CLUBS.has(f?.awayTeam?.name));
}

// Returned however old it is. The schedule hardly changes, so an old copy
// beats the empty app you used to get when the league feed was down.
function readCache() {
  try {
    const { ts, data } = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') || {};
    if (!ts) return null;
    if (!cacheLooksSane(data?.fixtures)) { localStorage.removeItem(CACHE_KEY); return null; }
    return { fixtures: data.fixtures, ts };
  } catch { return null; }
}
function writeCache(fixtures) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data: { fixtures } })); } catch { /* ignore */ }
}
const storage = () => { try { return window.localStorage; } catch { return null; } };

export function useEnglandFixtures() {
  const [cached] = useState(readCache);
  const [fixtures, setFixtures] = useState(() => cached?.fixtures || []);
  const [lastFetched, setLastFetched] = useState(() => cached?.ts || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [store, setStore] = useState(() => readStore(storage()));
  const [espn, setEspn] = useState({ tried: false, failed: [], unmatched: [], at: 0 });

  const fixturesRef = useRef(fixtures);
  fixturesRef.current = fixtures;
  const storeRef = useRef(store);
  const lastEspnRef = useRef(0);
  const lastFetchRef = useRef(cached?.ts || 0);
  const mergedRef = useRef([]);

  const fetchEspn = useCallback(async () => {
    const startedAt = Date.now();
    lastEspnRef.current = startedAt;
    const unmatched = [];
    const failed = [];
    const answers = [];
    await Promise.all(toFetch(storeRef.current, startedAt).map(async ({ div, code, month, key }) => {
      // One retry, because a single blip used to cost a division its scores
      // until somebody happened to reopen the app.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(`${ESPN_BASE}/${code}/scoreboard?dates=${month}`);
          if (!res.ok) continue;
          answers.push({ key, games: espnGamesFrom(await res.json(), div, unmatched) });
          return;
        } catch { /* try once more */ }
      }
      failed.push(`${code} ${month}`);
    }));
    // Two of these can be in the air at once. Each month keeps whichever answer
    // was asked for last, so a slow old reply can't undo a newer score.
    storeRef.current = withAnswers(storeRef.current, answers, startedAt);
    setStore(storeRef.current);
    writeStore(storage(), storeRef.current);
    setEspn({ tried: true, failed, unmatched: [...new Set(unmatched)], at: Date.now() });
  }, []);

  const fetchData = useCallback(async (force = false) => {
    if (!force && Date.now() - lastFetchRef.current < CACHE_TTL) return;
    setLoading(true);
    setError(null);
    // Each division on its own: one file failing used to empty the whole app
    const results = await Promise.all(SOURCES.map(async (s) => {
      try {
        const res = await fetch(s.url);
        if (!res.ok) return null;
        const list = parseLeagueTxt(await res.text(), s.div);
        // A format change upstream parses to nothing, or to clubs we have
        // never heard of, without throwing
        return cacheLooksSane(list) ? list : null;
      } catch { return null; }
    }));
    const all = SOURCES.flatMap((s, i) => results[i] || fixturesRef.current.filter((f) => f.division === s.div));
    const haveBoth = SOURCES.every((s) => all.some((f) => f.division === s.div));
    if (haveBoth) {
      setFixtures(all);
      if (results.every(Boolean)) {
        writeCache(all);
        setLastFetched(Date.now());
        lastFetchRef.current = Date.now();
      }
    } else if (Array.isArray(window.__EPL_SNAPSHOT__)) {
      // Sandboxed/offline builds carry a baked-in fixture snapshot
      setFixtures(window.__EPL_SNAPSHOT__);
      setLastFetched(window.__EPL_SNAPSHOT_TS__ || null);
    } else {
      setError("Can't load the fixtures. Check your connection and try again.");
    }
    setLoading(false);
  }, []);

  useEffect(() => { fetchData(); fetchEspn(); }, [fetchData, fetchEspn]);

  // Poll ESPN only around kick-offs, only while the tab is visible
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      // Until the result has had a full day to land: a match still not marked
      // finished hours later is precisely the one worth asking about.
      const nearGame = mergedRef.current.some((f) => {
        if (!f.utcDate || f.status === 'FINISHED') return false;
        const t = new Date(f.utcDate).getTime();
        return now > t - 15 * 60 * 1000 && now < t + 24 * 3600 * 1000;
      });
      // A month we have never had is worth asking for whatever is on
      if (!nearGame && !missingMonths(storeRef.current, now).length) return;
      if (now - lastEspnRef.current > POLL_GAP) fetchEspn();
    }, 30 * 1000);
    // Coming back to the app is the moment to catch up, and there is no single
    // event that always means it. An installed PWA resumed from the background
    // on iOS can fire pageshow without visibilitychange; a desktop tab fires
    // focus; a phone unlock fires visibilitychange. All are listened for and
    // the throttle stops them tripling up.
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastEspnRef.current <= POLL_GAP) return;
      fetchEspn();
      fetchData();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
    };
  }, [fetchEspn, fetchData]);

  const merged = useMemo(() => mergeEspn(fixtures, gamesOf(store)), [fixtures, store]);
  mergedRef.current = merged;

  // Register the January positions before any component prices a fixture.
  // useMemo runs during this hook's render, which is above every consumer.
  useMemo(() => { setMidseasonRanks(computeMidseasonRanks(merged)); }, [merged]);

  const missing = missingMonths(store);
  const asOf = liveAsOf(store);
  return {
    fixtures: merged,
    loading,
    error,
    lastFetched,
    scores: {
      // false until every month played so far is in, or we have tried and failed
      ready: missing.length === 0 || espn.tried,
      incomplete: missing.length > 0,
      // the live months haven't answered for a while, and the last try failed
      stale: missing.length === 0 && espn.failed.length > 0 && Date.now() - asOf > 30 * 60 * 1000,
      asOf,
      failed: espn.failed,
      unmatched: espn.unmatched,
    },
    refresh: () => Promise.all([fetchData(true), fetchEspn()]),
  };
}
