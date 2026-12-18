import { useState, useRef, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getPrediction, getSnapshots, search, fmtProRecord, getFighter, getTrackRecordPick } from '../lib/api';
import StyleLabel from '../components/StyleLabel';
import StyleMatchupLine from '../components/StyleMatchupLine';

const WEIGHT_CLASSES = [
  { slug: 'strawweight',         name: 'Strawweight' },
  { slug: 'flyweight',           name: 'Flyweight' },
  { slug: 'bantamweight',        name: 'Bantamweight' },
  { slug: 'featherweight',       name: 'Featherweight' },
  { slug: 'lightweight',         name: 'Lightweight' },
  { slug: 'welterweight',        name: 'Welterweight' },
  { slug: 'middleweight',        name: 'Middleweight' },
  { slug: 'light-heavyweight',   name: 'Light Heavyweight' },
  { slug: 'heavyweight',         name: 'Heavyweight' },
  { slug: 'womens-strawweight',  name: "Women's Strawweight" },
  { slug: 'womens-flyweight',    name: "Women's Flyweight" },
  { slug: 'womens-bantamweight', name: "Women's Bantamweight" },
  { slug: 'womens-featherweight',name: "Women's Featherweight" },
  { slug: 'catch-weight',        name: 'Catch Weight' },
];
const PICK_ID_RE = /^[0-9a-f-]{36}$/i;

