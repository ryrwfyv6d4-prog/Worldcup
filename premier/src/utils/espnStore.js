// What ESPN has told this phone, kept one division and month at a time.
//
// Results used to live in two places (a live window held in memory, older
// months cached as one lump), so every cold open showed the ladder without the
// recent games, one failed request could replace a good copy with a partial
// one, and a month turning over could drop its results on the way from one
// place to the other. Here a month is only ever replaced by a newer answer for
// that same month, and the last good copy shows until then.
//
// No React and no fetch in here, so it can be tested as it runs.
import { ESPN_LEAGUES, espnMonths, seasonMonths } from './fixturesCore.js';

export const STORE_KEY = 'epl_espn_months_v2';
const SETTLED_TTL = 6 * 3600e3;    // months outside the live window: corrections and new dates
const LIVE_STALE = 15 * 60e3;      // an "in play" score older than this is not live any more
const AHEAD_DAYS = 62;             // confirmed kick-off times for the next couple of months

const keyOf = (div, month) => `${div}|${month}`;

export function readStore(storage) {
  try {
    const s = JSON.parse(storage.getItem(STORE_KEY) || 'null');
    if (!s || typeof s !== 'object') return {};
    return Object.fromEntries(Object.entries(s).filter(([, v]) => v && Array.isArray(v.games) && Number.isFinite(v.ts)));
  } catch { return {}; }
}
export function writeStore(storage, store) {
  try {
    storage.setItem(STORE_KEY, JSON.stringify(store));
    storage.removeItem('epl_espn_backfill_v1');
  } catch { /* private window or full: memory still has it */ }
}

const every = (months) => ESPN_LEAGUES.flatMap((lg) => months.map((month) => ({ ...lg, month, key: keyOf(lg.div, month) })));

// What to ask for now: the live window every time, everything else when it is
// missing or a few hours old.
export function toFetch(store, now = Date.now()) {
  const live = new Set(espnMonths(now));
  return every(seasonMonths(now, AHEAD_DAYS))
    .filter((x) => live.has(x.month) || !store[x.key] || now - store[x.key].ts >= SETTLED_TTL);
}

// Months already played that this phone has never managed to load. While there
// are any, the totals are wrong.
export function missingMonths(store, now = Date.now()) {
  return every(seasonMonths(now, 0)).filter((x) => !store[x.key]).map((x) => x.key);
}

// When the live window was last fully answered
export function liveAsOf(store, now = Date.now()) {
  const season = new Set(seasonMonths(now, 0));
  const ts = every(espnMonths(now).filter((m) => season.has(m))).map((x) => store[x.key]?.ts ?? 0);
  return ts.length ? Math.min(...ts) : now;
}

export function gamesOf(store, now = Date.now()) {
  return Object.values(store).flatMap(({ ts, games }) => (now - ts > LIVE_STALE
    ? games.map((g) => (g.state === 'in' ? { ...g, state: 'pre' } : g))
    : games));
}

// Lay answers over what we had. `answers` is [{ key, games }], good ones only.
export function withAnswers(store, answers, ts) {
  const next = { ...store };
  for (const a of answers) if (!next[a.key] || next[a.key].ts <= ts) next[a.key] = { ts, games: a.games };
  return next;
}
