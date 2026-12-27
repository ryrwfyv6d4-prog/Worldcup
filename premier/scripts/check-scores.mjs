// Is the app right, today, on real data?
//
// Runs the app's own pipeline (not a copy of it: a copy drifts, and a copy
// passing while the app starves is exactly what happened in September) and
// exits 1 when a person opening the app would see something wrong:
//
//   · a feed or a month of scores not answering
//   · a club name we don't recognise
//   · past matches with no score, anywhere in the season
//   · a league table that disagrees with ESPN's official one, which is also
//     how a points deduction shows up
//   · January prices still not frozen after New Year
//   · the worker not answering
//
// FotMob being down is reported but doesn't fail the run: the app falls back
// to ESPN's line-ups and nothing on our side can fix it.
import { loadSeason, unscored, ESPN_LEAGUES } from '../src/utils/fixturesCore.js';
import { resolveClub } from '../src/utils/teamMatch.js';
import { getTeam } from '../src/data/england2027.js';
import { leagueTable } from '../src/utils/scoring.js';
import { januaryPricesFinal, RECALIBRATION } from '../src/utils/odds.js';
import { loadDetail } from '../src/hooks/useMatchDetail.js';
import { roundRecap } from '../src/utils/matchday.js';
import { recapPayload } from '../../worker/src/alerts.js';

const WORKER = 'https://worldcup.phil-remington.workers.dev';
const short = (n) => getTeam(n)?.short || n;
const label = (f) => `${short(f.homeTeam.name)} v ${short(f.awayTeam.name)}`;
const now = Date.now();
const problems = [], warnings = [];
const bad = (m) => { problems.push(m); console.log(`  ✗ ${m}`); };
const warn = (m) => { warnings.push(m); console.log(`  ! ${m}`); };
const ok = (m) => console.log(`  ✓ ${m}`);
const getJson = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

console.log('=== Feeds ===');
const { fixtures, failed, unmatched } = await loadSeason((u) => fetch(u, { signal: AbortSignal.timeout(30000) }), now);
if (failed.length) bad(`no answer from: ${failed.join(', ')}`); else ok('every feed and month answered');
if (unmatched.length) bad(`club names we don't recognise: ${unmatched.join(' | ')}`); else ok('every club name recognised');
if (fixtures.length !== 932) bad(`expected 932 fixtures, have ${fixtures.length}`); else ok('932 fixtures');

console.log('\n=== Results ===');
const done = fixtures.filter((f) => f.status === 'FINISHED');
const late = unscored(fixtures, now);
// A few postponed matches sit on their old date until a new one is announced
const ALLOWED = 6;
for (const f of late.slice(0, 12)) console.log(`    ${f.utcDate.slice(0, 10)} ${label(f)}: no score`);
if (late.length > ALLOWED) bad(`${late.length} past matches have no score`);
else if (late.length) warn(`${late.length} past match(es) with no score, probably postponed`);
else ok(`${done.length} finished, none missing a score`);

console.log('\n=== Tables against ESPN\'s own ===');
for (const lg of ESPN_LEAGUES) {
  try {
    const j = await getJson(`https://site.api.espn.com/apis/v2/sports/soccer/${lg.code}/standings`);
    const entries = (j.children?.[0]?.standings ?? j.standings)?.entries || [];
    const theirs = new Map(entries.map((e) => {
      const v = (n) => e.stats.find((x) => x.name === n)?.value;
      return [resolveClub(e.team.displayName), { p: v('gamesPlayed'), pts: v('points'), rank: v('rank') }];
    }));
    const ours = leagueTable(fixtures, lg.div);
    // Only clubs level on games played: the two can be a match apart mid-evening
    const off = ours.filter((r) => theirs.get(r.team)?.p === r.p && theirs.get(r.team).pts !== r.pts);
    for (const r of off) bad(`${short(r.team)}: we have ${r.pts} pts, ESPN ${theirs.get(r.team).pts}. Points deduction? See POINTS_DEDUCTIONS`);
    if (theirs.size !== ours.length) bad(`${lg.code}: ESPN lists ${theirs.size} clubs, we have ${ours.length}`);
    else if (!off.length) ok(`${lg.code} matches (${short(ours[0].team)} top on ${ours[0].pts})`);
  } catch (e) { warn(`${lg.code} official table: ${e.message}`); }
}

console.log('\n=== January prices ===');
if (januaryPricesFinal()) ok('frozen');
else if (now >= RECALIBRATION) bad('not frozen: run scripts/freeze-ranks.mjs');
else ok('provisional until 1 January');

console.log('\n=== Match centre ===');
const newest = (div) => done.filter((f) => f.division === div).sort((a, b) => b.utcDate.localeCompare(a.utcDate))[0];
for (const { div } of ESPN_LEAGUES) {
  const f = newest(div);
  if (!f) continue;
  try {
    const d = await loadDetail(f, AbortSignal.timeout(30000));
    if (d?.found) ok(`${label(f)}: line-ups ${d.lineups ? 'yes' : 'no'}`); else bad(`${label(f)}: not found on ESPN`);
  } catch (e) { bad(`${label(f)}: ${e.message}`); }
}

console.log('\n=== Worker ===');
try {
  const st = await getJson(`${WORKER}/epl/state`);
  const players = Object.keys(st?.assignments || {}).length;
  if (players) ok(`${players} players`); else bad('no draw in the shared state');
  const p = recapPayload(roundRecap(st.assignments || {}, fixtures, st.manualMedals || {}, st.bonusPoints || {}));
  if (p) ok(`recap would read: ${p.title} / ${p.body}`);
  const k = await getJson(`${WORKER}/epl/push/key`);
  if (k.publicKey?.length > 80) ok('goal alert key'); else bad('no goal alert key');
  // Asked for by name only: nothing is sent that could change anything
  const o = await fetch(`${WORKER}/epl/state`, { method: 'OPTIONS', signal: AbortSignal.timeout(30000) });
  if (/x-admin-pin/i.test(o.headers.get('access-control-allow-headers') || '')) ok('admin PIN supported');
  else bad('the live worker has no admin PIN check: an old version was deployed');
} catch (e) { bad(`worker: ${e.message}`); }
for (const { div } of ESPN_LEAGUES) {
  const f = newest(div);
  if (!f) continue;
  const q = new URLSearchParams({
    date: f.utcDate.slice(0, 10).replace(/-/g, ''),
    home: f.homeTeam.name, homeShort: short(f.homeTeam.name), away: f.awayTeam.name, awayShort: short(f.awayTeam.name),
  });
  try {
    const d = await getJson(`${WORKER}/epl/matchstats?${q}`);
    if (d.found) ok(`FotMob: ${label(f)}`); else warn(`FotMob: ${label(f)} unavailable (${d.reason || 'not listed'})`);
  } catch (e) { warn(`FotMob: ${e.message}`); }
}

console.log('\n──────────────────────────────────────────');
console.log(problems.length ? `NEEDS ATTENTION\n${problems.map((p) => `  · ${p}`).join('\n')}` : 'The app is right.');
if (warnings.length) console.log(`Worth knowing\n${warnings.map((p) => `  · ${p}`).join('\n')}`);
process.exit(problems.length ? 1 : 0);
