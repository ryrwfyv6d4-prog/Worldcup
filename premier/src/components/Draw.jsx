import { useState } from 'react';
import { buildPots, DEFAULT_PLAYERS, TEAMS, getTeam } from '../data/england2027.js';
import { clubLabel } from '../utils/teamMatch.js';
import { newId } from '../utils/stateOps.js';

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export default function Draw({ assignments, drawLocked, act, who, cloud }) {
  const [players, setPlayers] = useState(() =>
    Object.keys(assignments).length ? Object.keys(assignments) : DEFAULT_PLAYERS
  );
  const [newName, setNewName] = useState('');
  const [importing, setImporting] = useState(null);
  const drawn = Object.keys(assignments).length > 0;

  // Pull the roster straight from the World Cup sweep so the same blokes are in
  // both. Runs in the browser, which can reach the worker even when a build
  // machine can't.
  const importWorldCup = async () => {
    const base = import.meta.env.VITE_WALL_API_URL;
    if (!base) { setImporting({ ok: false, msg: 'No worker configured in this build.' }); return; }
    setImporting({ ok: null, msg: 'Fetching the World Cup roster…' });
    try {
      const res = await fetch(`${base}/state`);
      if (!res.ok) throw new Error(`worker returned ${res.status}`);
      const state = await res.json();
      const names = Object.keys((state && state.assignments) || {});
      const roster = names.length ? names : (state && state.participants) || [];
      if (!roster.length) throw new Error('no players found in the World Cup sweep');
      const merged = [...players];
      let added = 0;
      for (const n of roster) if (!merged.includes(n)) { merged.push(n); added++; }
      setPlayers(merged);
      setImporting({ ok: true, msg: `Found ${roster.length}. Added ${added} new — check the list and remove anyone sitting this one out.` });
    } catch (err) {
      setImporting({ ok: false, msg: `Couldn't reach the World Cup sweep (${err.message}). Add the names by hand.` });
    }
  };

  const addPlayer = () => {
    const n = newName.trim();
    if (n && !players.includes(n)) setPlayers([...players, n]);
    setNewName('');
  };

  // The pot structure adapts to the headcount, so any size works up to one
  // club each. Only a truly silly number has nothing left to hand out.
  const plan = buildPots(players.length);
  const tooMany = !plan.viable;

  const runDraw = () => {
    if (players.length < 2 || tooMany) return;
    const result = {};
    for (const p of players) result[p] = [];
    for (const tier of plan.tiers) {
      const order = shuffle(tier.clubs);
      // guard against ever storing an empty slot
      players.forEach((p, i) => { if (order[i]) result[p].push(order[i]); });
    }
    act({ type: 'draw.set', assignments: result });
  };

  const reset = () => {
    if (window.confirm('Scrap this draw and start again?')) act({ type: 'draw.set', assignments: {} });
  };
  const lock = () => {
    if (window.confirm('Lock the draw? After this only swaps can change it.')) act({ type: 'draw.lock' });
  };

  const taken = new Set(Object.values(assignments).flat());
  const exempt = drawn ? TEAMS.map((t) => t.name).filter((n) => !taken.has(n)) : [];

  // Never offer a fresh draw just because this phone hasn't heard about the real one
  if (!drawn && cloud !== 'ok') {
    return (
      <p className="muted">
        {cloud === 'loading' ? 'Loading the draw…' : "Can't reach the sweep right now, so there's no draw to show."}
      </p>
    );
  }

  return (
    <div>
      <p className="muted">
        One club from each tier, drawn blind. The tiers only spread the quality
        evenly; what a result is worth is set by the odds, not by which tier your
        club came from.
      </p>

      {/* The ceremony lives in its own page so it can go full screen on a telly.
          It publishes straight to the shared state, so once the draw is locked
          the link goes: a second ceremony must never replace the real draw. */}
      {!drawLocked && (
        <>
          <a className="btn btn-primary btn-big draw-night-link" href="./draw-night.html">
            Draw night →
          </a>
          <p className="muted small">
            Cards, one player at a time, big club last. Use the buttons below only if
            you want a quick draw with no ceremony.
          </p>
        </>
      )}

      {!drawn && (
        <>
          <div className="card">
            <h3>Players ({players.length})</h3>
            <div className="chip-row">
              {players.map((p) => (
                <span key={p} className="chip">
                  {p}
                  {!drawLocked && (
                    <button className="chip-x" onClick={() => setPlayers(players.filter((x) => x !== p))}>×</button>
                  )}
                </span>
              ))}
            </div>
            <div className="btn-row" style={{ marginBottom: 8 }}>
              <button className="btn" onClick={importWorldCup}>⇪ Import World Cup roster</button>
            </div>
            {importing && (
              <p className={`muted small ${importing.ok === false ? 'import-bad' : ''}`}>{importing.msg}</p>
            )}
            <div className="add-row">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addPlayer()}
                placeholder="Add a name…"
              />
              <button className="btn" onClick={addPlayer}>Add</button>
            </div>
          </div>

          {tooMany ? (
            <div className="draw-warn">
              <b>{players.length} players is more than there are clubs.</b> There are
              only {TEAMS.length} in the two divisions, so at least one player would get nothing.
            </div>
          ) : (
            <div className="draw-plan">
              <b>{players.length} players · {plan.perPlayer} club{plan.perPlayer === 1 ? '' : 's'} each</b>
              <span>
                {plan.tiers.length} tier{plan.tiers.length === 1 ? '' : 's'} of {players.length}
                {plan.exempt.length > 0 && `, ${plan.exempt.length} clubs unclaimed`}
              </span>
            </div>
          )}

          <button className="btn btn-primary btn-big" onClick={runDraw} disabled={players.length < 2 || tooMany}>
            RUN THE DRAW
          </button>

          <p className="muted small">The tiers, for reference:</p>

          {plan.tiers.map((tier) => (
            <div className="card" key={tier.index}>
              <h3>{tier.label} <span className="muted">({tier.clubs.length} clubs)</span></h3>
              <div className="chip-row">
                {tier.clubs.map((t) => <span key={t} className="chip chip-team">{getTeam(t).short}</span>)}
              </div>
            </div>
          ))}
          {plan.exempt.length > 0 && (
            <div className="card">
              <h3>Unclaimed <span className="muted">({plan.exempt.length})</span></h3>
              <div className="chip-row">
                {plan.exempt.map((t) => <span key={t} className="chip chip-dim">{getTeam(t).short}</span>)}
              </div>
            </div>
          )}


        </>
      )}

      {drawn && (
        <>
          {Object.entries(assignments).map(([p, teams]) => (
            <div className="card" key={p}>
              <h3>{p}</h3>
              <div className="chip-row">
                {teams.map((t) => {
                  const info = getTeam(t);
                  return (
                    <span key={t} className="chip chip-team">
                      {info?.short || clubLabel(t)}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
          {exempt.length > 0 && (
            <div className="card">
              <h3>Unclaimed</h3>
              <div className="chip-row">
                {exempt.map((t) => <span key={t} className="chip chip-dim">{getTeam(t).short}</span>)}
              </div>
            </div>
          )}
          <Swap assignments={assignments} act={act} who={who} />

          <div className="btn-row">
            {!drawLocked && <button className="btn btn-primary" onClick={lock}>Lock it in</button>}
            {!drawLocked && <button className="btn btn-danger" onClick={reset}>Scrap & redraw</button>}
            {drawLocked && <p className="muted">The draw is locked. Swaps above still work.</p>}
          </div>
        </>
      )}
    </div>
  );
}

// Trade two clubs between two players.
//
// The draw is meant to be final, and mostly is — but people do swap on the
// night, and a locked draw with no way to correct it means the app stops
// matching reality and every number after it is quietly wrong. Points follow
// the club, so a swap moves everything already banked with it.
function Swap({ assignments, act, who }) {
  const owned = Object.entries(assignments)
    .flatMap(([person, teams]) => (teams || []).filter(Boolean).map((team) => ({ person, team })));

  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [done, setDone] = useState(null);

  const one = owned.find((o) => o.team === a);
  const two = owned.find((o) => o.team === b);
  const ready = one && two && one.person !== two.person;

  const doSwap = () => {
    if (!ready) return;
    const s1 = getTeam(one.team)?.short || one.team;
    const s2 = getTeam(two.team)?.short || two.team;
    const summary = `${s1} to ${two.person}, ${s2} to ${one.person}.`;
    if (!window.confirm(`Swap them? ${summary} Points already banked move with the clubs.`)) return;
    // Sent as a swap, not as a new draw, so it only lands if both clubs are
    // still where this phone thinks they are. It leaves a line on the Wall.
    act({
      type: 'draw.swap',
      a: { person: one.person, team: one.team },
      b: { person: two.person, team: two.team },
      note: { id: newId(), person: who || 'Someone', ts: Date.now(), text: `${who || 'Someone'} swapped ${summary}` },
    });
    setDone(summary);
    setA(''); setB('');
  };

  const options = (exclude) => owned
    .filter((o) => !exclude || o.person !== exclude)
    .map((o) => (
      <option key={o.team} value={o.team}>
        {getTeam(o.team)?.short || o.team} — {o.person}
      </option>
    ));

  return (
    <div className="card">
      <h3>Swap two clubs</h3>
      <p className="muted small">
        Trades a club between two people. Everything already banked moves with it.
      </p>
      <div className="swap-row">
        <select className="swap-pick" value={a} onChange={(e) => { setA(e.target.value); setDone(null); }}>
          <option value="">Choose a club…</option>
          {options(null)}
        </select>
        <span className="swap-for">for</span>
        <select className="swap-pick" value={b} onChange={(e) => { setB(e.target.value); setDone(null); }}>
          <option value="">Choose a club…</option>
          {options(one ? one.person : null)}
        </select>
      </div>
      <div className="btn-row">
        <button className="btn btn-primary" onClick={doSwap} disabled={!ready}>Swap them</button>
      </div>
      {done && <p className="muted small">{done}</p>}
    </div>
  );
}
