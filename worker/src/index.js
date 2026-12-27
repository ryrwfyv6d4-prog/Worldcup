import { applyOps, mergeLegacy, ADMIN_OPS, ADMIN_FIELDS, EMPTY_STATE } from '../../premier/src/utils/stateOps.js';
import { trimMatchDetails } from '../../premier/src/utils/fotmobMatch.js';
import { runAlerts, runRecap, vapidKeys, saveSub, dropSub, sendTo } from './alerts.js';

const FM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
    + 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Referer: 'https://www.fotmob.com/',
  'Accept-Language': 'en-GB,en;q=0.9',
};

// Loose enough to bridge "Ipswich Town FC" and "Ipswich Town", strict enough
// not to marry Manchester City to Manchester United.
const fmNorm = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\b(a\.?f\.?c|f\.?c)\b/g, '')
  .replace(/[^a-z0-9]/g, '');
const fmSameClub = (feed, full, short) => {
  const f = fmNorm(feed);
  return Boolean(f) && (f === fmNorm(full) || f === fmNorm(short));
};

// One FotMob request. Failures carry a reason ("matches HTTP 403"), because
// "not found" for everything hid a six-week outage behind a normal answer.
async function fotmobJson(what, query) {
  let r;
  try {
    r = await fetch(`https://www.fotmob.com/api/data/${what}?${query}`, { headers: FM_HEADERS });
  } catch (e) { throw new Error(`${what} unreachable`); }
  if (!r.ok) throw new Error(`${what} HTTP ${r.status}`);
  try { return await r.json(); } catch { throw new Error(`${what} not JSON`); }
}

// FotMob's id for one of our fixtures, found by club NAME across every league
// that day (see /epl/teamnews for why not by league id). null if not there.
async function fotmobMatchId(date, home, homeShort, away, awayShort) {
  const day = await fotmobJson('matches', `date=${date}`);
  for (const lg of day.leagues || []) {
    for (const m of lg.matches || []) {
      if (fmSameClub(m.home?.name, home, homeShort) && fmSameClub(m.away?.name, away, awayShort)) return m.id;
    }
  }
  return null;
}


const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Pin',
};

// Admin actions need the PIN in the X-Admin-Pin header. With no ADMIN_PIN
// secret set, everyone is admin, which is how the app worked before.
const isAdmin = (request, env) => !env.ADMIN_PIN || request.headers.get('X-Admin-Pin') === env.ADMIN_PIN;
const pinRequired = () => json({ error: 'admin PIN required' }, 403);

