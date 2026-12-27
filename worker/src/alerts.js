// Goal alerts: once a minute, compare ESPN's scores with the last look and
// tell the people whose clubs are involved.
//
// Pure functions up top (tested in premier/scripts/alerts.test.mjs), the
// Worker plumbing at the bottom.
import { resolveClub } from '../../premier/src/utils/teamMatch.js';
import { getTeam } from '../../premier/src/data/england2027.js';
import { makeVapidKeys, sendPush } from './webpush.js';
import { loadSeason, unscored } from '../../premier/src/utils/fixturesCore.js';
import { roundRecap, recapHeadline, recapLines, weekStartOf, lastRoundWeek } from '../../premier/src/utils/matchday.js';

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const LEAGUES = ['eng.1', 'eng.2'];
const SUBJECT = 'https://ryrwfyv6d4-prog.github.io/Worldcup/england/';
const short = (name) => getTeam(name)?.short || name;

// ESPN scoreboard -> [{ id, home, away, hs, as, state, clock }]
export function readScoreboard(json) {
  const out = [];
  for (const e of json?.events || []) {
    const c = (e.competitions || [])[0];
    if (!c) continue;
    const hc = (c.competitors || []).find((x) => x.homeAway === 'home');
    const ac = (c.competitors || []).find((x) => x.homeAway === 'away');
    const home = resolveClub(hc?.team?.displayName);
    const away = resolveClub(ac?.team?.displayName);
    if (!home || !away) continue;
    out.push({
      id: String(e.id), home, away,
      hs: Number(hc.score) || 0, as: Number(ac.score) || 0,
      // pre | in | post. Postponed and abandoned are 'post' but not completed,
      // and must not go out as "Full time 0–0".
      state: e.status?.type?.state === 'post' && e.status.type.completed === false
        ? 'pre' : e.status?.type?.state || 'pre',
      clock: e.status?.displayClock || null,
    });
  }
  return out;
}

const ownerOf = (team, assignments) => {
  for (const [name, teams] of Object.entries(assignments || {})) if ((teams || []).includes(team)) return name;
  return null;
};

// What changed since last time. Matches are tracked from before kick-off, so
// even a first-minute goal is a change. A match seen for the first time is
// only recorded: after a deploy nobody wants a burst of goals from an hour ago.
//
// A score going down is either VAR or ESPN flickering, so it has to be seen
// twice before it counts: a flicker then says nothing at all, and a goal that
// really was ruled out says so once.
export function diffScores(prev, games) {
  const next = {};
  const events = [];
  for (const g of games) {
    const was = prev[g.id];
    if (!was) { next[g.id] = { hs: g.hs, as: g.as, state: g.state }; continue; }
    const down = g.hs < was.hs || g.as < was.as;
    if (down && !was.down && g.state !== 'post') {
      next[g.id] = { hs: was.hs, as: was.as, state: g.state, down: true };
      continue;
    }
    next[g.id] = { hs: g.hs, as: g.as, state: g.state };
    // An abandoned match going back to 0-0 is not a goal ruled out
    if (g.state !== 'pre' && g.hs < was.hs) events.push({ kind: 'off', side: 'home', g });
    if (g.state !== 'pre' && g.as < was.as) events.push({ kind: 'off', side: 'away', g });
    for (let n = was.hs + 1; n <= g.hs; n++) events.push({ kind: 'goal', side: 'home', g, n });
    for (let n = was.as + 1; n <= g.as; n++) events.push({ kind: 'goal', side: 'away', g, n });
    if (was.state !== 'post' && g.state === 'post') events.push({ kind: 'ft', g });
  }
  // A match missing from this read (ESPN hiccup, month rolled over) keeps its
  // last score for a day, so it can't come back as "first seen" and lose a
  // goal, or re-alert an old one.
  for (const [id, v] of Object.entries(prev)) {
    if (next[id]) continue;
    const miss = (v.miss || 0) + 1;
    if (miss <= 1440) next[id] = { ...v, miss };
  }
  return { next, events };
}

// Who hears about it, and what they read. Subscribers pick 'mine' (games
// involving their clubs) or 'all'.
export function messagesFor(event, subs, assignments) {
  const { g } = event;
  const ho = ownerOf(g.home, assignments);
  const ao = ownerOf(g.away, assignments);
  const line = `${short(g.home)} ${g.hs}–${g.as} ${short(g.away)}`;
  const out = [];
  for (const s of subs) {
    const involved = s.who && (s.who === ho || s.who === ao);
    if (s.scope !== 'all' && !involved) continue;
    let title, body;
    if (event.kind === 'off') {
      title = `Goal ruled out, ${short(event.side === 'home' ? g.home : g.away)}`;
      body = `${line}${g.clock ? ` · ${g.clock}` : ''}`;
    } else if (event.kind === 'goal') {
      const scorer = event.side === 'home' ? g.home : g.away;
      const scorerOwner = event.side === 'home' ? ho : ao;
      title = `⚽ Goal, ${short(scorer)}`;
      body = `${line}${g.clock ? ` · ${g.clock}` : ''}`;
      if (s.who && scorerOwner === s.who) body += ' · yours!';
      else if (involved) body += ' · against you';
      else if (scorerOwner) body += ` · ${scorerOwner}'s`;
    } else {
      title = 'Full time';
      body = line + (involved ? ` · ${s.who === ho ? short(g.home) : short(g.away)} is yours` : '');
    }
    out.push({ sub: s, payload: { title, body, tag: `m${g.id}`, url: './' } });
  }
  return out;
}

