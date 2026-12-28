import { useState } from 'react';
import { coloursFor } from '../../data/colours.js';
import { shirtColours, numberOn } from '../../utils/formation.js';
import { clubLabel } from '../../utils/teamMatch.js';
import PlayerSheet from './PlayerSheet.jsx';

// Both XIs on one pitch in the shape they lined up in, with goals, cards and
// the minute anyone came off. Tap a player for their numbers. Subs and the
// bench sit underneath.
//
// For each side, x runs across the pitch and y from their own goal (0) up to
// halfway (1). The home side is
// drawn attacking up the screen, the away side down it.

function Badges({ p }) {
  return (
    <span className="lp-badges">
      {Array.from({ length: p.goals }, (_, i) => <i key={`g${i}`} className="lp-ball" title="Goal">⚽</i>)}
      {p.og > 0 && <i className="lp-ball og" title="Own goal">⚽</i>}
      {p.red > 0 ? <i className="lp-card red" title="Red card" />
        : p.yellow > 0 && <i className="lp-card" title="Yellow card" />}
    </span>
  );
}

function Pitch({ deep, kits, onPick }) {
  const rows = [
    { side: deep.home, end: 'home', kit: kits[0] },
    { side: deep.away, end: 'away', kit: kits[1] },
  ];
  return (
    <div className="pitch lp-pitch">
      <div className="pitch-lines">
        <span className="pitch-half" />
        <span className="pitch-circle" />
        <span className="pitch-box top" />
        <span className="pitch-box bottom" />
      </div>
      {rows.map(({ side, end, kit }) => (side?.xi || []).map((p) => {
        if (p.x == null || p.y == null) return null;
        const depth = Math.min(Math.max(p.y, 0), 1);
        const top = end === 'home' ? 96 - depth * 44 : 4 + depth * 44;
        const left = (end === 'home' ? 1 - p.x : p.x) * 100;
        return (
          <button
            key={`${end}-${p.id}`}
            className={`pp lp ${end}`}
            style={{ top: `${top}%`, left: `${Math.min(Math.max(left, 7), 93)}%` }}
            onClick={() => onPick(p, side)}
          >
            <span className="pp-shirt" style={{ background: kit, color: numberOn(kit) }}>
              {p.shirt ?? ''}
              <Badges p={p} />
            </span>
            <span className="pp-name">
              {p.off != null && <i className="lp-off">{p.off}'</i>}
              {p.name}
            </span>
          </button>
        );
      }))}
    </div>
  );
}

function Bench({ side, club, onPick }) {
  const used = (side?.subs || []).filter((p) => p.on != null).sort((a, b) => a.on - b.on);
  const unused = (side?.subs || []).filter((p) => p.on == null);
  return (
    <div className="mp-xi-col">
      <div className="mp-xi-head">
        <span className="mp-xi-club">{club}</span>
        <span className="mp-xi-form">
          {side?.formation}
        </span>
      </div>
      {used.length > 0 && <div className="mp-xi-sub first">On</div>}
      {used.map((p) => (
        <button className="mp-player lp-row" key={p.id} onClick={() => onPick(p, side)}>
          <span className="mp-shirt">{p.on}'</span>
          <span className="mp-pname">{p.name}</span>
          <Badges p={p} />
        </button>
      ))}
      {unused.length > 0 && (
        <>
          <div className="mp-xi-sub">Unused</div>
          <div className="mp-unused">{unused.map((p) => p.name).join(' · ')}</div>
        </>
      )}
    </div>
  );
}

export default function LineupsTab({ deep, sides }) {
  const [pick, setPick] = useState(null);
  const kits = shirtColours(coloursFor(sides[0].name), coloursFor(sides[1].name));
  const clubOf = (i) => sides[i].info?.short || clubLabel(sides[i].name);
  const open = (p, side) => setPick({ p, club: side === deep.home ? clubOf(0) : clubOf(1) });

  return (
    <div className="mp-pane">
      <div className="lp-heads">
        {[deep.home, deep.away].map((s, i) => (
          <div className={`lp-head ${i ? 'away' : ''}`} key={i}>
            <b>{clubOf(i)}</b>{s?.formation && <span>{s.formation}</span>}
          </div>
        ))}
      </div>

      <Pitch deep={deep} kits={kits} onPick={open} />

      <div className="mp-xi">
        <Bench side={deep.home} club={clubOf(0)} onPick={open} />
        <Bench side={deep.away} club={clubOf(1)} onPick={open} />
      </div>
      <p className="muted small lp-hint">Tap a player for their numbers.</p>

      {pick && (
        <PlayerSheet
          player={pick.p}
          club={pick.club}
          onClose={() => setPick(null)}
        />
      )}
    </div>
  );
}
