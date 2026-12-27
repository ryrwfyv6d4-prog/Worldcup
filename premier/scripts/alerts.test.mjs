// When a goal alert goes out, and to whom.
import { diffScores, messagesFor, readScoreboard, runAlerts, runRecap, saveSub } from '../../worker/src/alerts.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL:', name, extra); } };

const game = (hs, as, state = 'in', clock = "63'") => ({ id: '1', home: 'Manchester City FC', away: 'Arsenal FC', hs, as, state, clock });
const assignments = { Phil: ['Manchester City FC'], TJ: ['Arsenal FC'] };
const subs = [
  { endpoint: 'a', who: 'Phil', scope: 'mine' },
  { endpoint: 'b', who: 'TJ', scope: 'mine' },
  { endpoint: 'c', who: 'Dan', scope: 'mine' },
  { endpoint: 'd', who: 'Dan', scope: 'all' },
];

console.log('— detecting goals —');
let r = diffScores({}, [game(0, 0, 'pre')]);
check('first sight records, no alert', r.events.length === 0 && r.next['1'].hs === 0);
r = diffScores(r.next, [game(1, 0)]);
check('first-minute goal after kick-off is caught', r.events.length === 1 && r.events[0].side === 'home');
r = diffScores(r.next, [game(1, 0)]);
check('no change, no alert', r.events.length === 0);
r = diffScores(r.next, [game(3, 1)]);
check('several goals in one minute each alert', r.events.length === 3);
r = diffScores(r.next, [game(2, 1)]);
check('a score going down once is only noted', r.events.length === 0 && r.next['1'].hs === 3);
check('and if it comes back, nothing was ever said', diffScores(r.next, [game(3, 1)]).events.length === 0);
r = diffScores(r.next, [game(2, 1)]);
check('seen twice, the goal is ruled out', r.events.length === 1 && r.events[0].kind === 'off' && r.next['1'].hs === 2);
check('an abandoned match resetting to 0-0 is not', diffScores({ 1: { hs: 2, as: 0, state: 'in', down: true } }, [game(0, 0, 'pre')]).events.length === 0);
r = diffScores(r.next, [game(2, 1, 'post', 'FT')]);
check('full time alerts once', r.events.length === 1 && r.events[0].kind === 'ft');
r = diffScores(r.next, [game(2, 1, 'post', 'FT')]);
check('and not again', r.events.length === 0);
const gap = diffScores(r.next, []);
check('an ESPN blip keeps the record', gap.next['1'] && gap.next['1'].miss === 1);
check('mid-match first sight (after a deploy) does not alert', diffScores({}, [game(2, 0)]).events.length === 0);

