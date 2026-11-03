import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getStylePairs, getStylePair, fmtRecord } from '../lib/api';
import StyleMatchupLine, { stylePlural } from '../components/StyleMatchupLine';

// Style Matchups explorer. Labels come from styleEngine: every UFC fight is
// labelled from both fighters' statistics BEFORE that fight, so the record is
// point-in-time (the same table the model gate tested; it is display only).
// Pairs under the minimum sample show n but no rate.

const STYLE_HINT = {
  'Wrestler': '3+ takedowns per 15 min',
  'Submission grappler': 'takedowns plus frequent submission attempts',
  'Submission hunter': 'submission attempts without heavy wrestling',
  'Grinder': 'steady takedowns, ground strikes or control',
  'Clinch fighter': '25%+ of strikes in the clinch',
  'Pressure striker': 'high-volume striker at range',
  'Counter striker': 'lower volume, strong striking defense',
  'Striker': 'range striker, few takedowns',
  'Balanced': 'no dominant tendency',
};

export default function StylesPage() {
  const [params, setParams] = useSearchParams();
  const [all, setAll] = useState(null);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const a = params.get('a'), b = params.get('b');

  useEffect(() => {
    getStylePairs().then(setAll).catch(() => setError('Could not load style records.'));
  }, []);

  useEffect(() => {
    setDetail(null);
    if (!a || !b || a === b) return;
    let live = true;
    getStylePair(a, b).then(d => { if (live) setDetail(d); }).catch(() => { if (live) setDetail({ error: true }); });
    return () => { live = false; };
  }, [a, b]);

  const pick = (s) => {
    if (!a || (a && b)) setParams({ a: s });
    else if (s === a) setParams({});
    else setParams({ a, b: s });
  };

  return (
    <main className="max-w-6xl mx-auto px-4 py-8">
      <h1 className="page-header">STYLE MATCHUPS</h1>
      <p className="page-sub">
        How fighting styles have fared against each other in the UFC. Each fight is labelled from both fighters'
        statistics before that fight. Pick two styles. Records under {all?.min_n ?? 30} fights are hidden.
        This is history only: style did not improve the win-probability model, so the predictor ignores it.
      </p>

      {error && <div className="card p-6 text-white/40 text-sm">{error}</div>}
      {!all && !error && <div className="text-white/30 text-center py-8">Loading style records…</div>}

      {all && (
        <>
          <div className="mb-6">
            <div className="text-xs text-white/40 mb-3">
              {!a ? 'Select a style' : !b ? `${a} selected. Now pick an opponent style.` : `${a} vs ${b}`}
              {a && <button onClick={() => setParams({})} className="ml-3 text-gold hover:underline">Reset</button>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {all.styles.map(s => (
                <button key={s} onClick={() => pick(s)}
                  className={`text-left px-3 py-2 rounded-lg border transition-colors ${
                    s === a ? 'border-gold bg-gold/10' : s === b ? 'border-sky-400 bg-sky-400/10' : 'border-white/10 bg-dark-4 hover:border-white/25'}`}>
                  <div className="text-sm text-white/90">{s}</div>
                  <div className="text-[10px] text-white/35">{STYLE_HINT[s]} · n={all.fights_by_style?.[s] ?? 0} fights</div>
                </button>
              ))}
            </div>
          </div>

          {a && b && <PairDetail a={a} b={b} detail={detail} />}

          <MatrixSection all={all} a={a} b={b} onPick={(r, c) => setParams({ a: r, b: c })} />
        </>
      )}
    </main>
  );
}

function PairDetail({ a, b, detail }) {
  if (!detail) return <div className="card p-6 mb-8 text-white/30 text-sm">Loading…</div>;
  if (detail.error) return <div className="card p-6 mb-8 text-white/40 text-sm">Could not load this matchup.</div>;
  const m = detail.matchup;
  return (
    <div className="card p-6 mb-8">
      <div className="flex items-center gap-3 flex-wrap mb-4">
        <span className="text-sm px-3 py-1.5 rounded-lg border border-gold/50 text-gold">{a}</span>
        <span className="font-display text-xl text-loss">VS</span>
        <span className="text-sm px-3 py-1.5 rounded-lg border border-sky-400/50 text-sky-300">{b}</span>
        <span className="ml-auto text-xs text-white/35">n={m.n} UFC fights</span>
      </div>

      {m.enough ? (
        <>
          <div className="flex items-baseline gap-3 mb-2">
            <span className="font-display text-4xl tracking-wider text-gold">{m.win_pct}%</span>
            <span className="text-sm text-white/50">{a} win rate ({m.wins}–{m.losses})</span>
            {m.about_even && <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded border border-white/20 text-white/60">About even</span>}
          </div>
          <div className="relative h-3 bg-dark-5 rounded-full overflow-hidden mb-1">
            <div className="absolute inset-y-0 bg-white/10" style={{ left: `${m.ci[0]}%`, width: `${m.ci[1] - m.ci[0]}%` }} />
            <div className="absolute inset-y-0 left-0 bg-gold/70" style={{ width: `${m.win_pct}%` }} />
            <div className="absolute inset-y-0 w-px bg-white/60" style={{ left: '50%' }} />
          </div>
          <div className="text-[10px] text-white/30 mb-3">95% interval {m.ci[0]}–{m.ci[1]}%. White line = 50%.</div>
        </>
      ) : null}
      <StyleMatchupLine matchup={m} className="text-sm" />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6 pt-5 border-t border-white/[0.06]">
        <NotableList style={a} rows={detail.notable?.[a]} accent="text-gold" />
        <NotableList style={b} rows={detail.notable?.[b]} accent="text-sky-300" />
      </div>
    </div>
  );
}

function NotableList({ style, rows, accent }) {
  return (
    <div>
      <div className="text-[10px] tracking-[0.15em] text-white/30 uppercase mb-1">Notable active {stylePlural(style).toLowerCase()}</div>
      <div className="text-[10px] text-white/25 mb-2">Highest current rating; style from career UFC stats (3+ stat fights)</div>
      {!rows?.length ? <div className="text-xs text-white/30">None</div> : (
        <ol className="space-y-1">
          {rows.map((f, i) => (
            <li key={f.slug} className="flex items-center gap-2 text-xs">
              <span className="w-4 text-white/25 tabular-nums">{i + 1}</span>
              <Link to={`/fighters/${f.slug}`} className={`hover:underline ${accent}`}>{f.first_name} {f.last_name}</Link>
              <span className="ml-auto text-white/35 tabular-nums">{fmtRecord(f.wins, f.losses, f.draws)} UFC · n={f.stats_fights} stat fights</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Row style's win rate against the column style. Grey = under the minimum
// sample; muted = about even (95% interval includes 50%).
function MatrixSection({ all, a, b, onPick }) {
  const byKey = useMemo(() => {
    const m = {};
    for (const p of all.pairs) {
      m[`${p.a}|${p.b}`] = p;
      m[`${p.b}|${p.a}`] = { ...p, a: p.b, b: p.a, wins: p.losses, losses: p.wins,
        win_pct: p.win_pct == null ? null : Math.round((100 - p.win_pct) * 10) / 10,
        ci: p.ci ? [Math.round((100 - p.ci[1]) * 10) / 10, Math.round((100 - p.ci[0]) * 10) / 10] : null };
    }
    return m;
  }, [all]);

  const cellClass = (p) => {
    if (!p || !p.enough) return 'bg-dark-4 text-white/20';
    if (p.about_even) return 'bg-white/[0.04] text-white/50';
    return p.win_pct > 50 ? 'bg-emerald-500/20 text-emerald-200' : 'bg-rose-500/20 text-rose-200';
  };

  return (
    <div>
      <h2 className="section-title">All style records</h2>
      <p className="text-[11px] text-white/35 mb-3">
        Row style's win rate against the column style. Green or red only when the 95% interval excludes 50%.
        Grey cells have fewer than {all.min_n} fights. Click a cell for details.
      </p>
      <div className="overflow-x-auto">
        <table className="text-xs border-separate border-spacing-1 min-w-[720px]">
          <thead>
            <tr>
              <th />
              {all.styles.map(c => <th key={c} className="px-1 py-1 text-[10px] font-medium text-white/40 align-bottom w-[72px]">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {all.styles.map(r => (
              <tr key={r}>
                <th className="pr-2 text-right text-[10px] font-medium text-white/50 whitespace-nowrap">{r}</th>
                {all.styles.map(c => {
                  if (r === c) return <td key={c} className="rounded bg-dark-5/50 text-center text-white/15">—</td>;
                  const p = byKey[`${r}|${c}`];
                  const sel = (r === a && c === b);
                  return (
                    <td key={c}>
                      <button onClick={() => onPick(r, c)}
                        title={p?.enough ? `${r} ${p.win_pct}% vs ${c} (${p.wins}–${p.losses}, n=${p.n}; 95% ${p.ci[0]}–${p.ci[1]}%)` : `${r} vs ${c}: n=${p?.n ?? 0}, too few fights`}
                        className={`w-full rounded px-1 py-1.5 text-center leading-tight ${cellClass(p)} ${sel ? 'ring-2 ring-gold' : 'hover:ring-1 hover:ring-white/30'}`}>
                        <div className="tabular-nums">{p?.enough ? `${Math.round(p.win_pct)}%` : '·'}</div>
                        <div className="text-[9px] opacity-60 tabular-nums">n={p?.n ?? 0}</div>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
