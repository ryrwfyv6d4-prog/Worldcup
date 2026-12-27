// The fixture pipeline with no React in it: the openfootball schedule, the
// ESPN months to ask for, turning a scoreboard into games, and laying those
// over the schedule. The app's hook, the CI checks and the worker's Monday
// recap all run this same code.
import { resolveClub } from './teamMatch.js';
import { parseLeagueTxt } from './leagueFeed.js';
import { computeMidseasonRanks, setMidseasonRanks } from './odds.js';

// Base schedule + settled results — openfootball plain-text feeds
export const SOURCES = [
  { div: 1, url: 'https://raw.githubusercontent.com/openfootball/england/master/2026-27/1-premierleague.txt' },
  { div: 2, url: 'https://raw.githubusercontent.com/openfootball/england/master/2026-27/2-championship.txt' },
];

// Live/in-play overlay — ESPN public scoreboard, no key needed. Best-effort:
// if it's down or empty the openfootball base data still stands.
export const ESPN_LEAGUES = [
  { div: 1, code: 'eng.1' },
  { div: 2, code: 'eng.2' },
];
export const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

// Which months to ask ESPN for.
//
// ESPN stopped accepting date ranges. dates=YYYYMMDD-YYYYMMDD now answers
//   400 {"code":400,"message":"Failed to get events endpoint."}
// for every span from three days to a month, on both the site and site.web
// hosts. It went from 200 to 400 between 2 and 19 September with no change at
// our end, and it took the live overlay down silently with it: results only
// appeared once openfootball backfilled, a day or two late.
//
// dates=YYYYMM still works and returns more than the range did — a whole month
// rather than a sliding window.
//
// Still reaching back about ten days, because openfootball backfills late and
// a settled match must not drop out of the app in the gap. Near the start of a
// month that means asking for the previous one too, hence a set.
//
// Exported so scripts/check-scores.mjs runs this exact function rather than a
// copy of it. A copy would drift, and the copy passing while the app starves
// is the failure this whole episode was.
export function espnMonths(now = Date.now()) {
  return [...new Set([-10, 0, 2].map((offset) => {
    const d = new Date(now + offset * 864e5);
    return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }))];
}

const ym = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

// This season runs August 2026 to June 2027. Written down rather than worked
// out from today's date: the old sum rolled into "next season" at the end of
// June and would have taken every result off the final ladder.
const SEASON_FIRST = Date.UTC(2026, 7, 1);
const SEASON_LAST = Date.UTC(2027, 5, 1);

// Every month of the season from August to `aheadDays` from now.
//
// openfootball stopped scoring in October 2026, so ESPN is the only copy of
// every result since: each month is needed, not only the recent ones.
export function seasonMonths(now = Date.now(), aheadDays = 2) {
  const end = Math.min(Math.max(now + aheadDays * 864e5, SEASON_FIRST), SEASON_LAST);
  const out = [];
  for (let d = new Date(SEASON_FIRST); d.getTime() <= end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    out.push(ym(d));
  }
  return out;
}

// Merge ESPN over the base schedule.
//
// Matched on division, home and away, never on the date: each pairing happens
// once a season, and a postponed match keeps its old date in openfootball. It
// used to need the dates within three days, so a match moved further than that
// would never have got its result. If ESPN lists a pairing twice (abandoned and
// replayed), the finished one counts, then a live one, then the later date.
const WEIGHT = { post: 2, in: 1, pre: 0 };
const pairKey = (div, home, away) => `${div}|${home}|${away}`;

