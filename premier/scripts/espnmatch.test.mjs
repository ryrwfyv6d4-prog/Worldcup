// The match centre's numbers from ESPN's event log: xG, halves, players.
import { espnMatch, xgOf } from '../src/utils/espnMatch.js';
import { previousMatch } from '../src/hooks/useTeamNews.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL:', name, extra); } };

console.log('— xG —');
const spot = { x: 89.5, y: 50 };
check('closer is better', xgOf({ x: 95, y: 50 }) > xgOf(spot) && xgOf(spot) > xgOf({ x: 75, y: 50 }));
check('central beats wide', xgOf(spot) > xgOf({ x: 89.5, y: 75 }));
check('left and right are the same', xgOf({ x: 88, y: 40 }) === xgOf({ x: 88, y: 60 }));
check('a foot beats a header', xgOf(spot) > xgOf({ ...spot, text: 'header from the centre of the box' }));
check('from the goal line is still a probability', xgOf({ x: 100, y: 50 }) > 0 && xgOf({ x: 100, y: 50 }) < 1);
check('a penalty is a penalty', xgOf({ penalty: true }) === 0.8);

console.log('— a match —');
const POS = ['G', 'RB', 'LB', 'CM-R', 'CD-R', 'CD-L', 'RM', 'CM-L', 'CF-L', 'CF-R', 'LM'];
const team = (name, id, homeAway) => {
  const roster = POS.map((pos, i) => ({
    athlete: { id: `${id}${i + 1}`, displayName: `${name} ${i + 1}` }, position: { abbreviation: pos },
    starter: true, subbedIn: false, subbedOut: i === 10, jersey: String(i + 1),
    stats: [{ name: 'totalShots', value: 0 }],
    plays: i === 10 ? [{ clock: { displayValue: "60'" }, substitution: true }] : [],
  }));
  roster.push({ athlete: { id: `${id}12`, displayName: `${name} 12` }, position: { abbreviation: 'SUB' }, starter: false, subbedIn: true, subbedOut: false, jersey: '12', stats: [], plays: [{ clock: { displayValue: "60'" }, substitution: true }] });
  return {
    raw: { homeAway, team: { id, displayName: name }, formation: '4-4-2', roster },
    tidy: {
      teamId: id, team: name, formation: '4-4-2',
      xi: roster.slice(0, 11).map((p, i) => ({ id: p.athlete.id, name: p.athlete.displayName, full: p.athlete.displayName, jersey: p.jersey, pos: POS[i], place: i + 1 })),
      bench: [{ id: `${id}12`, name: `${name} 12`, full: `${name} 12`, jersey: '12', pos: 'SUB', place: 99 }],
    },
  };
};
const H = team('Home', 'h', 'home'), A = team('Away', 'a', 'away');
let pid = 0;
const play = (type, t, half, min, extra = {}) => ({ play: { id: ++pid, type: { type }, team: { displayName: t }, period: { number: half }, clock: { displayValue: `${min}'` }, text: '', fieldPositionX: 90, fieldPositionY: 60, participants: [{ athlete: { displayName: `${t} 9` } }], ...extra } });
const foul = play('foul', 'Away', 1, 20);
const log = [
  play('shot-on-target', 'Home', 1, 10), play('goal', 'Home', 1, 30), play('shot-blocked', 'Away', 2, 70),
  play('own-goal', 'Home', 2, 80), play('penalty---missed', 'Away', 2, 85), foul, foul, play('corner-awarded', 'Home', 2, 50),
];
const box = (id, o) => ({ team: { id }, statistics: Object.entries(o).map(([name, v]) => ({ name, displayValue: String(v) })) });
const summary = { rosters: [H.raw, A.raw], commentary: log, boxscore: { teams: [
  box('h', { totalShots: 2, shotsOnTarget: 3, foulsCommitted: 0, wonCorners: 1 }),
  box('a', { totalShots: 2, shotsOnTarget: 0, foulsCommitted: 1, wonCorners: 0 }),
] } };
const d = espnMatch(summary, H.tidy, A.tidy, { finished: true });
check('an own goal is not a shot', d.shots.length === 4 && d.shots.filter((s) => s.goal).length === 1);
check("the attack's left is drawn on the left", d.shots[0].y < 34);
check('everyone is placed', [...d.home.xi, ...d.away.xi].every((p) => p.x != null && p.y != null));
check('left back on the left, right back on the right', d.home.xi[2].x > d.home.xi[1].x);
check('shots belong to whoever took them', d.home.xi[8].shots === 2 && d.away.xi[8].shots === 2);
check('minutes for a sub and the one replaced', d.home.xi[10].minutes === 60 && d.home.subs[0].on === 60 && d.home.subs[0].minutes === 30);
const first = d.halves[0].groups[0].rows, get = (k) => first.find((r) => r.key === k);
check('halves split the shots', get('totalShots').home === '2' && get('totalShots').away === '0');
check('one foul listed twice counts once', get('foulsCommitted').away === '1');
check("a row that disagrees with ESPN's total is left out", !get('shotsOnTarget'));
check('home on top early, away late', d.pressure[30].v > 0 && d.pressure[85].v < 0);
check('no second half yet, no halves', espnMatch({ ...summary, commentary: log.filter((c) => c.play.period.number === 1) }, H.tidy, A.tidy).halves.length === 0);
check('nothing at all is survivable', espnMatch({}, H.tidy, A.tidy).shots.length === 0 && espnMatch({}, null, null) === null);

console.log('— last time out —');
const f = (id, h, a, utcDate, status = 'FINISHED') => ({ id, homeTeam: { name: h }, awayTeam: { name: a }, utcDate, status });
const list = [f(1, 'X', 'Y', '2026-12-01'), f(2, 'Z', 'X', '2026-12-10'), f(3, 'X', 'Q', '2026-12-20', 'SCHEDULED'), f(4, 'X', 'W', '2027-01-02')];
check('the latest finished game before this one', previousMatch('X', '2026-12-28', list).id === 2);
check('none is fine', previousMatch('N', '2026-12-28', list) === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
