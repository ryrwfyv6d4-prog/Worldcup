// The match centre's deeper numbers, worked out from ESPN's match feed: where
// everyone lined up, each player's match, every shot, xG, the halves, and who
// was on top when.
//
// FotMob used to supply these and stopped answering our server in the autumn
// of 2026. ESPN logs every shot, corner, foul and offside with a minute and a
// position, for both divisions, and over the season to Christmas those logs
// matched its own shot totals for every team in every match.
import { buildShape } from './formation.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
// "45'+2'" is minute 45
const minuteOf = (clock) => num(parseInt(clock, 10));

// ── xG ──────────────────────────────────────────────────────────────────────
// ESPN doesn't publish xG for these leagues, so this is our own: a logistic
// regression on 12,172 shots from the first 446 matches of 2026/27 (both
// divisions). Checked on matches it had not seen: shots it rates 0.13 went in
// 14% of the time, shots it rates 0.33 went in 32% of the time.
//
// "From a free kick" is left out on purpose. ESPN only writes it when the free
// kick goes in, so it would give away the answer.
const PENALTY = 0.8;      // 69 scored of 85
export function xgOf({ x, y, text = '', penalty = false }) {
  if (penalty) return PENALTY;
  const dx = Math.max((100 - x) * 1.05, 0.3);
  const dy = Math.abs(y - 50) * 0.68;
  const dist = Math.hypot(dx, dy);
  let angle = Math.atan2(7.32 * dx, dx * dx + dy * dy - 3.66 ** 2);
  if (angle < 0) angle += Math.PI;
  const header = /header/.test(text) ? 1 : 0;
  const z = -1.7584 - 0.0772 * dist + 1.4709 * angle - 0.2326 * header - 0.1003 * header * dist
    + (/fast break/.test(text) ? 1.608 : 0)
    + (/through ball/.test(text) ? 1.1615 : 0)
    - (/with a cross/.test(text) ? 0.3913 : 0);
  return 1 / (1 + Math.exp(-z));
}

// ── The event log ───────────────────────────────────────────────────────────
// A foul is listed twice, once for each player in it, under one play id
function playsOf(commentary, homeName) {
  const seen = new Set();
  const out = [];
  for (const c of commentary || []) {
    const p = c.play;
    if (!p?.type?.type || !p.team?.displayName || seen.has(p.id)) continue;
    seen.add(p.id);
    const type = p.type.type;
    out.push({
      type,
      side: p.team.displayName === homeName ? 'home' : 'away',
      half: p.period?.number || 1,
      min: minuteOf(p.clock?.displayValue) ?? 0,
      x: num(p.fieldPositionX), y: num(p.fieldPositionY),
      text: p.text || '',
      who: p.participants?.[0]?.athlete?.displayName || null,
      // own-goal is neither: nobody was shooting
      isShot: /^(goal|shot|penalty)/.test(type),
      isGoal: /^goal/.test(type) || type === 'penalty---scored',
      isPenalty: /^penalty/.test(type),
    });
  }
  return out;
}

function shotsOf(plays) {
  return plays.filter((p) => p.isShot && (p.isPenalty || (p.x != null && p.y != null))).map((p) => ({
    side: p.side,
    half: p.half,
    min: p.min,
    name: p.who || '',
    // metres on a 105 x 68 pitch, both sides attacking the same goal, seen
    // from behind the attack so their left is our left
    x: round(p.isPenalty ? 94 : p.x * 1.05, 1),
    y: round(p.isPenalty ? 34 : (100 - p.y) * 0.68, 1),
    xg: xgOf({ x: p.x, y: p.y, text: p.text, penalty: p.isPenalty }),
    goal: p.isGoal,
    onTarget: p.isGoal || p.type === 'shot-on-target' || p.type === 'penalty---saved',
    blocked: p.type === 'shot-blocked',
  }));
}