export default function PredictPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // Opened from a Track Record pick (?pick=<prediction_log id>): the locked pick is
  // shown above the result, read from the log by id (never from the URL), and
  // snapshots stay Current — no fantasy, and nothing here writes to the log.
  const [pickId, setPickId] = useState(() => {
    const id = searchParams.get('pick');
    return id && PICK_ID_RE.test(id) ? id : null;
  });
  const [loggedPick, setLoggedPick] = useState(null);
  const [pickError, setPickError] = useState(null);
  const [f1, setF1] = useState(null);
  const [f2, setF2] = useState(null);
  const [weightClass, setWeightClass] = useState('');
  // null = auto (5 when either fighter is a current champion, else 3); the user can override.
  const [rounds, setRounds] = useState(null);
  // Snapshot per fighter: { mode: 'current' | 'peak' | 'asof' | 'title', date? }. Anything but
  // current on either side makes a FANTASY matchup (labelled, never logged to the Track Record).
  const [snap1, setSnap1] = useState({ mode: 'current' });
  const [snap2, setSnap2] = useState({ mode: 'current' });
  const [prediction, setPrediction] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const isFantasyRequest = snap1.mode !== 'current' || snap2.mode !== 'current';

  // Pre-load fighters, weight class (?wc=<slug>) and rounds (?rounds=3|5) from URL
  // params and auto-predict if both fighters are present.
  useEffect(() => {
    const slug1 = searchParams.get('f1') || searchParams.get('fighter1');
    const slug2 = searchParams.get('f2') || searchParams.get('fighter2');
    const wcParam = searchParams.get('wc');
    const wc = WEIGHT_CLASSES.some(w => w.slug === wcParam) ? wcParam : '';
    const rParam = Number(searchParams.get('rounds'));
    const rds = [3, 5].includes(rParam) ? rParam : null;
    if (wc) setWeightClass(wc);
    if (rds) setRounds(rds);
    if (pickId) {
      getTrackRecordPick(pickId).then(setLoggedPick)
        .catch(e => setPickError(e.response?.status === 404 ? 'That logged pick was not found.' : 'Could not load the logged pick.'));
    }
    if (!slug1 && !slug2) return;

    Promise.all([
      slug1 ? getFighter(slug1).then(d => d.fighter).catch(() => null) : Promise.resolve(null),
      slug2 ? getFighter(slug2).then(d => d.fighter).catch(() => null) : Promise.resolve(null),
    ]).then(([fighter1, fighter2]) => {
      if (fighter1) setF1(fighter1);
      if (fighter2) setF2(fighter2);
      if (fighter1 && fighter2) {
        setLoading(true); setError(null); setPrediction(null);
        getPrediction(fighter1.slug, fighter2.slug, wc || null, rds)
          .then(setPrediction)
          .catch(e => setError(e.response?.data?.error || 'Prediction failed. Try again.'))
          .finally(() => setLoading(false));
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Any change to the matchup leaves pick mode: the analysis no longer re-runs the
  // logged bout, so the banner and the now-stale URL params go.
  const leavePickMode = () => {
    if (!pickId) return;
    setPickId(null); setLoggedPick(null); setPickError(null);
    setSearchParams({}, { replace: true });
  };

  const predict = async () => {
    if (!f1 || !f2) return;
    setLoading(true); setError(null); setPrediction(null);
    try {
      const data = await getPrediction(f1.slug, f2.slug, weightClass || null, rounds, isFantasyRequest ? { f1: snap1, f2: snap2 } : null);
      setPrediction(data);
    } catch (e) {
      setError(e.response?.data?.error || 'Prediction failed. Try again.');
    } finally {
      setLoading(false);
    }
  };

  const canPredict = f1 && f2 && f1.slug !== f2.slug;
  // Toggle display: explicit choice, else the auto default (champion -> 5), else what the server used.
  const autoRounds = (f1?.is_champion || f2?.is_champion) ? 5 : 3;
  const shownRounds = rounds ?? prediction?.scheduled_rounds ?? autoRounds;

  return (
    <main className="max-w-5xl mx-auto px-4 py-8">
      <div className="mb-8">
        <h1 className="page-header">FIGHT PREDICTOR</h1>
        <p className="page-sub">
          Select any two fighters. The model weighs UFC Elo rating, opponent-adjusted striking, age, grappling and pro record, plus a size adjustment for cross-weight bouts.
        </p>
        <div className="text-xs text-white/20 bg-dark-3 border border-white/[0.06] rounded-lg px-4 py-3 mt-3">
          Predictions are generated from historical data. Not a guarantee of outcome. Do not use for betting.
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-4 items-start mb-5">
        <FighterSelector label="Fighter 1" selected={f1} onSelect={f => { leavePickMode(); setF1(f); }} onClear={() => { leavePickMode(); setF1(null); setSnap1({ mode: 'current' }); setPrediction(null); }}
          snapshot={snap1} onSnapshot={s => { setSnap1(s); setPrediction(null); }} showSnapshot={!pickId} />
        <div className="flex items-center justify-center pt-8">
          <span className="font-display text-3xl text-loss tracking-widest">VS</span>
        </div>
        <FighterSelector label="Fighter 2" selected={f2} onSelect={f => { leavePickMode(); setF2(f); }} onClear={() => { leavePickMode(); setF2(null); setSnap2({ mode: 'current' }); setPrediction(null); }}
          snapshot={snap2} onSnapshot={s => { setSnap2(s); setPrediction(null); }} showSnapshot={!pickId} />
      </div>

      {isFantasyRequest && (
        <div className="text-center text-[11px] text-purple-300/80 bg-purple-500/10 border border-purple-500/20 rounded-lg px-4 py-2 mb-5 max-w-2xl mx-auto">
          <span className="font-display tracking-widest">FANTASY MATCHUP</span> — at least one fighter is taken as of a past date. Hypothetical; never logged to the Track Record.
        </div>
      )}

      <div className="flex flex-wrap justify-center gap-3 mb-6">
        <div className="flex items-center gap-3 bg-dark-3 border border-white/[0.06] rounded-lg px-4 py-2.5">
          <span className="text-[10px] tracking-[0.2em] text-white/30 uppercase">Rounds</span>
          <div className="flex rounded overflow-hidden border border-white/[0.08]">
            {[3, 5].map(n => (
              <button
                key={n}
                type="button"
                onClick={() => { if (n !== shownRounds) { leavePickMode(); setRounds(n); setPrediction(null); } }}
                className={`px-3 py-1 text-sm font-display tracking-widest transition-colors ${shownRounds === n ? 'bg-gold text-dark-DEFAULT' : 'text-white/50 hover:text-white'}`}
              >
                {n}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-white/25">{rounds == null ? (autoRounds === 5 ? 'auto · title fight' : 'auto') : 'manual'}</span>
        </div>
        <div className="flex items-center gap-3 bg-dark-3 border border-white/[0.06] rounded-lg px-4 py-2.5">
          <span className="text-[10px] tracking-[0.2em] text-white/30 uppercase">Weight Class</span>
          <select
            value={weightClass}
            onChange={e => { leavePickMode(); setWeightClass(e.target.value); setPrediction(null); }}
            className="bg-dark-3 border-none text-sm text-white/80 focus:outline-none cursor-pointer rounded"
          >
            <option value="" className="bg-dark-3 text-white">Auto (fighter's natural class)</option>
            {WEIGHT_CLASSES.map(wc => (
              <option key={wc.slug} value={wc.slug} className="bg-dark-3 text-white">{wc.name}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex justify-center mb-10">
        <button
          onClick={predict}
          disabled={!canPredict || loading}
          className={`font-display tracking-widest text-base px-10 py-3 rounded-lg transition-all duration-200 ${
            canPredict && !loading ? 'bg-gold text-dark-DEFAULT hover:bg-gold-light' : 'bg-dark-4 text-white/20 cursor-not-allowed'
          }`}
        >
          {loading ? 'ANALYZING...' : 'GENERATE PREDICTION'}
        </button>
      </div>

      {pickId && pickError && <div className="text-white/40 text-xs text-center mb-6">{pickError}</div>}
      {pickId && loggedPick && f1 && f2 && (
        loggedPick.fighter1.id === f1.id && loggedPick.fighter2.id === f2.id
          ? <LoggedPickBanner pick={loggedPick} rounds={shownRounds} weightClass={weightClass} modelVersion={prediction?.model_version} />
          : <div className="text-white/40 text-xs text-center mb-6">This link's fighters don't match the logged pick, so it is not shown.</div>
      )}

      {error && <div className="text-red-400 text-sm text-center mb-6">{error}</div>}

      {loading && (
        <div className="text-center py-16">
          <div className="font-display text-2xl tracking-widest text-white/20 mb-3">ANALYZING FIGHTERS</div>
          <div className="text-sm text-white/30">Rating fighters, adjusting for opponents, weighing size...</div>
          <div className="mt-6 flex justify-center gap-1.5">
            {[0,1,2].map(i => (
              <div key={i} className="w-2 h-2 bg-gold rounded-full animate-bounce" style={{animationDelay:`${i*0.15}s`}} />
            ))}
          </div>
        </div>
      )}

      {prediction && !loading && <PredictionResult prediction={prediction} f1Name={f1} f2Name={f2} />}
    </main>
  );
}

// The pick as locked in prediction_log (values exactly as stored), above today's
// re-run. Completed (or past-date) bouts get a leakage note: today's ratings and
// stats may already contain this fight.
const LOG_STATUS = {
  hit:     { label: 'HIT',     cls: 'bg-green-500/15 text-green-400' },
  miss:    { label: 'MISS',    cls: 'bg-red-500/15 text-red-400' },
  void:    { label: 'VOID',    cls: 'bg-white/5 text-white/40' },
  pending: { label: 'PENDING', cls: 'bg-gold/10 text-gold' },
};
const VOID_TEXT = { draw: 'Draw', no_contest: 'No contest', cancelled: 'Bout cancelled', matchup_changed: 'Opponent changed' };
const todayET = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

function LoggedPickBanner({ pick, rounds, weightClass, modelVersion }) {
  const graded = pick.status === 'hit' || pick.status === 'miss';
  const st = graded && pick.tossup ? { label: 'TOSS-UP', cls: 'bg-white/5 text-white/50' } : LOG_STATUS[pick.status];
  const past = pick.status !== 'pending' || pick.event.date < todayET();
  const fmtDate = d => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const r = pick.result;
  const outcome = pick.status === 'pending' ? 'Not yet fought'
    : pick.status === 'void' ? (VOID_TEXT[pick.void_reason] || 'Void')
    : r ? `${r.winner_name} by ${r.method || '?'}${r.round ? `, R${r.round}${r.time ? ' ' + r.time : ''}` : ''}` : '';
  const differs = (pick.scheduled_rounds && rounds !== pick.scheduled_rounds) || ((pick.weight_class || '') !== (weightClass || ''));
  return (
    <div className="card p-5 mb-6 border-gold/30">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="text-[10px] tracking-[0.3em] text-gold uppercase">Logged pick · locked</span>
        <span className={`text-[10px] font-bold tracking-widest rounded px-2 py-0.5 ${st.cls}`}>{st.label}</span>
        <Link to="/track-record" className="ml-auto text-[11px] text-white/40 hover:text-gold">Track Record →</Link>
      </div>
      <div className="text-sm">
        <span className="text-white font-medium">{pick.pick.name}</span>
        <span className="text-white/70"> {pick.pick.win_pct.toFixed(1)}% · {pick.pick.method} · </span>
        <span className="text-white/70 capitalize">{pick.tossup ? 'toss-up' : `${pick.confidence} confidence`}</span>
      </div>
      <div className="text-xs text-white/40 mt-1">
        {pick.fighter1.name} {pick.fighter1.win_pct.toFixed(1)}% vs {pick.fighter2.name} {pick.fighter2.win_pct.toFixed(1)}%
        {' · '}model {pick.model_version} · logged {fmtDate(pick.logged_at)} · {pick.event.name} ({pick.event.date})
      </div>
      <div className="text-xs text-white/50 mt-1">Result: {outcome}</div>
      {pick.note && <div className="text-[11px] italic text-white/40 mt-1">Note: {pick.note}</div>}
      {pick.late_replacement && (
        <div className="text-[11px] text-orange-300/80 mt-1">
          Late replacement: {pick.late_replacement.name} stepped in on {pick.late_replacement.notice_days != null ? `${pick.late_replacement.notice_days} days'` : 'unknown'} notice
          ({pick.late_replacement.source === 'wikipedia' ? 'per Wikipedia' : 'from the card change'}). The logged pick used those short-notice inputs; the re-run below assumes a full camp.
        </div>
      )}
      <div className="mt-3 pt-3 border-t border-white/[0.06] text-[11px] text-white/50 leading-relaxed">
        <span className="text-white/80 font-medium">The analysis below is today's model{modelVersion ? ` (${modelVersion})` : ''}</span>, re-run now — not the logged pick, which never changes.
        {past && <> Today's numbers may include data from after this {pick.status === 'void' && pick.void_reason === 'cancelled' ? 'bout\'s scheduled date' : 'fight, including its result'}.</>}
        {differs && <span className="text-orange-300"> The rounds or weight class below differ from the logged bout ({pick.scheduled_rounds} rounds{pick.weight_class ? `, ${pick.weight_class}` : ''}).</span>}
      </div>
    </div>
  );
}

function FighterSelector({ label, selected, onSelect, onClear, snapshot, onSnapshot, showSnapshot = true }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const timer = useRef(null);

  const onType = (val) => {
    setQ(val);
    clearTimeout(timer.current);
    if (val.length < 2) { setResults([]); setOpen(false); return; }
    timer.current = setTimeout(async () => {
      const data = await search(val, 8);
      setResults(data.fighters || []);
      setOpen(true);
    }, 250);
  };

  const pick = (f) => { onSelect(f); setQ(''); setResults([]); setOpen(false); };

  if (selected) {
    return (
      <div className="card p-5 text-center relative">
        <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-3">{label}</div>
        <div className="w-16 h-16 rounded-full bg-dark-4 border-2 border-gold/40 flex items-center justify-center font-display text-2xl text-gold mx-auto mb-3">
          {selected.first_name?.[0]}{selected.last_name?.[0]}
        </div>
        <Link to={`/fighters/${selected.slug}`} className="font-display text-xl tracking-wider hover:text-gold transition-colors">
          {selected.first_name?.toUpperCase()} {selected.last_name?.toUpperCase()}
        </Link>
        <div className="text-xs text-white/40 mt-1">{fmtProRecord(selected)}</div>
        <StyleLabel slug={selected.slug} asOf={snapshot.date} className="block text-xs text-gold/70 mt-0.5" />
        {showSnapshot && <SnapshotSelector fighter={selected} snapshot={snapshot} onChange={onSnapshot} />}
        <button
          onClick={onClear}
          className="mt-4 flex items-center gap-1.5 mx-auto text-xs text-white/40 hover:text-red-400 transition-colors border border-white/10 hover:border-red-500/30 rounded-lg px-3 py-1.5"
        >
          <span>&#x2715;</span> Change Fighter
        </button>
      </div>
    );
  }

  return (
    <div className="card p-5">
      <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-3">{label}</div>
      <div className="relative">
        <input
          type="text" value={q} onChange={e => onType(e.target.value)}
          placeholder="Search fighter name..." className="input-dark"
          onFocus={() => results.length && setOpen(true)}
        />
        {open && results.length > 0 && (
          <div className="absolute top-full mt-1 left-0 right-0 bg-dark-3 border border-white/10 rounded-xl overflow-hidden shadow-2xl z-40 max-h-64 overflow-y-auto">
            {results.map(f => (
              <button key={f.id} onClick={() => pick(f)}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-dark-4 transition-colors text-left border-b border-white/[0.04] last:border-0">
                <div className="w-9 h-9 rounded-full bg-dark-5 flex items-center justify-center font-display text-sm text-gold flex-shrink-0">
                  {f.first_name?.[0]}{f.last_name?.[0]}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium">{f.first_name} {f.last_name}</div>
                  <div className="text-xs text-white/40">{fmtProRecord(f)}</div>
                </div>
                <span className={`ml-auto text-[9px] px-2 py-0.5 rounded-full ${f.status === 'active' ? 'bg-win/10 text-win' : 'bg-white/5 text-white/30'}`}>
                  {f.status}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Snapshot picker under a selected fighter: Current / Peak (or "Peak so far") /
// As of title win (one per title win) / As of fight. Loads the fighter's options
// once; a retired fighter defaults to Peak with a note. Dates are the fight's
// date; the server takes the fighter as they stood after that fight.
function SnapshotSelector({ fighter, snapshot, onChange }) {
  const [opts, setOpts] = useState(null);
  const [showList, setShowList] = useState(null); // null | 'defenses' | 'fights'
  // Peak carries its date (confirmed peaks only) so the card's style label can be
  // taken as of the same cut; the server ignores a date on mode 'peak'.
  const peakPick = d => (d.peak?.confirmed ? { mode: 'peak', date: d.peak.date } : { mode: 'peak' });
  useEffect(() => {
    let alive = true;
    setOpts(null); setShowList(null);
    getSnapshots(fighter.slug).then(d => {
      if (!alive) return;
      setOpts(d);
      if (d.retired && d.peak && snapshot.mode === 'current') onChange(peakPick(d));
    }).catch(() => alive && setOpts({ peak: null, fights: [], retired: false, error: true }));
    return () => { alive = false; };
  }, [fighter.slug]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!opts) return <div className="text-[10px] text-white/25 mt-3">loading snapshots…</div>;
  const titleWins = (opts.fights || []).filter(f => f.title_win && f.title_kind !== 'defense');
  const defenses = (opts.fights || []).filter(f => f.title_win && f.title_kind === 'defense');
  const peakLabel = opts.peak ? (opts.peak.confirmed ? `Peak · ${opts.peak.date.slice(0, 4)}` : 'Peak so far') : null;
  const isTitle = snapshot.mode === 'title', isAsOf = snapshot.mode === 'asof';
  const onDefense = isTitle && defenses.some(f => f.date === snapshot.date);
  const chip = (active, extra = '') => `px-2.5 py-1 text-[11px] rounded-full border transition-colors ${active ? 'bg-purple-500/20 text-purple-200 border-purple-400/40' : 'text-white/45 border-white/10 hover:text-white hover:border-white/25'} ${extra}`;
  const fmtDate = d => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const pick = s => { setShowList(null); onChange(s); };
  const toggleList = which => setShowList(v => (v === which ? null : which));
  const selectCls = 'mt-2 w-full bg-dark-4 border border-white/10 text-xs text-white/80 rounded px-2 py-1.5 focus:outline-none';

  return (
    <div className="mt-4 pt-3 border-t border-white/[0.06] text-left">
      <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-2 text-center">Snapshot</div>
      <div className="flex flex-wrap justify-center gap-1.5">
        <button type="button" className={chip(snapshot.mode === 'current')} onClick={() => pick({ mode: 'current' })}>Current</button>
        {peakLabel && (
          <button type="button" className={chip(snapshot.mode === 'peak')} onClick={() => pick(peakPick(opts))}
            title={opts.peak.confirmed ? `Highest rating ${opts.peak.rating} after the ${opts.peak.date} bout; the rating has since dropped or the fighter retired, so the age-decline penalty is neutralized` : `Rating ${opts.peak.rating} is still at its high: "Peak so far" is the current snapshot with normal age effects`}>
            {peakLabel}
          </button>
        )}
        {titleWins.map(f => (
          <button key={f.id} type="button" className={chip(isTitle && snapshot.date === f.date)} onClick={() => pick({ mode: 'title', date: f.date })}
            title={`${f.event} — ${f.interim ? 'interim ' : ''}title win over ${f.opponent}; age-decline penalty neutralized`}>
            {f.interim ? 'Interim title' : 'Title win'} vs {f.opponent_last || f.opponent || '?'} · {f.date.slice(0, 4)}
          </button>
        ))}
        {defenses.length > 0 && (
          <button type="button" className={chip(onDefense || showList === 'defenses')} onClick={() => toggleList('defenses')}
            title="Title defenses — each one is an 'as of title win' snapshot (age-decline penalty neutralized)">
            {onDefense ? `Defense vs ${defenses.find(f => f.date === snapshot.date)?.opponent_last || '?'} · ${snapshot.date.slice(0, 4)}` : `Defenses (${defenses.length})…`}
          </button>
        )}
        {opts.fights?.length > 0 && (
          <button type="button" className={chip(isAsOf || showList === 'fights')} onClick={() => toggleList('fights')}>As of fight…</button>
        )}
      </div>
      {showList === 'defenses' && (
        <select
          value={onDefense ? snapshot.date : ''}
          onChange={e => e.target.value && pick({ mode: 'title', date: e.target.value })}
          className={selectCls}
        >
          <option value="" className="bg-dark-3">Pick a title defense</option>
          {defenses.map(f => (
            <option key={f.id} value={f.date} className="bg-dark-3">
              {fmtDate(f.date)} · {f.interim ? 'interim ' : ''}def. {f.opponent || '?'} · {f.event}
            </option>
          ))}
        </select>
      )}
      {showList === 'fights' && (
        <select
          value={isAsOf ? snapshot.date : ''}
          onChange={e => e.target.value && pick({ mode: 'asof', date: e.target.value })}
          className={selectCls}
        >
          <option value="" className="bg-dark-3">Pick a fight (fighter as they stood after it)</option>
          {opts.fights.map(f => (
            <option key={f.id} value={f.date} className="bg-dark-3">
              {fmtDate(f.date)} · {f.result === 'win' ? 'W' : f.result === 'loss' ? 'L' : f.result.toUpperCase()} vs {f.opponent || '?'} · {f.event}
            </option>
          ))}
        </select>
      )}
      <div className="text-[10px] text-white/30 mt-2 text-center leading-relaxed">
        {snapshot.mode === 'current' && opts.retired && 'Retired — "Current" uses today\'s age and layoff.'}
        {snapshot.mode === 'current' && !opts.retired && 'Today, full career.'}
        {snapshot.mode === 'peak' && opts.peak && (opts.peak.confirmed
          ? <>Highest rating ({opts.peak.rating}) after the {fmtDate(opts.peak.date)} bout.{opts.retired ? ' Retired' : ` Rating has since dropped to ${opts.peak.current_rating}`}, so the peak is confirmed and the age-decline penalty is neutralized.</>
          : <>Rating ({opts.peak.rating}) is still at its high — treated as today's fighter with normal age effects.</>)}
        {isTitle && `As of the ${fmtDate(snapshot.date)} title win; winning the belt confirms no decline, so the age-decline penalty is neutralized.`}
        {isAsOf && `As they stood after the ${fmtDate(snapshot.date)} fight, with normal age effects.`}
      </div>
    </div>
  );
}

// Banner for a fantasy result: both snapshots with dates, the era adjustment
// (estimated, not learned), and the never-logged note.
function FantasyBanner({ fantasy, f1, f2 }) {
  const side = (f, s) => {
    const neutral = s.age_neutralized ? ' · age penalty neutralized' : '';
    const when = s.cutoff ? `as of ${s.date}` : 'today';
    return <><span className="text-white/90 font-medium">{f?.first_name} {f?.last_name}</span> <span className="text-white/50">— {s.label}, {when}: age {s.age}, {s.ufc_fights} UFC fights, Glicko {s.glicko}{neutral}</span></>;
  };
  const era = fantasy.era_adjustment;
  const sign = v => (v >= 0 ? '+' : '') + v;
  return (
    <div className="card p-5 border-purple-500/30">
      <div className="text-[10px] tracking-[0.3em] text-purple-300 uppercase mb-3">Fantasy matchup · hypothetical</div>
      <div className="space-y-1.5 text-sm">
        <div>{side(f1, fantasy.fighter1)}</div>
        <div>{side(f2, fantasy.fighter2)}</div>
      </div>
      {era && (
        <div className="mt-4 pt-3 border-t border-white/[0.06] text-xs text-white/50 leading-relaxed">
          <span className="text-white/80 font-medium">Era adjustment</span> <span className="text-[10px] uppercase tracking-wider text-white/30">estimated, not learned directly</span>
          <div className="mt-1">
            Snapshots {Math.abs(era.years_apart)} years apart. {f1?.last_name}'s ratings re-based onto {f2?.last_name}'s date: {sign(era.shift_glicko)} Glicko / {sign(era.shift_elo)} Elo
            (rating-scale drift {sign(era.rebase_glicko)} / {sign(era.rebase_elo)}; estimated field improvement {era.field_improvement > 0 ? `${era.field_improvement} pts` : 'none'}).
            Skill-only pick {era.skill_prob_before}% → {era.skill_prob_after}% for {f1?.last_name}.
            {era.reliability === 'low' && <span className="text-orange-300"> Spans a pre-2005 era, where the estimate is unreliable.</span>}
            {' '}Stats are not era-adjusted.
          </div>
        </div>
      )}
      <div className="mt-3 text-[10px] text-white/30">Never logged to the Track Record.</div>
    </div>
  );
}

function WeightClassContext({ ctx, f1, f2 }) {
  const warnings = [];
  if (ctx.f1_moving_up && ctx.f1_primary_class) warnings.push((f1?.last_name || '') + ' moving UP from ' + ctx.f1_primary_class);
  if (ctx.f1_moving_down && ctx.f1_primary_class) warnings.push((f1?.last_name || '') + ' moving DOWN from ' + ctx.f1_primary_class);
  if (ctx.f2_moving_up && ctx.f2_primary_class) warnings.push((f2?.last_name || '') + ' moving UP from ' + ctx.f2_primary_class);
  if (ctx.f2_moving_down && ctx.f2_primary_class) warnings.push((f2?.last_name || '') + ' moving DOWN from ' + ctx.f2_primary_class);

  return (
    <div className={`card p-4 mb-5 ${ctx.has_size_mismatch ? 'border-orange-500/20' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] tracking-[0.2em] text-white/30 uppercase">Predicting at</span>
        <span className="text-sm font-medium text-gold">{ctx.weight_class}</span>
        {warnings.map((w, i) => (
          <span key={i} className="text-[10px] bg-orange-500/10 text-orange-300 px-2 py-0.5 rounded-full border border-orange-500/20">{w}</span>
        ))}
        {ctx.uncertainty_flag && (
          <span className="text-[10px] text-white/25 ml-auto">Cross-weight matchup — added uncertainty</span>
        )}
      </div>
    </div>
  );
}

function MethodBar({ label, pct, color }) {
  return (
    <div>
      <div className="flex justify-between mb-1.5">
        <span className="text-xs text-white/40">{label}</span>
        <span className="text-xs font-medium">{pct?.toFixed(1)}%</span>
      </div>
      <div className="stat-bar-track">
        <div className={`stat-bar-fill ${color}`} style={{ width: `${Math.min(pct,100)}%` }} />
      </div>
    </div>
  );
}

// Key factors arrive from the engine already phrased from the advantaged
// fighter's side, shaped "{sentence} · {N} pts". Show the sentence as the row
// text and the point contribution as a gold chip on the right.
function KeyFactorRow({ rank, factor }) {
  const m = factor.match(/^(.*?)\s*·\s*(\d+)\s*pts\s*$/i);
  const detail = m ? m[1].trim() : factor;
  const pts = m ? m[2] : null;

  return (
    <div className="flex items-center gap-3 py-3">
      <span className="font-display text-base text-gold/70 w-5 flex-shrink-0 text-center leading-none">{rank}</span>
      <div className="flex-1 min-w-0">
        <div className="text-sm text-white/90 leading-snug">{detail}</div>
      </div>
      {pts && (
        <span className="flex-shrink-0 text-[10px] tracking-wide bg-gold/10 text-gold border border-gold/25 rounded-full px-2.5 py-1 whitespace-nowrap">
          +{pts} pts
        </span>
      )}
    </div>
  );
}

// The API returns its numbers under fighter1_*/fighter2_* prefixes and the
// fighter objects alongside them. Those agree on a freshly computed prediction,
// but a cached row can arrive in the opposite orientation, so verify that
// fighter1.id really is fighter1_id rather than assuming the prefix.
//
// Mirrored when they disagree: the id pair, the win/ko/sub/dec percentages, and
// the per-round f1/f2 outputs. f1_control_pct is fighter1's SHARE, so it
// mirrors as 100 - x. Left alone: key_factors, ai_breakdown and
// projected_control, which are rendered text naming the fighters explicitly and
// are already correct in either ordering.
function orientToFighters(p) {
  const flipped = !!(p.fighter1?.id && p.fighter1_id && p.fighter1.id !== p.fighter1_id);
  if (!flipped) return { p, flipped };
  return {
    flipped,
    p: {
      ...p,
      fighter1_id:      p.fighter2_id,      fighter2_id:      p.fighter1_id,
      fighter1_win_pct: p.fighter2_win_pct, fighter2_win_pct: p.fighter1_win_pct,
      fighter1_ko_pct:  p.fighter2_ko_pct,  fighter2_ko_pct:  p.fighter1_ko_pct,
      fighter1_sub_pct: p.fighter2_sub_pct, fighter2_sub_pct: p.fighter1_sub_pct,
      fighter1_dec_pct: p.fighter2_dec_pct, fighter2_dec_pct: p.fighter1_dec_pct,
      round_projections: Array.isArray(p.round_projections)
        ? p.round_projections.map(r => ({
            ...r,
            f1_output: r.f2_output,
            f2_output: r.f1_output,
            f1_control_pct: r.f1_control_pct == null ? r.f1_control_pct : 100 - parseFloat(r.f1_control_pct),
          }))
        : p.round_projections,
    },
  };
}

function PredictionResult({ prediction, f1Name, f2Name }) {
  const { p, flipped } = orientToFighters(prediction);
  if (flipped) {
    console.warn('[predict] payload arrived mirrored (fighter1_id !== fighter1.id) — corrected client-side; check the API cache orientation');
  }
  const f1 = p.fighter1 || f1Name;
  const f2 = p.fighter2 || f2Name;
  const f1WinPct = parseFloat(p.fighter1_win_pct);
  const f2WinPct = parseFloat(p.fighter2_win_pct);
  const confidenceColor = { high: 'text-win', medium: 'text-gold', low: 'text-white/40' }[p.confidence] || 'text-white/40';

  return (
    <div className="space-y-5">
      {p.fantasy?.is_fantasy && <FantasyBanner fantasy={p.fantasy} f1={f1} f2={f2} />}
      {p.fantasy && !p.fantasy.is_fantasy && (p.fantasy.fighter1.mode === 'peak_so_far' || p.fantasy.fighter2.mode === 'peak_so_far') && (
        <div className="text-[11px] text-white/40 text-center">
          {[p.fantasy.fighter1.mode === 'peak_so_far' && f1, p.fantasy.fighter2.mode === 'peak_so_far' && f2].filter(Boolean).map(f => `${f.first_name} ${f.last_name}`).join(' and ')} — "Peak so far": rating still at its high, so this is the ordinary current prediction with normal age effects.
        </div>
      )}
      {p.weight_class_context && <WeightClassContext ctx={p.weight_class_context} f1={f1} f2={f2} />}

      <div className="card p-6">
        <div className="text-[10px] tracking-[0.3em] text-gold uppercase text-center mb-4">
          Win Probability <span className={`ml-3 ${confidenceColor}`}>· {p.confidence?.toUpperCase()} CONFIDENCE</span>
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] gap-4 items-center mb-5">
          <div className="text-center">
            <div className="font-display text-4xl tracking-wider">{f1WinPct}%</div>
            <Link to={`/fighters/${f1?.slug}`} className="text-sm font-medium hover:text-gold transition-colors">{f1?.first_name} {f1?.last_name}</Link>
            <StyleLabel slug={f1?.slug} profile={p.style_profiles?.fighter1} className="block text-xs text-gold/60 mt-0.5" />
          </div>
          <div className="font-display text-2xl text-loss tracking-widest">VS</div>
          <div className="text-center">
            <div className="font-display text-4xl tracking-wider">{f2WinPct}%</div>
            <Link to={`/fighters/${f2?.slug}`} className="text-sm font-medium hover:text-gold transition-colors">{f2?.first_name} {f2?.last_name}</Link>
            <StyleLabel slug={f2?.slug} profile={p.style_profiles?.fighter2} className="block text-xs text-gold/60 mt-0.5" />
          </div>
        </div>
        <div className="relative h-3 bg-dark-5 rounded-full overflow-hidden">
          <div className="absolute left-0 top-0 h-full bg-gold rounded-full" style={{ width: `${f1WinPct}%` }} />
          <div className="absolute right-0 top-0 h-full bg-red-700/70 rounded-full" style={{ width: `${f2WinPct}%` }} />
        </div>
        <div className="flex justify-between mt-1.5">
          <span className="text-xs text-gold">{f1?.last_name}</span>
          <span className="text-xs text-red-400">{f2?.last_name}</span>
        </div>
        {p.style_matchup && (
          <div className="mt-4 pt-3 border-t border-white/[0.04] text-center">
            <div className="grid grid-cols-2 gap-3 mb-3">
              <StyleMini prof={p.style_profiles?.fighter1} />
              <StyleMini prof={p.style_profiles?.fighter2} />
            </div>
            <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-1">How these styles usually match up</div>
            <StyleMatchupLine matchup={p.style_matchup} className="text-xs" />
            <p className="text-[10px] text-white/25 mt-1">
              Historical record only. Style did not pass the model gate, so it does not change the win probability.{' '}
              <Link to={`/styles?a=${encodeURIComponent(p.style_matchup.a || '')}&b=${encodeURIComponent(p.style_matchup.b || '')}`} className="text-gold/60 hover:text-gold">Explore styles</Link>
            </p>
          </div>
        )}
        <p className="text-[10px] text-white/25 leading-relaxed mt-4 pt-3 border-t border-white/[0.04] text-center">
          Win probability from the UFCDB logistic model ({p.model_version}): point-in-time UFC Elo rating, striking adjusted
          for the quality of opposition, age (and age against rating), accuracy and defense, grappling rates, layoff and pro record.
          Cross-weight bouts add a hand-set size / weight-cut adjustment. Assumes a neutral venue and a full training camp for both fighters. Generated {new Date(p.generated_at).toLocaleDateString()}.
        </p>
      </div>

      {p.scheduled_rounds === 5 && (
        <p className="text-[11px] text-white/30 text-center">Five-round bout: win probability is unchanged (five-round features did not pass the model gate); method shares add the round 4–5 finish chance from UFC five-round fight data.</p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="card p-5">
          <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-4">{f1?.first_name} {f1?.last_name} wins by...</div>
          <div className="space-y-3">
            <MethodBar label="KO / TKO"   pct={parseFloat(p.fighter1_ko_pct)}  color="bg-red-600" />
            <MethodBar label="Submission" pct={parseFloat(p.fighter1_sub_pct)} color="bg-blue-600" />
            <MethodBar label="Decision"   pct={parseFloat(p.fighter1_dec_pct)} color="bg-gold" />
          </div>
        </div>
        <div className="card p-5">
          <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-4">{f2?.first_name} {f2?.last_name} wins by...</div>
          <div className="space-y-3">
            <MethodBar label="KO / TKO"   pct={parseFloat(p.fighter2_ko_pct)}  color="bg-red-600" />
            <MethodBar label="Submission" pct={parseFloat(p.fighter2_sub_pct)} color="bg-blue-600" />
            <MethodBar label="Decision"   pct={parseFloat(p.fighter2_dec_pct)} color="bg-gold" />
          </div>
        </div>
      </div>

      {p.round_projections?.length > 0 && (
        <div className="card p-5">
          <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-1">Round by Round Projection · {p.round_projections.length} rounds</div>
          <p className="text-[11px] text-white/30 mb-4">Projected significant strikes attempted per minute — each fighter's round-1 pace and round-to-round trend, shrunk toward the league{p.round_projections.length > 3 ? ' (rounds 4–5 from each fighter’s own championship-round output where they have it)' : ''}</p>
          <div className="grid grid-cols-[3.5rem_1fr_3.5rem] gap-3 mb-3">
            <span className="text-[10px] tracking-wider text-gold uppercase text-right truncate">{f1?.last_name}</span>
            <span />
            <span className="text-[10px] tracking-wider text-red-400 uppercase truncate">{f2?.last_name}</span>
          </div>
          <div className="space-y-3">
            {p.round_projections.map(r => {
              const o1 = parseFloat(r.f1_output), o2 = parseFloat(r.f2_output);
              return (
                <div key={r.round} className="grid grid-cols-[3.5rem_1fr_3.5rem] gap-3 items-center">
                  <span className={`text-sm tabular-nums text-right ${o1 >= o2 ? 'text-white font-semibold' : 'text-white/40'}`}>
                    {r.f1_output}
                  </span>
                  <div>
                    <div className="flex h-2 rounded-full overflow-hidden bg-dark-5">
                      <div className="bg-gold/70 transition-all duration-500" style={{ width: `${r.f1_control_pct}%` }} />
                      <div className="bg-red-700/60 transition-all duration-500" style={{ width: `${100 - r.f1_control_pct}%` }} />
                    </div>
                    <div className="text-[9px] tracking-wider text-white/25 uppercase text-center mt-1">Round {r.round}</div>
                  </div>
                  <span className={`text-sm tabular-nums ${o2 > o1 ? 'text-white font-semibold' : 'text-white/40'}`}>
                    {r.f2_output}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {p.key_factors?.length > 0 && (
        <div className="card p-5">
          <div className="text-[10px] tracking-[0.2em] text-white/30 uppercase mb-1">The Model's Evidence</div>
          <p className="text-[11px] text-white/30 mb-4">The statistical edges driving this probability, largest contribution first</p>
          <div className="divide-y divide-white/[0.04]">
            {p.key_factors.map((factor, i) => (
              <KeyFactorRow key={i} rank={i + 1} factor={factor} />
            ))}
          </div>
        </div>
      )}

      {p.ai_breakdown && (
        <div className="card p-6">
          <div className="text-[10px] tracking-[0.2em] text-gold uppercase mb-4">AI Analysis</div>
          <div className="text-sm text-white/70 leading-relaxed whitespace-pre-line">{p.ai_breakdown}</div>
          <div className="mt-4 pt-4 border-t border-white/[0.04] text-[10px] text-white/20">
            Generated by UFCDB prediction model {p.model_version} · {new Date(p.generated_at).toLocaleDateString()}
          </div>
        </div>
      )}

      <div className="flex gap-3 justify-center pt-2">
        <Link to={`/fighters/${f1?.slug}`} className="btn-outline text-xs">{f1?.last_name} Profile</Link>
        <Link to={`/fighters/${f2?.slug}`} className="btn-outline text-xs">{f2?.last_name} Profile</Link>
        <Link to={`/compare?f1=${f1?.slug}&f2=${f2?.slug}`} className="btn-outline text-xs">Compare Fighters</Link>
      </div>
    </div>
  );
}

// Compact style profile (styleEngine axes, UFC stats as of the snapshot). Display only.
function StyleMini({ prof }) {
  if (!prof?.hasData) return <div className="text-[11px] text-white/25">No UFC fight statistics for a style profile</div>;
  const a = prof.axes || {};
  const f = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d));
  return (
    <div className="text-[11px] text-white/45 leading-relaxed">
      <div className="text-xs text-gold/80 mb-0.5">{prof.label}</div>
      <div>{f(a.distance, 0)}% at distance · {f(a.pace)} sig att/min</div>
      <div>{f(a.wrestling)} TD/15 · {f(a.submission)} sub att/15 · {f(a.control, 0)}% control</div>
    </div>
  );
}