function changesAdminFields(stored, next) {
  const a = { ...EMPTY_STATE, ...(stored || {}) };
  return ADMIN_FIELDS.some((k) => JSON.stringify(a[k]) !== JSON.stringify(next[k]));
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

// Read, change, write, with R2's conditional put so two phones saving in the
// same instant can't both win. If the object moved between our read and our
// write, the put is refused and we go round again on the newer copy.
async function updateEplState(env, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const item = await env.WALL.get('epl-state.json');
    const stored = item ? JSON.parse(await item.text()) : null;
    const next = change(stored);
    const put = await env.WALL.put('epl-state.json', JSON.stringify(next), {
      httpMetadata: { contentType: 'application/json' },
      ...(item ? { onlyIf: { etagMatches: item.etag } } : {}),
    });
    if (put) return next;
  }
  throw new Error('state is busy, try again');
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      const url = new URL(request.url);
      const path = url.pathname;

      // GET /state — load shared draw state
      if (request.method === 'GET' && path === '/state') {
        const item = await env.WALL.get('app-state.json');
        if (!item) return json(null);
        return json(JSON.parse(await item.text()));
      }

      // PUT /state — save shared draw state
      if (request.method === 'PUT' && path === '/state') {
        if (!isAdmin(request, env)) return pinRequired();
        const body = await request.json();
        // This replaces everything, so an empty upload would wipe the lot
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length) {
          return json({ error: 'empty state' }, 400);
        }
        await env.WALL.put('app-state.json', JSON.stringify(body), {
          httpMetadata: { contentType: 'application/json' },
        });
        return json({ ok: true });
      }

      // GET /epl/state — England Campaign sweep shared state (separate app)
      if (request.method === 'GET' && path === '/epl/state') {
        const item = await env.WALL.get('epl-state.json');
        if (!item) return json(null);
        return json(JSON.parse(await item.text()));
      }

      // PUT /epl/state — the whole state, from draw night or a phone on the
      // old build. Merged, never stored as-is: it can add posts, polls and
      // votes but cannot delete them, and it cannot replace a locked draw.
      if (request.method === 'PUT' && path === '/epl/state') {
        const body = await request.json();
        const admin = isAdmin(request, env);
        const next = await updateEplState(env, (stored) => {
          const merged = mergeLegacy(stored, body);
          if (!admin && changesAdminFields(stored, merged)) {
            throw Object.assign(new Error('admin PIN required'), { status: 403 });
          }
          return merged;
        });
        return json({ ok: true, state: next });
      }

      // POST /epl/ops — { ops: [...] }. How the app saves: each phone sends
      // only what it did, applied here to the latest copy, so a phone that has
      // been asleep all day can't undo everyone else's changes.
      if (request.method === 'POST' && path === '/epl/ops') {
        const body = await request.json();
        const ops = Array.isArray(body?.ops) ? body.ops.slice(0, 100) : [];
        if (!isAdmin(request, env) && ops.some((op) => ADMIN_OPS.has(op?.type))) return pinRequired();
        const next = await updateEplState(env, (stored) => applyOps(stored, ops));
        return json({ ok: true, state: next });
      }

      // GET /photos — list all photos, newest first
      if (request.method === 'GET' && path === '/photos') {
        const list = await env.WALL.list({ prefix: 'photos/' });
        const jsonObjects = list.objects.filter((obj) => obj.key.endsWith('.json'));
        const photos = await Promise.all(
          jsonObjects.map(async (obj) => {
            const item = await env.WALL.get(obj.key);
            return item ? JSON.parse(await item.text()) : null;
          })
        );
        return json(photos.filter(Boolean).sort((a, b) => b.ts - a.ts));
      }

      // POST /photos — multipart/form-data (image + caption + person)
      if (request.method === 'POST' && path === '/photos') {
        const formData = await request.formData();
        const image = formData.get('image');
        const caption = formData.get('caption') || '';
        const person = formData.get('person') || '';
        const id = Date.now();
        // Pictures only: anything else would be served back as a web page
        if (!image || typeof image === 'string' || !/^image\/(jpeg|png|gif|webp|heic|heif|avif)$/i.test(image.type || 'image/jpeg')) {
          return json({ error: 'pictures only' }, 415);
        }
        const contentType = image.type || 'image/jpeg';
        const imageData = await image.arrayBuffer();

        await env.WALL.put(`photos/${id}.img`, imageData, {
          httpMetadata: { contentType },
        });

        const photo = { id, ts: id, caption, person, reactions: {} };
        await env.WALL.put(`photos/${id}.json`, JSON.stringify(photo), {
          httpMetadata: { contentType: 'application/json' },
        });

        return json(photo, 201);
      }

      // POST /photos/:id/reactions — toggle emoji reaction for a person
      const reactMatch = path.match(/^\/photos\/(\d+)\/reactions$/);
      if (request.method === 'POST' && reactMatch) {
        const id = reactMatch[1];
        const { emoji, person } = await request.json();
        const item = await env.WALL.get(`photos/${id}.json`);
        if (!item) return json({ error: 'Not found' }, 404);
        const photo = JSON.parse(await item.text());
        const reactions = photo.reactions || {};
        const people = reactions[emoji] || [];
        const idx = people.indexOf(person);
        if (idx === -1) {
          reactions[emoji] = [...people, person];
        } else {
          reactions[emoji] = people.filter((_, i) => i !== idx);
          if (reactions[emoji].length === 0) delete reactions[emoji];
        }
        photo.reactions = reactions;
        await env.WALL.put(`photos/${id}.json`, JSON.stringify(photo), {
          httpMetadata: { contentType: 'application/json' },
        });
        return json(reactions);
      }

      // GET /photos/:id/image — serve raw image from R2
      const imageMatch = path.match(/^\/photos\/(\d+)\/image$/);
      if (request.method === 'GET' && imageMatch) {
        const item = await env.WALL.get(`photos/${imageMatch[1]}.img`);
        if (!item) return json({ error: 'Not found' }, 404);
        const imageData = await item.arrayBuffer();
        return new Response(imageData, {
          headers: {
            ...CORS_HEADERS,
            'Content-Type': /^image\/(?!svg)/i.test(item.httpMetadata?.contentType || '') ? item.httpMetadata.contentType : 'image/jpeg',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      // DELETE /photos/:id
      const deleteMatch = path.match(/^\/photos\/(\d+)$/);
      if (request.method === 'DELETE' && deleteMatch) {
        if (!isAdmin(request, env)) return pinRequired();
        const id = deleteMatch[1];
        await Promise.all([
          env.WALL.delete(`photos/${id}.json`),
          env.WALL.delete(`photos/${id}.img`),
        ]);
        return json({ ok: true });
      }

      // GET /highlight — resolve a match highlights video, shared-cached in R2.
      // Query: ?home=France&away=Senegal&hs=3&as=1  (hs/as optional)
      // Tries FIFA channel then SBS Sport. Caches the resolved videoId so all
      // users share one lookup and we make at most ~1 API call per match per day.
      if (request.method === 'GET' && path === '/highlight') {
        const home = url.searchParams.get('home') || '';
        const away = url.searchParams.get('away') || '';
        const hs = url.searchParams.get('hs');
        const as_ = url.searchParams.get('as');
        if (!home || !away) return json({ videoId: null });

        const hasScore = hs != null && hs !== '' && as_ != null && as_ !== '';
        const cacheKey = hasScore
          ? `highlights/v9/${home}|${away}|${hs}-${as_}.json`
          : `highlights/v9/${home}|${away}.json`;

        // 1. Shared cache hit — zero quota
        const cached = await env.WALL.get(cacheKey);
        if (cached) {
          const c = JSON.parse(await cached.text());
          if (c.videoId) return json({ videoId: c.videoId, source: c.source || 'cache' });
          // negative cache: only re-try after 30 min
          if (Date.now() - (c.ts || 0) < 30 * 60 * 1000) return json({ videoId: null });
        }

        const keys = [env.YOUTUBE_API_KEY, env.YOUTUBE_API_KEY_BACKUP].filter(Boolean);
        if (!keys.length) return json({ videoId: null });

        const query = `${home} ${away} FIFA World Cup 2026 highlights`;

        const FIFA_CHANNEL = 'UCpcTrCXblq78GZrTUTLWeBw';
        const SBS_CHANNEL = 'UCn6UMS98Ox-B3jkSWlweJ2w';
        const PUBLISHED_AFTER = '2026-06-01T00:00:00Z';

        const ALIASES = {
          'turkey': 'türkiye',
          'usa': 'united states',
          'south korea': 'korea republic',
          'czech republic': 'czechia',
          "ivory coast": "côte d'ivoire",
          'dr congo': 'congo dr',
          'cape verde': 'cabo verde',
          'bosnia & herzegovina': 'bosnia and herzegovina',
        };
        const stripAccents = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
        const teamInTitle = (name, title) => {
          const t = stripAccents(title);
          const n = stripAccents(name.toLowerCase());
          if (t.includes(n)) return true;
          const alias = ALIASES[name.toLowerCase()];
          return alias ? t.includes(stripAccents(alias)) : false;
        };

        async function searchChannel(channelId, apiKey) {
          try {
            const r = await fetch(
              `https://www.googleapis.com/youtube/v3/search?part=snippet&channelId=${channelId}&q=${encodeURIComponent(query)}&type=video&maxResults=10&order=relevance&publishedAfter=${PUBLISHED_AFTER}&key=${apiKey}`
            );
            const j = await r.json();
            if (j.error?.errors?.[0]?.reason === 'quotaExceeded') return 'QUOTA_EXCEEDED';
            const items = j.items || [];
            const t = (s) => s?.toLowerCase() || '';
            const m = items.find((i) => {
              const title = t(i.snippet?.title);
              if (!title.includes('highlight') || !title.includes('2026')) return false;
              if (!teamInTitle(home, title) || !teamInTitle(away, title)) return false;
              return true;
            });
            return m?.id?.videoId || null;
          } catch {
            return null;
          }
        }

        // Try each API key in turn, falling back on quota exhaustion
        // SBS checked first — uploads faster and more reliably than FIFA channel
        let videoId = null;
        let source = 'sbs';
        for (const apiKey of keys) {
          videoId = await searchChannel(SBS_CHANNEL, apiKey);
          if (videoId === 'QUOTA_EXCEEDED') { videoId = null; continue; }
          if (!videoId) {
            const fifa = await searchChannel(FIFA_CHANNEL, apiKey);
            if (fifa === 'QUOTA_EXCEEDED') continue;
            if (fifa) { videoId = fifa; source = 'fifa'; }
          }
          if (videoId) break;
        }

        // Cache the outcome (positive forever, negative with a timestamp)
        await env.WALL.put(
          cacheKey,
          JSON.stringify(videoId ? { videoId, source, ts: Date.now() } : { videoId: null, ts: Date.now() }),
          { httpMetadata: { contentType: 'application/json' } }
        );

        return json({ videoId, source: videoId ? source : null });
      }

      // GET /epl/teamnews — who is out, and the probable XI, before kick-off.
      // Query: ?date=20260904&home=Ipswich Town FC&homeShort=Ipswich
      //        &away=Liverpool FC&awayShort=Liverpool
      //
      // ESPN, which everything else here runs on, has no injuries for English
      // football at all: no injuries key on the summary, a 404 on the league
      // endpoint, zero rows on the per-team one, and pre-match rosters that
      // come back empty. FotMob has all of it, unauthenticated, and carries an
      // expected return date that even the paid providers do not.
      //
      // Fixtures are matched by CLUB NAME across every league in the day's
      // payload rather than by a FotMob league id. Their ids are not ours to
      // rely on — a first pass keyed on 47/48 found the Premier League and
      // missed the Championship entirely — and half the shed's clubs are second
      // tier. Matching on names finds both and survives them renumbering.
      //
      // The client sends the full name and the short one, exactly as the
      // highlights route does, so the club list still lives in one place.
      if (request.method === 'GET' && path === '/epl/teamnews') {
        const date = url.searchParams.get('date') || '';
        const home = url.searchParams.get('home') || '';
        const away = url.searchParams.get('away') || '';
        const homeShort = url.searchParams.get('homeShort') || home;
        const awayShort = url.searchParams.get('awayShort') || away;
        if (!/^\d{8}$/.test(date) || !home || !away) return json({ found: false });

        const cacheKey = `epl-teamnews/v1/${date}|${home}|${away}.json`;
        const cached = await env.WALL.get(cacheKey);
        if (cached) {
          const c = JSON.parse(await cached.text());
          // Team news moves as the week goes on, so a hit is only good for a
          // while. A miss is cached too, and for longer — a fixture FotMob has
          // no line-up for yet will not grow one in the next ten minutes.
          const age = Date.now() - (c.ts || 0);
          const ttl = c.found ? 30 * 60 * 1000 : 3 * 60 * 60 * 1000;
          if (age < ttl) return json(c.data);
        }

        // `reason` is there when FotMob failed, absent when it simply has nothing
        const miss = async (reason) => {
          const body = { found: false, ...(reason ? { reason } : {}) };
          await env.WALL.put(cacheKey, JSON.stringify({ ts: Date.now(), found: false, data: body }),
            { httpMetadata: { contentType: 'application/json' } });
          return json(body);
        };

        let matchId = null, md;
        try {
          matchId = await fotmobMatchId(date, home, homeShort, away, awayShort);
          if (!matchId) return await miss();
          md = await fotmobJson('matchDetails', `matchId=${matchId}`);
        } catch (e) { return await miss(e.message); }

        const lu = md?.content?.lineup;
        if (!lu || (!lu.homeTeam && !lu.awayTeam)) return await miss();

        // Trimmed hard: the raw payload is megabytes and only these fields are
        // ever drawn.
        const side = (t) => (!t ? null : {
          name: t.name || null,
          formation: t.formation || null,
          xi: (t.starters || []).map((p) => ({
            name: p.name || null,
            shirt: p.shirtNumber ?? null,
            pos: p.positionId ?? null,
          })),
          out: (t.unavailable || []).map((p) => ({
            name: p.name || null,
            type: p.unavailability?.type || null,          // injury | suspension
            back: p.unavailability?.expectedReturn || null, // "Early September 2026" | "Doubtful"
          })),
        });

        const body = {
          found: true,
          matchId,
          // "predicted" until the real sheet lands, then "confirmed"
          kind: lu.lineupType || null,
          home: side(lu.homeTeam),
          away: side(lu.awayTeam),
        };
        await env.WALL.put(cacheKey, JSON.stringify({ ts: Date.now(), found: true, data: body }),
          { httpMetadata: { contentType: 'application/json' } });
        return json(body);
      }

      // GET /epl/matchstats — line-ups with positions and ratings, team stats
      // by half with xG, every player's numbers, the shot map and momentum.
      // Same query as /epl/teamnews. ESPN has team totals and a names-only
      // line-up; this is what makes the match sheet worth opening.
      //
      // Cached by how much it can still change: a finished match never does,
      // one in play changes by the minute.
      if (request.method === 'GET' && path === '/epl/matchstats') {
        const date = url.searchParams.get('date') || '';
        const home = url.searchParams.get('home') || '';
        const away = url.searchParams.get('away') || '';
        const homeShort = url.searchParams.get('homeShort') || home;
        const awayShort = url.searchParams.get('awayShort') || away;
        if (!/^\d{8}$/.test(date) || !home || !away) return json({ found: false });

        const cacheKey = `epl-matchstats/v1/${date}|${home}|${away}.json`;
        const cached = await env.WALL.get(cacheKey);
        let had = null;
        if (cached) {
          const c = JSON.parse(await cached.text());
          const age = Date.now() - (c.ts || 0);
          const d = c.data || {};
          if (d.found) had = d;
          const ttl = !d.found ? 20 * 60 * 1000
            : d.finished ? Infinity
            : d.started ? 60 * 1000
            : 15 * 60 * 1000;
          if (age < ttl) return json(d);
        }
        // A failed refresh never replaces a copy that worked
        const miss = (reason) => (had ? json(had) : store({ found: false, ...(reason ? { reason } : {}) }));
        const store = async (data) => {
          await env.WALL.put(cacheKey, JSON.stringify({ ts: Date.now(), data }),
            { httpMetadata: { contentType: 'application/json' } });
          return json(data);
        };

        let matchId = null, data;
        try {
          matchId = await fotmobMatchId(date, home, homeShort, away, awayShort);
          if (!matchId) return await miss();
          data = trimMatchDetails(await fotmobJson('matchDetails', `matchId=${matchId}`));
        } catch (e) { return await miss(e.message); }
        if (!data?.found) return await miss('matchDetails empty');
        return store({ ...data, matchId });
      }

      // ── Goal alerts ──────────────────────────────────────────────────────
      // The phone asks for the server's public key, subscribes with it, and
      // hands us the subscription. The minute-by-minute cron (scheduled()
      // below) does the rest.
      if (request.method === 'GET' && path === '/epl/push/key') {
        const keys = await vapidKeys(env);
        return json({ publicKey: keys.publicKey });
      }
      if (request.method === 'POST' && path === '/epl/push/subscribe') {
        const body = await request.json();
        const rec = await saveSub(env, body);
        // A welcome note, so you know it worked before the next goal does
        let test = null;
        if (body.test) {
          try {
            test = await sendTo(env, rec, { title: 'Goal alerts are on', body: rec.scope === 'all' ? "You'll hear about every goal." : "You'll hear when your clubs score or concede.", tag: 'welcome', url: './' });
          } catch (err) { test = String(err.message || err); }
        }
        return json({ ok: true, scope: rec.scope, test });
      }
      if (request.method === 'POST' && path === '/epl/push/unsubscribe') {
        const body = await request.json();
        if (body?.endpoint) await dropSub(env, body.endpoint);
        return json({ ok: true });
      }

      // GET /epl/highlight — same idea as /highlight, for the England sweep.
      // Query: ?home=Brentford FC&homeShort=Brentford
      //        &away=Tottenham Hotspur FC&awayShort=Spurs&hs=1&as=2
      //
      // Stan Sport hold the Premier League here and title every upload the same
      // way ("Brentford v Tottenham Hotspur | Highlights | Premier League
      // 2026/27"), so a channel-scoped search lands it. They do not carry the
      // Championship, so if the channel search comes back empty we fall back to
      // one unrestricted search and lean on strict title matching to keep the
      // re-uploads out.
      //
      // Both the full name and the short name come from the client rather than
      // being duplicated here, so the club list only ever lives in one place.
      if (request.method === 'GET' && path === '/epl/highlight') {
        const home = url.searchParams.get('home') || '';
        const away = url.searchParams.get('away') || '';
        const homeShort = url.searchParams.get('homeShort') || home;
        const awayShort = url.searchParams.get('awayShort') || away;
        const hs = url.searchParams.get('hs');
        const as_ = url.searchParams.get('as');
        if (!home || !away) return json({ videoId: null });

        // Pinned by hand when the search gets it wrong or Stan title a match
        // in some new way. Keyed on the feed's own club names.
        const OVERRIDES = {
          'Fulham FC|Chelsea FC': '5POe49wqO2I',
        };
        const pinned = OVERRIDES[`${home}|${away}`];
        if (pinned) return json({ videoId: pinned, source: 'stan' });

        // v2: v1 cached the wrong match for some fixtures, and cached it as
        // Stan's, because the wrong video genuinely was on Stan's channel.
        // Nothing about the entry marks it as bad, so the whole generation goes.
        const hasScore = hs != null && hs !== '' && as_ != null && as_ !== '';
        const cacheKey = hasScore
          ? `epl-highlights/v2/${home}|${away}|${hs}-${as_}.json`
          : `epl-highlights/v2/${home}|${away}.json`;

        const cached = await env.WALL.get(cacheKey);
        if (cached) {
          const c = JSON.parse(await cached.text());
          // Anything cached before this was Stan-only could have come from the
          // open search, so only a hit we know is Stan's is worth serving.
          if (c.videoId && c.source === 'stan') return json({ videoId: c.videoId, source: 'stan' });
          // Negative result: a match may simply not be uploaded yet, so retry
          // after 30 minutes rather than caching "no" for the season.
          if (!c.videoId && Date.now() - (c.ts || 0) < 30 * 60 * 1000) return json({ videoId: null });
        }

        const keys = [env.YOUTUBE_API_KEY, env.YOUTUBE_API_KEY_BACKUP].filter(Boolean);
        if (!keys.length) return json({ videoId: null });

        const STAN_HANDLE = 'stansportfc';
        const norm = (s) => s
          .normalize('NFD').replace(/[̀-ͯ]/g, '')
          .toLowerCase()
          .replace(/&/g, 'and')
          .replace(/\b(fc|afc)\b/g, '')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();

        // Match Stan's actual title shape rather than hunting for two names.
        //
        //   Brentford v Tottenham Hotspur | Highlights | Premier League 2026/27
        //
        // The old test only asked whether both clubs appeared somewhere in the
        // title, in any order, and took the first of ten results that passed.
        // That accepts the reverse fixture, a matchweek round-up, a season
        // compilation, or anything else that happens to name both sides — which
        // is how the wrong game came back. Reading the fixture out of the title
        // and checking each club against its own side makes the order matter
        // and leaves nothing to relevance ranking.
        //
        // Within a side the comparison stays forgiving, because the slot is
        // already pinned: "Nott'm Forest" should still match Nottingham Forest.
        const sameClub = (segment, full, short) => {
          const s = norm(segment);
          if (!s) return false;
          for (const name of [norm(full), norm(short)]) {
            if (!name) continue;
            if (s === name) return true;
            if (name.length >= 4 && s.includes(name)) return true;
            if (s.length >= 4 && name.includes(s)) return true;
          }
          return false;
        };

        const titleFits = (title) => {
          const parts = String(title || '').split('|');
          if (parts.length < 2) return false;                       // not their format
          const rest = norm(parts.slice(1).join(' '));
          if (!rest.includes('highlight')) return false;            // preview, reaction, etc
          const fixture = parts[0].match(/^\s*(.+?)\s+v\.?\s+(.+?)\s*$/i);
          if (!fixture) return false;
          return sameClub(fixture[1], home, homeShort)
              && sameClub(fixture[2], away, awayShort);
        };

        // Resolve the handle to a channel id once, then keep it forever
        async function stanChannelId(apiKey) {
          const key = `epl-highlights/channel/${STAN_HANDLE}.json`;
          const hit = await env.WALL.get(key);
          if (hit) return JSON.parse(await hit.text()).id;
          try {
            const r = await fetch(
              `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${STAN_HANDLE}&key=${apiKey}`
            );
            const j = await r.json();
            const id = j.items?.[0]?.id || null;
            if (id) {
              await env.WALL.put(key, JSON.stringify({ id, ts: Date.now() }),
                { httpMetadata: { contentType: 'application/json' } });
            }
            return id;
          } catch { return null; }
        }

        const query = `${homeShort} v ${awayShort} highlights`;

        // Always channel-scoped. Taking the channel as a required argument is
        // what stops an open search creeping back in later.
        async function search(apiKey, channelId) {
          if (!channelId) return null;
          try {
            const base = 'https://www.googleapis.com/youtube/v3/search?part=snippet&type=video'
              + `&q=${encodeURIComponent(query)}&maxResults=10&order=relevance`
              + '&publishedAfter=2026-07-01T00%3A00%3A00Z';
            const r = await fetch(`${base}&channelId=${channelId}&key=${apiKey}`);
            const j = await r.json();
            if (j.error?.errors?.[0]?.reason === 'quotaExceeded') return 'QUOTA_EXCEEDED';
            const m = (j.items || []).find((i) => titleFits(i.snippet?.title || ''));
            return m?.id?.videoId || null;
          } catch { return null; }
        }

        // Stan Sport or nothing. An open search does find Championship
        // highlights, but it also finds re-uploads, compilations and other
        // people's channels — and a button that might send you anywhere is
        // worse than no button. So the Championship simply has none.
        let videoId = null;
        const source = 'stan';
        for (const apiKey of keys) {
          const chan = await stanChannelId(apiKey);
          if (!chan) continue;
          const hit2 = await search(apiKey, chan);
          if (hit2 === 'QUOTA_EXCEEDED') continue;
          if (hit2) { videoId = hit2; }
          break;
        }

        await env.WALL.put(
          cacheKey,
          JSON.stringify(videoId ? { videoId, source, ts: Date.now() } : { videoId: null, ts: Date.now() }),
          { httpMetadata: { contentType: 'application/json' } }
        );
        return json({ videoId, source: videoId ? source : null });
      }

      // GET /predictions — load all predictions
      if (request.method === 'GET' && path === '/predictions') {
        const item = await env.WALL.get('predictions.json');
        if (!item) return json({});
        return json(JSON.parse(await item.text()));
      }

      // POST /predictions — save a prediction { matchId, person, pick }
      if (request.method === 'POST' && path === '/predictions') {
        const { matchId, person, pick } = await request.json();
        const item = await env.WALL.get('predictions.json');
        const preds = item ? JSON.parse(await item.text()) : {};
        if (!preds[matchId]) preds[matchId] = {};
        preds[matchId][person] = pick;
        await env.WALL.put('predictions.json', JSON.stringify(preds), {
          httpMetadata: { contentType: 'application/json' },
        });
        return json({ ok: true });
      }

      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: e.message }, e.status || 500);
    }
  },

  // Once a minute: look at the live scores and send goal alerts
  async scheduled(event, env, ctx) {
    // The recap queues its messages; the alerts run sends whatever is queued.
    // Cloudflare caps requests per run, so after loading a whole season for the
    // recap the alerts wait for the next minute. No goal is lost: they compare
    // against the last score they stored.
    ctx.waitUntil((async () => {
      try { if ((await runRecap(env))?.loaded) return; } catch (e) { console.error('recap', e?.message || e); }
      try { await runAlerts(env); } catch (e) { console.error('alerts', e?.message || e); }
    })());
  },
};