// ── Each half ───────────────────────────────────────────────────────────────
// ESPN gives totals for the match only, so the halves are counted from the
// log. A row is shown only when its two halves add up to ESPN's own total:
// now and then the two disagree by one, and a page that contradicts itself is
// worse than a page with one row fewer.
const HALF_ROWS = [
  { key: 'totalShots', label: 'Shots', count: (p) => p.isShot },
  { key: 'shotsOnTarget', label: 'On target', count: (p) => p.isGoal || p.type === 'shot-on-target' || p.type === 'penalty---saved' },
  { key: 'blockedShots', label: 'Blocked shots', count: (p) => p.type === 'shot-blocked' },
  { key: 'wonCorners', label: 'Corners', count: (p) => p.type === 'corner-awarded' },
  { key: 'foulsCommitted', label: 'Fouls', low: true, count: (p) => p.type === 'foul' || p.type === 'handball' },
  { key: 'offsides', label: 'Offsides', low: true, count: (p) => p.type === 'offside' },
];

export function row(key, label, h, a, { low = false, dp = 0 } = {}) {
  const total = h + a;
  const cmp = Math.sign(h - a) * (low ? -1 : 1);
  return {
    key, label, home: h.toFixed(dp), away: a.toFixed(dp),
    better: cmp > 0 ? 'home' : cmp < 0 ? 'away' : null,
    homeShare: total > 0 ? (h / total) * 100 : 50,
  };
}
const xgRow = (shots) => {
  const sum = (side) => shots.filter((s) => s.side === side).reduce((n, s) => n + s.xg, 0);
  return row('xg', 'xG (our estimate)', sum('home'), sum('away'), { dp: 2 });
};

function halvesOf(plays, shots, totals) {
  if (!plays.some((p) => p.half === 2)) return [];
  const n = (side, half, test) => plays.filter((p) => p.side === side && p.half === half && test(p)).length;
  const usable = HALF_ROWS.filter((r) => ['home', 'away'].every((side) => (
    totals[side][r.key] === n(side, 1, r.count) + n(side, 2, r.count)
  )));
  return [[1, 'FirstHalf', '1st half'], [2, 'SecondHalf', '2nd half']].map(([half, key, label]) => ({
    key,
    label,
    groups: [{
      title: label,
      rows: [
        ...(shots.length ? [xgRow(shots.filter((s) => s.half === half))] : []),
        ...usable.map((r) => row(r.key, r.label, n('home', half, r.count), n('away', half, r.count), r)),
      ],
    }],
  }));
}

// ── Pressure ────────────────────────────────────────────────────────────────
// Shots (weighed by how good they were) and corners, spread over the minutes
// around them. Above zero the home side is on top.
function pressureOf(plays, shots, last) {
  const marks = [
    ...shots.map((s) => ({ min: s.min, side: s.side, w: 0.25 + s.xg })),
    ...plays.filter((p) => p.type === 'corner-awarded').map((p) => ({ min: p.min, side: p.side, w: 0.2 })),
  ];
  if (marks.length < 4) return [];
  return Array.from({ length: last + 1 }, (_, m) => ({
    m,
    v: round(marks.reduce((n, k) => n + (k.side === 'home' ? 1 : -1) * k.w * Math.exp(-(((m - k.min) / 3) ** 2)), 0), 3),
  }));
}