// ── Worker side ─────────────────────────────────────────────────────────────
const KEYS = 'epl-push/vapid.json';
const LIVE = 'epl-push/live.json';
const SUBS = 'epl-push/subs/';

export async function vapidKeys(env) {
  const got = await env.WALL.get(KEYS);
  if (got) return JSON.parse(await got.text());
  const keys = await makeVapidKeys();
  await env.WALL.put(KEYS, JSON.stringify(keys));
  return keys;
}

async function subKey(endpoint) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  return SUBS + [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('') + '.json';
}

// The browsers' own push services. We POST to whatever address a phone hands
// us, so it has to be one of these.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
function isPushService(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname); } catch { return false; }
}

export async function saveSub(env, { subscription, who, scope }) {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) throw new Error('bad subscription');
  if (!isPushService(subscription.endpoint)) throw new Error('unknown push service');
  const rec = { endpoint: subscription.endpoint, keys: subscription.keys, who: who || null, scope: scope === 'all' ? 'all' : 'mine', ts: Date.now() };
  await env.WALL.put(await subKey(rec.endpoint), JSON.stringify(rec));
  return rec;
}
export async function dropSub(env, endpoint) {
  await env.WALL.delete(await subKey(endpoint));
}
async function loadSubs(env) {
  const list = await env.WALL.list({ prefix: SUBS });
  const recs = await Promise.all(list.objects.map(async (o) => {
    const it = await env.WALL.get(o.key);
    // one unreadable record must not silence everybody else
    try { return it ? JSON.parse(await it.text()) : null; } catch { return null; }
  }));
  return recs.filter((s) => s?.endpoint && s?.keys?.p256dh && s?.keys?.auth);
}

export async function sendTo(env, rec, payload) {
  const status = await sendPush(rec, payload, await vapidKeys(env), SUBJECT);
  if (status === 404 || status === 410) await dropSub(env, rec.endpoint);
  return status;
}

// ── The queue ───────────────────────────────────────────────────────────────
// Scores and unsent notifications live in one object, written with a
// conditional put. So a goal is recorded and its alerts queued in the same
// write: a send that fails is tried again next minute instead of being lost,
// and if two runs overlap only one of them gets to act on the goal.
const TRIES = 5;
const TTL = 20 * 60 * 1000;         // a goal alert half an hour late is worse than none
const RECAP_TTL = 6 * 3600 * 1000;
const PER_RUN = 40;                 // Cloudflare's free plan allows 50 requests out per run
const SEND_TIMEOUT = 8000;
const CLAIM = 90 * 1000;            // a run working on an item has this long before another may take it

async function readLive(env) {
  const obj = await env.WALL.get(LIVE);
  if (!obj) return { etag: null, games: {}, outbox: [], recap: null };
  let v = {};
  try { v = JSON.parse(await obj.text()) || {}; } catch { /* start again */ }
  // Before the queue existed the object was just the games
  return v.games
    ? { etag: obj.etag, games: v.games, outbox: v.outbox || [], recap: v.recap || null }
    : { etag: obj.etag, games: v, outbox: [], recap: null };
}
async function writeLive(env, { etag, games, outbox, recap }) {
  return env.WALL.put(LIVE, JSON.stringify({ games, outbox, recap }), etag ? { onlyIf: { etagMatches: etag } } : {});
}
async function changeOutbox(env, change) {
  for (let i = 0; i < 6; i++) {
    const cur = await readLive(env);
    if (await writeLive(env, { ...cur, outbox: change(cur.outbox) })) return true;
  }
  return false;
}
let serial = 0;
const queued = (sub, payload, now, ttl) => ({
  id: `${now}-${serial++}-${Math.random().toString(36).slice(2, 8)}`, sub: { endpoint: sub.endpoint, keys: sub.keys }, payload, until: now + ttl, tries: 0,
});

const withTimeout = (p, ms) => {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
};