console.log('— who hears about it —');
const goal = { kind: 'goal', side: 'home', g: game(1, 0) };
const m = messagesFor(goal, subs, assignments);
const to = (e) => m.find((x) => x.sub.endpoint === e);
check("owner of the scorer hears it's theirs", /yours!/.test(to('a')?.payload.body));
check('owner of the conceding club hears it', /against you/.test(to('b')?.payload.body));
check('someone uninvolved on "my clubs" hears nothing', !to('c'));
check('someone on "every goal" hears it', Boolean(to('d')) && /Phil's/.test(to('d').payload.body));
check('title names the scorer', to('a').payload.title.includes('Man City'));
check('same match shares a tag so alerts stack', to('a').payload.tag === 'm1');
const ft = messagesFor({ kind: 'ft', g: game(2, 1, 'post', 'FT') }, subs, assignments);
check('full time to both owners', ft.filter((x) => x.sub.who !== 'Dan').length === 2);

console.log('— reading ESPN —');
const sb = { events: [{ id: '9', status: { type: { state: 'in' }, displayClock: "12'" }, competitions: [{ competitors: [
  { homeAway: 'home', score: '1', team: { displayName: 'Wolverhampton Wanderers' } },
  { homeAway: 'away', score: '0', team: { displayName: 'West Bromwich Albion' } },
] }] }] };
const g = readScoreboard(sb);
check('club names resolved to ours', g[0]?.home === 'Wolverhampton Wanderers FC' && g[0]?.away === 'West Bromwich Albion FC', JSON.stringify(g[0]));
check('score and state', g[0]?.hs === 1 && g[0]?.as === 0 && g[0]?.state === 'in');

sb.events[0].status.type = { state: 'post', completed: false };
check('a postponed match is not a full-time result', readScoreboard(sb)[0].state === 'pre');

// ── The cron end to end, against a pretend R2, ESPN and push service ────────
console.log('— the queue —');
function fakeR2(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, { v, etag: 'e0' }]));
  let n = 1;
  return {
    m,
    get: async (k) => { const o = m.get(k); return o ? { etag: o.etag, text: async () => o.v } : null; },
    put: async (k, v, opt = {}) => {
      const want = opt.onlyIf?.etagMatches;
      await new Promise((ok) => setTimeout(ok, 1));
      if (want && m.get(k)?.etag !== want) return null;
      m.set(k, { v, etag: `e${n++}` });
      return { key: k };
    },
    delete: async (k) => { m.delete(k); },
    list: async ({ prefix } = {}) => ({ objects: [...m.keys()].filter((k) => k.startsWith(prefix || '')).map((key) => ({ key })), truncated: false }),
  };
}
const b64 = (buf) => Buffer.from(buf).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const phone = (n) => ({
  endpoint: `https://web.push.apple.com/${n}`,
  keys: { p256dh, auth: b64(crypto.getRandomValues(new Uint8Array(16))) },
});
const p256dh = b64(await crypto.subtle.exportKey('raw', pair.publicKey));
const env = { WALL: fakeR2({ 'epl-state.json': JSON.stringify({ assignments }) }) };
await saveSub(env, { subscription: phone('phil'), who: 'Phil', scope: 'mine' });
await saveSub(env, { subscription: phone('tj'), who: 'TJ', scope: 'mine' });
let refused = false;
try { await saveSub(env, { subscription: { ...phone('x'), endpoint: 'https://evil.example/x' }, who: 'Phil', scope: 'mine' }); } catch { refused = true; }
check('only real push services are accepted', refused);
const subKey = [...env.WALL.m.keys()].find((k) => k.startsWith('epl-push/') && env.WALL.m.get(k).v.includes('/phil'));
env.WALL.m.set(`${subKey.slice(0, subKey.lastIndexOf('/') + 1)}broken.json`, { v: '{oops', etag: 'b' });

let score = [0, 0], pushes = [], pushStatus = () => 201;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes('push.apple.com')) { pushes.push(u.split('/').pop()); return new Response(null, { status: pushStatus(u) }); }
  if (u.includes('eng.1')) {
    return new Response(JSON.stringify({ events: [{ id: '5', status: { type: { state: 'in' }, displayClock: "9'" }, competitions: [{ competitors: [
      { homeAway: 'home', score: String(score[0]), team: { displayName: 'Manchester City' } },
      { homeAway: 'away', score: String(score[1]), team: { displayName: 'Arsenal' } }] }] }] }));
  }
  return new Response('{}', { status: 503 });
};
let t = Date.parse('2026-12-30T20:00:00Z');
const minute = () => { t += 60e3; pushes = []; return runAlerts(env, t); };
await minute();
check('nothing sent at first sight', pushes.length === 0);
score = [1, 0];
await minute();
check('a goal reaches both owners, broken record or not', pushes.sort().join() === 'phil,tj', pushes.join());
await minute();
check('and is not sent again', pushes.length === 0);
score = [2, 0]; pushStatus = (u) => (u.endsWith('tj') ? 503 : 201);
await minute();
pushStatus = () => 201;
await minute();
check('a failed send is tried again next minute, only for them', pushes.join() === 'tj', pushes.join());
score = [3, 0]; t += 60e3; pushes = [];
await Promise.all([runAlerts(env, t), runAlerts(env, t + 5)]);
check('two runs at once alert once', pushes.sort().join() === 'phil,tj', pushes.join());
const tue = Date.parse('2026-12-29T00:05:00Z');
const rr = await runRecap(env, tue);
check('no recap while a feed is down', /waiting/.test(rr.skipped), JSON.stringify(rr));
check('and it is not marked as sent', JSON.parse(env.WALL.m.get([...env.WALL.m.keys()].find((k) => env.WALL.m.get(k).v.includes('outbox'))).v).recap === null);
globalThis.fetch = realFetch;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
