// The worker's routes against a pretend R2.
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; } else { fail++; console.log('  FAIL:', name, extra); } };
const m = new Map();
let n = 0;
const env = {
  ADMIN_PIN: '1234',
  WALL: {
    get: async (k) => { const o = m.get(k); return o ? { etag: o.etag, httpMetadata: {}, text: async () => o.v } : null; },
    put: async (k, v, o = {}) => {
      if (o.onlyIf?.etagMatches && m.get(k)?.etag !== o.onlyIf.etagMatches) return null;
      m.set(k, { v, etag: `e${++n}` }); return {};
    },
    delete: async (k) => { m.delete(k); },
    list: async () => ({ objects: [], truncated: false }),
  },
};
const call = async (path, init) => {
  const r = await worker.fetch(new Request(`https://w.test${path}`, init), env, { waitUntil() {} });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};
const post = (path, body, headers = {}) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

console.log('— who may change what —');
m.set('epl-state.json', { etag: 'x', v: JSON.stringify({ assignments: { Phil: ['Arsenal FC'], TJ: ['Leeds United FC'] }, drawLocked: true, wallPosts: [], polls: [], manualMedals: {}, bonusPoints: {} }) });
const medal = { ops: [{ type: 'medal.set', team: 'Arsenal FC', key: 'CUP', on: true }] };
check('a medal needs the PIN', (await post('/epl/ops', medal)).status === 403);
check('the wrong PIN is no better', (await post('/epl/ops', medal, { 'X-Admin-Pin': '9' })).status === 403);
check('the right one works', (await post('/epl/ops', medal, { 'X-Admin-Pin': '1234' })).body.state.manualMedals['Arsenal FC'].length === 1);
const wall = await post('/epl/ops', { ops: [{ type: 'wall.add', post: { id: 'a', person: 'Phil', text: 'hi', ts: 1 } }] });
check('chat does not', wall.status === 200 && wall.body.state.wallPosts.length === 1);
check('teams untouched throughout', JSON.stringify(wall.body.state.assignments) === '{"Phil":["Arsenal FC"],"TJ":["Leeds United FC"]}');
check('browsers are told about the PIN header', /X-Admin-Pin/i.test((await call('/epl/state', { method: 'OPTIONS' })).headers.get('access-control-allow-headers')));
check('an empty upload cannot wipe the World Cup app', (await call('/state', { method: 'PUT', headers: { 'X-Admin-Pin': '1234' }, body: '{}' })).status === 400);

console.log('— retired routes —');
const real = globalThis.fetch;
let asked = 0;
globalThis.fetch = async () => { asked++; return new Response('{}'); };
const q = '?date=20261226&home=Aston%20Villa%20FC&away=Leeds%20United%20FC';
check('older phones get a clean "nothing"', (await call(`/epl/matchstats${q}`)).body.found === false && (await call(`/epl/teamnews${q}`)).body.found === false);
check('and FotMob is never contacted', asked === 0);
globalThis.fetch = real;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
