import { useState, useEffect } from 'react';
import { loadDetail } from './useMatchDetail.js';

// Before kick-off: the eleven each club started last time out, and anyone sent
// off in that game. Not a prediction, and labelled as what it is. There is no
// injury list: ESPN doesn't carry one for these leagues.
const memo = new Map();       // fixture id -> promise; a finished match doesn't change

export function previousMatch(team, before, fixtures) {
  return fixtures
    .filter((f) => f.status === 'FINISHED' && f.utcDate < before
      && (f.homeTeam.name === team || f.awayTeam.name === team))
    .sort((a, b) => b.utcDate.localeCompare(a.utcDate))[0] || null;
}

async function lastTimeOut(team, fixture, fixtures) {
  const prev = previousMatch(team, fixture.utcDate, fixtures);
  if (!prev) return null;
  if (!memo.has(prev.id)) {
    memo.set(prev.id, loadDetail(prev).catch(() => { memo.delete(prev.id); return null; }));
  }
  const d = await memo.get(prev.id);
  const home = prev.homeTeam.name === team;
  const side = home ? d?.lineups?.home : d?.lineups?.away;
  if (!side?.xi?.length) return null;
  const deep = home ? d.deep?.home : d.deep?.away;
  return {
    formation: side.formation,
    xi: side.xi.map((p) => ({ name: p.name, shirt: p.jersey })),
    sentOff: [...(deep?.xi || []), ...(deep?.subs || [])].filter((p) => p.red > 0).map((p) => p.name),
  };
}

export function useTeamNews(fixture, fixtures, enabled = true) {
  const [news, setNews] = useState(null);
  const id = fixture?.id;
  useEffect(() => {
    setNews(null);
    if (!enabled || !fixture?.utcDate) return undefined;
    let alive = true;
    Promise.all([fixture.homeTeam.name, fixture.awayTeam.name].map((t) => lastTimeOut(t, fixture, fixtures)))
      .then(([home, away]) => { if (alive && home && away) setNews({ home, away }); });
    return () => { alive = false; };
  }, [enabled, id]);
  return { news };
}