// Send the claimed items a few at a time. Resolves to what became of each.
async function deliver(env, items) {
  const gone = new Set();
  let sent = 0;
  for (let i = 0; i < items.length; i += 6) {
    await Promise.all(items.slice(i, i + 6).map(async (it) => {
      try {
        const status = await withTimeout(sendTo(env, it.sub, it.payload), SEND_TIMEOUT);
        if (status < 300) sent += 1;
        // busy or broken at their end is worth another go; a refusal is not
        if (status < 300 || (status < 500 && status !== 429 && status !== 408)) gone.add(it.id);
      } catch { /* stays queued */ }
    }));
  }
  return { sent, gone };
}

// The cron: one minute's look at both divisions
export async function runAlerts(env, now = Date.now()) {
  const month = new Date(now).toISOString().slice(0, 7).replace('-', '');
  const games = [];
  await Promise.all(LEAGUES.map(async (lg) => {
    try {
      const r = await fetch(`${ESPN}/${lg}/scoreboard?dates=${month}`);
      if (r.ok) games.push(...readScoreboard(await r.json()));
    } catch { /* one league down is no reason to skip the other */ }
  }));
  const live = await readLive(env);
  const { next, events } = diffScores(live.games, games);

  const fresh = [];
  if (events.length) {
    const stateObj = await env.WALL.get('epl-state.json');
    const assignments = stateObj ? JSON.parse(await stateObj.text()).assignments || {} : {};
    const subs = await loadSubs(env);
    for (const ev of events) for (const m of messagesFor(ev, subs, assignments)) fresh.push(queued(m.sub, m.payload, now, TTL));
  }
  const waiting = [...live.outbox, ...fresh].filter((it) => it.until > now && it.tries < TRIES);
  const mine = waiting.filter((it) => !(it.claimed > now - CLAIM)).slice(0, PER_RUN);
  const ids = new Set(mine.map((it) => it.id));
  const outbox = waiting.map((it) => (ids.has(it.id) ? { ...it, claimed: now, tries: it.tries + 1 } : it));

  const changed = JSON.stringify(next) !== JSON.stringify(live.games) || outbox.length || live.outbox.length;
  if (changed && !(await writeLive(env, { ...live, games: next, outbox }))) {
    return { skipped: 'another run got there first' };
  }
  if (!mine.length) return { games: games.length, events: events.length };

  const { sent, gone } = await deliver(env, mine);
  // Failures are released straight away so the next minute can try them
  await changeOutbox(env, (box) => box.filter((it) => !gone.has(it.id)).map((it) => (ids.has(it.id) ? { ...it, claimed: 0 } : it)));
  return { games: games.length, events: events.length, sent };
}

// ── The Monday recap ────────────────────────────────────────────────────────
// Once a round (Tuesday to Monday in England) is over, everyone with alerts
// on gets one notification: who won the week, who climbed, who's bottom. It
// goes out early on Tuesday UTC, which is after Monday night's games and
// mid-morning in Melbourne. The round is marked done in the same write
// that queues the messages, and only once every feed has answered: a recap built with a month missing names
// the wrong winner, so it waits and tries again a few minutes later.
export function recapPayload(r) {
  if (!r) return null;
  const body = recapLines(r).slice(0, 3).join(' · ');
  return { title: `Round recap: ${recapHeadline(r)}`, body, tag: `recap-${r.start}`, url: './' };
}

export async function runRecap(env, now = Date.now()) {
  const d = new Date(now);
  if (d.getUTCDay() !== 2) return { skipped: 'not Tuesday' };
  if (d.getUTCMinutes() % 5) return { skipped: 'every five minutes' };
  const round = weekStartOf(now) - 7 * 864e5;
  if ((await readLive(env)).recap >= round) return { skipped: 'sent' };

  // `loaded` tells the cron this run has used up most of its requests
  const { fixtures, failed } = await loadSeason(fetch, now);
  if (failed.length) return { loaded: true, skipped: `waiting for ${failed.join(', ')}` };
  // A result ESPN is late with gets the morning to turn up
  const late = unscored(fixtures, now, 2.5).filter((f) => Date.parse(f.utcDate) >= round);
  if (late.length && d.getUTCHours() < 6) return { loaded: true, skipped: `waiting for ${late.length} result(s)` };

  let payload = null;
  if (lastRoundWeek(fixtures, now) === round) {
    const stateObj = await env.WALL.get('epl-state.json');
    const st = stateObj ? JSON.parse(await stateObj.text()) : {};
    payload = recapPayload(roundRecap(st.assignments || {}, fixtures, st.manualMedals || {}, st.bonusPoints || {}, now, round));
  }
  const items = payload ? (await loadSubs(env)).map((sub) => queued(sub, payload, now, RECAP_TTL)) : [];
  for (let i = 0; i < 6; i++) {
    const cur = await readLive(env);
    if (cur.recap >= round) return { loaded: true, skipped: 'sent' };
    if (await writeLive(env, { ...cur, recap: round, outbox: [...cur.outbox, ...items] })) return { loaded: true, queued: items.length };
  }
  return { loaded: true, skipped: 'busy, will retry' };
}
