// One-line historical style-vs-style record (styleEngine labels, each fight
// labelled from both fighters' pre-fight UFC stats). Display only: it never
// feeds a win probability. `m` is the backend pairRecord() shape:
// { a, b, n, wins, losses, win_pct, ci, about_even, mirror, enough, min_n }.

export const stylePlural = (s) => (s === 'Balanced' ? 'Balanced fighters' : `${s}s`);

export function styleMatchupText(m) {
  if (!m || !m.a || !m.b) return null;
  if (m.mirror) return { tone: 'muted', text: `Mirror matchup: both are ${stylePlural(m.a).toLowerCase()}, so there is no style record to compare.` };
  if (!m.enough) return { tone: 'muted', text: `${stylePlural(m.a)} vs ${stylePlural(m.b).toLowerCase()}: too few UFC fights to say (n=${m.n}, minimum ${m.min_n}).` };
  const rec = `${m.wins}–${m.losses}, n=${m.n}`;
  if (m.about_even) return { tone: 'even', text: `About even: ${stylePlural(m.a).toLowerCase()} have won ${m.win_pct}% against ${stylePlural(m.b).toLowerCase()} (${rec}).` };
  return { tone: m.win_pct > 50 ? 'a' : 'b', text: `${stylePlural(m.a)} have won ${m.win_pct}% of UFC fights against ${stylePlural(m.b).toLowerCase()} (${rec}).` };
}

export default function StyleMatchupLine({ matchup, className = '' }) {
  const t = styleMatchupText(matchup);
  if (!t) return null;
  const ci = matchup.enough && !matchup.mirror ? ` 95% interval ${matchup.ci[0]}–${matchup.ci[1]}%.` : '';
  return (
    <p className={className} title={`Point-in-time style labels; each fight counts once.${ci}`}>
      <span className={t.tone === 'muted' ? 'text-white/35' : t.tone === 'even' ? 'text-white/60' : 'text-white/75'}>{t.text}</span>
      {ci && <span className="text-white/30">{ci}</span>}
    </p>
  );
}
