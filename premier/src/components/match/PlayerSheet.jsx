import Sheet from '../Sheet.jsx';

// One player's match, from a tap on the pitch or the bench.
export default function PlayerSheet({ player, club, onClose }) {
  const facts = [
    player.minutes != null && `${player.minutes} min`,
    player.goals > 0 && `${player.goals} goal${player.goals > 1 ? 's' : ''}`,
    player.assists > 0 && `${player.assists} assist${player.assists > 1 ? 's' : ''}`,
    player.og > 0 && 'own goal',
    player.yellow > 0 && 'booked',
    player.red > 0 && 'sent off',
    player.on != null && `on ${player.on}'`,
    player.off != null && `off ${player.off}'`,
  ].filter(Boolean);

  return (
    <Sheet onClose={onClose} className="ps">
      <div className="ps-top">
        <div>
          <div className="ps-club">{club}{player.shirt != null ? ` · #${player.shirt}` : ''}</div>
          <div className="sheet-title big">{player.full || player.name}</div>
          {facts.length > 0 && <div className="ps-facts">{facts.join(' · ')}</div>}
        </div>
      </div>
      {!player.groups.length && <p className="muted small">Didn't play.</p>}
      {player.groups.map((g) => (
        <div className="ps-group" key={g.title}>
          <div className="ps-group-head">{g.title}</div>
          {g.rows.map(([label, value]) => (
            <div className="ps-row" key={label}><span>{label}</span><b>{value}</b></div>
          ))}
        </div>
      ))}
    </Sheet>
  );
}