// ── Players ─────────────────────────────────────────────────────────────────
function playerOf(raw, base, slot, shots, last, finished) {
  const st = Object.fromEntries((raw.stats || []).map((s) => [s.name, num(s.value ?? s.displayValue) ?? 0]));
  const at = (test) => minuteOf((raw.plays || []).find(test)?.clock?.displayValue);
  const swaps = (raw.plays || []).filter((p) => p.substitution).map((p) => minuteOf(p.clock?.displayValue));
  const on = raw.subbedIn ? swaps[0] ?? null : null;
  const off = raw.subbedOut ? swaps[swaps.length - 1] ?? null : null;
  const sentOff = at((p) => p.redCard);
  const played = raw.starter || raw.subbedIn;
  const xg = shots.reduce((n, s) => n + s.xg, 0);
  const isGK = base.pos === 'G' || base.pos === 'GK';

  const line = (label, v, always) => (v > 0 || always ? [[label, String(v)]] : []);
  const groups = !played ? [] : [
    isGK && { title: 'In goal', rows: [
      ...line('Saves', st.saves ?? 0, true), ...line('Conceded', st.goalsConceded ?? 0, true)] },
    { title: 'Attack', rows: [
      ...line('Goals', st.totalGoals), ...line('Assists', st.goalAssists),
      ...line('Shots', st.totalShots ?? 0, !isGK), ...line('On target', st.shotsOnTarget),
      ...(shots.length ? [['xG (our estimate)', xg.toFixed(2)]] : []),
      ...line('Offsides', st.offsides)] },
    { title: 'Fouls', rows: [
      ...line('Fouls', st.foulsCommitted ?? 0, !isGK), ...line('Fouled', st.foulsSuffered ?? 0, !isGK)] },
  ].filter((g) => g && g.rows.length);

  return {
    id: base.id,
    name: base.name,
    full: base.full || base.name,
    shirt: base.jersey || null,
    x: slot?.x ?? null,
    y: slot?.y ?? null,
    on, off,
    minutes: finished && played ? Math.max(1, (off ?? sentOff ?? last) - (on ?? 0)) : null,
    goals: st.totalGoals || 0,
    og: st.ownGoals || 0,
    assists: st.goalAssists || 0,
    yellow: st.yellowCards || 0,
    red: st.redCards || 0,
    shots: shots.length,
    xg,
    groups,
  };
}

function sideOf(raw, base, shots, last, finished) {
  if (!raw || !base) return null;
  const shape = buildShape(base);
  // Keeper on the line, everyone else spread from a fifth of the way up to just short of
  // halfway, so the strikers don't collide and the keeper's name has room under the centre backs
  const depths = (shape?.slots || []).slice(1).map((s) => s.depth);
  const back = Math.min(...depths), front = Math.max(...depths);
  const up = (d) => (d < back ? 0 : 0.21 + 0.66 * ((d - back) / (front - back || 1)));
  const slots = new Map((shape?.slots || []).map((s) => [s.player.id, { x: 1 - s.x / 100, y: up(s.depth) }]));
  const rawById = new Map((raw.roster || []).map((p) => [p.athlete?.id, p]));
  const make = (b) => playerOf(
    rawById.get(b.id) || {}, b, slots.get(b.id), shots.filter((s) => s.name && s.name === b.full), last, finished,
  );
  return { formation: base.formation, xi: base.xi.map(make), subs: base.bench.map(make) };
}

// `home` and `away` are the rosters useMatchDetail has already tidied
export function espnMatch(summary, home, away, { finished = false } = {}) {
  if (!home || !away) return null;
  const plays = playsOf(summary?.commentary, home.team);
  const shots = shotsOf(plays);
  const last = Math.max(finished ? 90 : 0, ...plays.map((p) => p.min));
  const raw = (id) => (summary?.rosters || []).find((r) => r.team?.id === id);
  const totalsFor = (id) => Object.fromEntries(
    ((summary?.boxscore?.teams || []).find((t) => t.team?.id === id)?.statistics || [])
      .map((s) => [s.name, num(s.displayValue)]),
  );
  return {
    home: sideOf(raw(home.teamId), home, shots.filter((s) => s.side === 'home'), last, finished),
    away: sideOf(raw(away.teamId), away, shots.filter((s) => s.side === 'away'), last, finished),
    shots,
    xg: shots.length ? xgRow(shots) : null,
    halves: halvesOf(plays, shots, { home: totalsFor(home.teamId), away: totalsFor(away.teamId) }),
    pressure: pressureOf(plays, shots, last),
  };
}
