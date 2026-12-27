// The season's plumbing: matching results to fixtures, months, deductions, the
// January positions and what the phone keeps between visits.
import { mergeEspn, seasonMonths, unscored } from '../src/utils/fixturesCore.js';
import { toFetch, missingMonths, gamesOf, withAnswers, readStore, writeStore } from '../src/utils/espnStore.js';
import { leagueTable, divisionComplete, monthOf, monthlyRace } from '../src/utils/scoring.js';
import { ranksFromResults } from '../src/utils/odds.js';
import { TEAMS } from '../src/data/england2027.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL:', name, extra); } };
const at = (s) => Date.parse(s);
const fx = (h, a, date, div = 1, score = null) => ({
  id: `${h}${a}`, division: div, homeTeam: { name: h }, awayTeam: { name: a }, utcDate: date,
  status: score ? 'FINISHED' : 'SCHEDULED',
  score: score ? { home: score[0], away: score[1], winner: score[0] > score[1] ? 'HOME_TEAM' : score[1] > score[0] ? 'AWAY_TEAM' : 'DRAW' } : { home: null, away: null, winner: null },
});
const ev = (h, a, date, state, hs = null, as = null, div = 1) => ({ div, home: h, away: a, date, state, homeScore: hs, awayScore: as, clock: null });
const A = 'Arsenal FC', C = 'Chelsea FC';

console.log('— matching —');
const base = [fx(A, C, '2026-12-05T15:00:00Z')];
let m = mergeEspn(base, [ev(A, C, '2027-04-20T19:00:00Z', 'post', 2, 1)])[0];
check('a match moved four months still gets its result', m.status === 'FINISHED' && m.score.home === 2);
check('and moves to the date it was played', m.utcDate === '2027-04-20T19:00:00Z');
check('the reverse fixture is a different match', mergeEspn(base, [ev(C, A, '2026-12-05T15:00:00Z', 'post', 2, 1)])[0].status === 'SCHEDULED');
m = mergeEspn(base, [ev(A, C, '2026-12-05T15:00:00Z', 'pre', 0, 0), ev(A, C, '2027-02-02T19:00:00Z', 'post', 0, 3)])[0];
check('abandoned then replayed: the finished one counts', m.score.away === 3 && m.utcDate.startsWith('2027-02'));
check('a settled league-feed score is kept', mergeEspn([fx(A, C, '2026-09-05T15:00:00Z', 1, [1, 0])], [ev(A, C, '2026-09-05T15:00:00Z', 'post', 4, 4)])[0].score.home === 1);

console.log('— months —');
check('December', seasonMonths(at('2026-12-28T00:00:00Z')).join() === '202608,202609,202610,202611,202612');
check('over New Year', seasonMonths(at('2027-01-01T00:00:00Z')).at(-1) === '202701');
check('still this season in July', seasonMonths(at('2027-07-20T00:00:00Z')).length === 11 && seasonMonths(at('2027-07-20T00:00:00Z'))[0] === '202608');
check('Melbourne month: a Saturday evening in England on the 31st is the 1st there', monthOf('2026-10-31T17:30:00Z').m === 10);
check('and an afternoon on the 30th is not', monthOf('2026-10-30T12:00:00Z').m === 9);
const race = monthlyRace({ X: [A] }, [fx(A, C, '2026-10-31T17:30:00Z', 1, [1, 0])], at('2026-12-02T00:00:00Z'));
check('the race files it under November', race.find((r) => r.m === 10).winners[0] === 'X' && race.find((r) => r.m === 9).winners.length === 0);

console.log('— deductions and January positions —');
const S = 'Southampton FC';
const champ = TEAMS.filter((t) => t.div === 2).map((t) => t.name);
const other = champ.find((n) => n !== S);
const t2 = leagueTable([fx(S, other, '2026-09-01T15:00:00Z', 2, [2, 0])], 2);
check('three points less four', t2.find((r) => r.team === S).pts === -1);
check('not taken off the home split', leagueTable([fx(S, other, '2026-09-01T15:00:00Z', 2, [2, 0])], 2, 'home').find((r) => r.team === S).pts === 3);
// a round robin, everyone plays everyone, random scores: positions must match the table
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const rr = [];
for (const div of [1, 2]) {
  const names = TEAMS.filter((t) => t.div === div).map((t) => t.name);
  for (const h of names) for (const a of names) if (h < a) rr.push(fx(h, a, '2026-11-01T15:00:00Z', div, [Math.floor(rnd() * 3), Math.floor(rnd() * 3)]));
}
const ranks = ranksFromResults(rr);
check('January positions are the table on screen', [1, 2].every((d) => leagueTable(rr, d).every((r, i) => ranks[r.team] === i + 1)));
const withJan = [...rr, fx(C, A, '2027-01-02T15:00:00Z', 1, [9, 0])];
check('January results do not move them', JSON.stringify(ranksFromResults(withJan)) === JSON.stringify(ranks));
check('an unfinished season is not complete', !divisionComplete(rr, 1));

console.log('— what the phone keeps —');
const now = at('2027-01-15T12:00:00Z');
const g = (n, state = 'post') => [ev(A, C, '2026-10-10T15:00:00Z', state, n, 0)];
check('a new phone asks for everything', toFetch({}, now).length === 2 * seasonMonths(now, 62).length);
let store = withAnswers({}, toFetch({}, now).map((x) => ({ key: x.key, games: g(1) })), now);
check('then only for the live months', new Set(toFetch(store, now + 60e3).map((x) => x.month)).size === 1);
check('and older ones again after six hours', toFetch(store, now + 7 * 3600e3).length === toFetch({}, now).length);
check('nothing is missing', missingMonths(store, now).length === 0);
const lost = { ...store }; delete lost['1|202610'];
check('a month never loaded is reported', missingMonths(lost, now).join() === '1|202610');
check('a failed month keeps its old answer', withAnswers(store, [], now + 9e6)['1|202610'].games.length === 1);
check('a slow old reply cannot replace a newer one', withAnswers(store, [{ key: '1|202610', games: [] }], now - 1000)['1|202610'].games.length === 1);
check('December survives January arriving', missingMonths(store, at('2027-01-20T00:00:00Z')).length === 0);
const liveStore = { '1|202701': { ts: now, games: g(1, 'in') } };
check('a live score shows while fresh', gamesOf(liveStore, now + 60e3)[0].state === 'in');
check('but not an hour later', gamesOf(liveStore, now + 3600e3)[0].state === 'pre');
const mem = {}; const st = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }, removeItem: (k) => { delete mem[k]; } };
writeStore(st, store);
check('survives a round trip', Object.keys(readStore(st)).length === Object.keys(store).length);
check('no storage at all is fine', Object.keys(readStore(null)).length === 0);
mem.epl_espn_months_v2 = '{"1|202610":{"ts":"x"}}';
check('junk is ignored', Object.keys(readStore(st)).length === 0);
check('late results are spotted', unscored(base, at('2026-12-08T00:00:00Z')).length === 1 && unscored(base, at('2026-12-05T18:00:00Z')).length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