export function mergeEspn(base, espnGames) {
  if (!espnGames.length) return base;
  const byPair = new Map();
  for (const g of espnGames) {
    const k = pairKey(g.div, g.home, g.away);
    const had = byPair.get(k);
    const better = !had || WEIGHT[g.state] > WEIGHT[had.state]
      || (WEIGHT[g.state] === WEIGHT[had.state] && String(g.date) > String(had.date));
    if (better) byPair.set(k, g);
  }
  return base.map((f) => {
    const g = byPair.get(pairKey(f.division, f.homeTeam.name, f.awayTeam.name));
    if (!g) return f;

    // ESPN knows the confirmed kick-off; the league feed only knows the slot it
    // was pencilled into. Taken even for a match that has not started, which is
    // when people plan around it.
    const withTime = g.date && g.date !== f.utcDate
      ? { ...f, utcDate: g.date, timeTBC: Boolean(g.tbc) }
      : g.date && f.timeTBC && !g.tbc ? { ...f, timeTBC: false } : f;

    if (f.status === 'FINISHED') return g.state === 'post' ? withTime : f;
    if (g.state === 'pre') return withTime;
    if (g.homeScore == null || g.awayScore == null) return withTime;

    const finished = g.state === 'post';
    let winner = null;
    if (finished) {
      if (g.homeScore > g.awayScore) winner = 'HOME_TEAM';
      else if (g.awayScore > g.homeScore) winner = 'AWAY_TEAM';
      else winner = 'DRAW';
    }
    return {
      ...withTime,
      status: finished ? 'FINISHED' : 'IN_PLAY',
      liveClock: !finished ? g.clock : null,
      score: { home: g.homeScore, away: g.awayScore, winner },
    };
  });
}


// One ESPN scoreboard -> the games mergeEspn wants. Names ESPN uses that we
// can't place go into `unmatched`, so the app can say so.
export function espnGamesFrom(json, div, unmatched = []) {
  const out = [];
  for (const e of json?.events || []) {
    const comp = e.competitions && e.competitions[0];
    if (!comp) continue;
    const hc = (comp.competitors || []).find((c) => c.homeAway === 'home');
    const ac = (comp.competitors || []).find((c) => c.homeAway === 'away');
    if (!hc || !ac) continue;
    const rawHome = hc.team && hc.team.displayName;
    const rawAway = ac.team && ac.team.displayName;
    const home = resolveClub(rawHome);
    const away = resolveClub(rawAway);
    if (!home || !away) {
      if (!home && rawHome) unmatched.push(rawHome);
      if (!away && rawAway) unmatched.push(rawAway);
      continue;
    }
    out.push({
      div,
      home,
      away,
      date: e.date,
      ...(comp.timeValid === false ? { tbc: true } : {}),
      // pre | in | post. A postponed or abandoned match is 'post' but not
      // completed, and must not land as a 0-0.
      state: e.status && e.status.type
        ? (e.status.type.state === 'post' && e.status.type.completed === false ? 'pre' : e.status.type.state)
        : 'pre',
      homeScore: hc.score != null && hc.score !== '' ? Number(hc.score) : null,
      awayScore: ac.score != null && ac.score !== '' ? Number(ac.score) : null,
      clock: e.status?.displayClock ? String(e.status.displayClock).replace(/'+$/, '') : null,
    });
  }
  return out;
}

// The whole season in one go, for callers without the app's caching (the
// worker's recap, the CI checks). `failed` lists every request that did not
// answer: a table built with a month missing looks fine and is wrong, so the
// caller has to know.
export async function loadSeason(fetchImpl = fetch, now = Date.now()) {
  const failed = [];
  const get = async (label, url, read) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetchImpl(url);
        if (r.ok) return await read(r);
      } catch { /* once more */ }
    }
    failed.push(label);
    return [];
  };
  const base = (await Promise.all(SOURCES.map((src) => get(
    `league feed ${src.div}`, src.url,
    async (r) => {
      const list = parseLeagueTxt(await r.text(), src.div);
      if (!list.length) throw new Error('empty');
      return list;
    },
  )))).flat();
  const unmatched = [];
  const games = (await Promise.all(ESPN_LEAGUES.flatMap((lg) => seasonMonths(now).map((month) => get(
    `${lg.code} ${month}`, `${ESPN_BASE}/${lg.code}/scoreboard?dates=${month}`,
    async (r) => espnGamesFrom(await r.json(), lg.div, unmatched),
  ))))).flat();
  const fixtures = mergeEspn(base, games);
  setMidseasonRanks(computeMidseasonRanks(fixtures));
  return { fixtures, failed, unmatched: [...new Set(unmatched)] };
}

// Matches that should have a score by now and don't
export function unscored(fixtures, now = Date.now(), hours = 36) {
  return fixtures.filter((f) => f.utcDate && f.status !== 'FINISHED' && Date.parse(f.utcDate) < now - hours * 3600e3);
}
