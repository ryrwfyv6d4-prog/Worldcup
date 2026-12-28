import { clubLabel } from '../../utils/teamMatch.js';

// Who started last time out. Shown only until the real line-ups land.
export default function LastLineups({ news, sides }) {
  if (!news) return null;
  return (
    <>
      <div className="section-title">Last line-ups</div>
      <div className="tn">
        {[[news.home, sides[0]], [news.away, sides[1]]].map(([side, s]) => (
          <div className="tn-col" key={s.key}>
            <div className="tn-club">
              {s.info?.short || clubLabel(s.name)}
              {side.formation && <span className="tn-form">{side.formation}</span>}
            </div>
            {side.xi.map((p) => (
              <div className="tn-xi" key={`${p.shirt}-${p.name}`}>
                <span className="tn-shirt">{p.shirt ?? ''}</span>
                <span className="tn-name">{p.name}</span>
              </div>
            ))}
            {side.sentOff.map((name) => (
              <div className="tn-row" key={name}>
                <span className="tn-mark susp" aria-hidden="true">▮</span>
                <span className="tn-who">{name}<em>sent off last game</em></span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
