/**
 * log-predictions.js — write the predictor's pick for every scheduled bout to
 * prediction_log BEFORE the event (migration 2026-10-15-prediction-log.sql).
 *
 * The log is append-only and the first pick per bout is locked: a bout already
 * logged for this event (same two fighters, either order) is skipped, even if
 * its weight class, rounds or the model have changed since. The database
 * enforces the same rules (prediction columns frozen, no deletes) and the same
 * cutoff (migration 2026-12-18-prediction-log-first-bout.sql): picks close at
 * events.first_bout_at (the ufc.com start of the first segment, set by
 * upcoming-cards.js) when that falls on the event's ET date or the day before;
 * without it, no picks on the event's ET date.
 *
 * Late replacements (late-replacements.js): a bout whose fighter stepped in late
 * (Wikipedia prose, else a card change against the event's earlier logged picks)
 * is predicted with the model's replacement / notice_days features set, logged with
 * replacement_fighter_id / notice_days (the value the model used) / notice_source,
 * and recorded in fight_replacements (a Wikipedia row is never overwritten by a
 * 'detected' one).
 *
 * Per bout: generatePrediction() as served on the Predict page — fight's weight
 * class, scheduled rounds from fights.time_format (else 5 for bo0 / title
 * bouts, 3 otherwise), no narrative, no cache. Predicted winner = the higher
 * win %; predicted method = that fighter's most likely of KO/TKO, SUB, DEC.
 *
 * --void-missing: before logging, grade 'void' every ungraded log row on the
 * event whose pair is no longer on the card ('matchup_changed' when either
 * fighter is still booked on the card, else 'cancelled'). Irreversible, so
 * only upcoming-cards.js passes it, and only right after a clean card sync.
 *
 * Flags: --event-id UUID[,UUID]  events to log (required unless --upcoming)
 *        --upcoming              every event dated after today (ET)
 *        --void-missing          see above
 *        --dry-run               print the picks, write nothing
 *        --replay-as-of ISO      with --dry-run: replay a past card as of that moment —
 *                                no cutoff, only picks logged before ISO count as logged,
 *                                bouts with results count as scheduled. Model numbers
 *                                use TODAY's data (post-fight results included).
 *        --no-wiki               skip the Wikipedia replacement check
 *
 * Run: node -r dotenv/config src/scrapers/log-predictions.js --event-id <uuid> [--dry-run]
 */
require('dotenv').config();
const supabase = require('../db/client');
const { generatePrediction } = require('../ml/predictionEngine');

const arg = name => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : null; };
const DRY = process.argv.includes('--dry-run');
const UPCOMING = process.argv.includes('--upcoming');
const VOID_MISSING = process.argv.includes('--void-missing');
const EVENT_IDS = (arg('--event-id') || '').split(',').map(s => s.trim()).filter(Boolean);
const REPLAY = arg('--replay-as-of');
const NO_WIKI = process.argv.includes('--no-wiki');
if (!EVENT_IDS.length && !UPCOMING) {
  console.error('Usage: log-predictions.js --event-id <uuid>[,<uuid>] | --upcoming  [--void-missing] [--dry-run] [--replay-as-of ISO] [--no-wiki]');
  process.exit(1);
}
if (REPLAY && (!DRY || VOID_MISSING || Number.isNaN(Date.parse(REPLAY)))) {
  console.error('--replay-as-of needs a valid ISO time and --dry-run, and cannot be combined with --void-missing');
  process.exit(1);
}
const { findReplacements } = require('./late-replacements');

// Event dates are US-local, so "today" is the ET date.
const todayEt = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const etDateOf = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const prevDay = d => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
// Same rule as the prediction_log trigger: picks close at first_bout_at when it falls on
// the event's ET date or the day before; otherwise no picks on or after the event's ET date.
function cutoffState(ev, now = Date.now()) {
  const today = etDateOf(now);
  if (ev.date < today) return { open: false, why: 'already happened (ET)' };
  const fb = ev.first_bout_at ? Date.parse(ev.first_bout_at) : NaN;
  if (Number.isFinite(fb) && [ev.date, prevDay(ev.date)].includes(etDateOf(fb))) {
    return now < fb ? { open: true } : { open: false, why: `first bout started ${new Date(fb).toISOString()}` };
  }
  return ev.date > today ? { open: true } : { open: false, why: 'fight day (ET) and no first_bout_at' };
}
// events.first_bout_at arrives with migration 2026-12-18-late-replacements.sql; until it
// has run, read events without it (= the date rule) instead of failing.
async function selectEvents(build) {
  let r = await build('id, name, date, first_bout_at');
  if (r.error && r.error.code === '42703') r = await build('id, name, date');
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
const NOTICE_COLS = ['replacement_fighter_id', 'notice_days', 'notice_source'];
const pairKey = (a, b) => [a, b].sort().join('|');
const roundsFor = f => {
  const m = (f.time_format || '').match(/^(\d)\s*Rnd/);
  if (m && (m[1] === '3' || m[1] === '5')) return +m[1];
  return f.bout_order === 0 || f.is_title_fight ? 5 : 3;
};

async function logEvent(ev) {
  const cut = REPLAY ? { open: true } : cutoffState(ev);
  if (!cut.open) {
    console.log(`${ev.name} (${ev.date}): picks closed — ${cut.why}; nothing logged`);
    return { logged: 0, skipped: 0, voided: 0, errors: 0 };
  }
  const { data: fights, error: fe } = await supabase.from('fights')
    .select('id, fighter1_id, fighter2_id, result, bout_order, weight_class_id, is_title_fight, time_format, created_at')
    .eq('event_id', ev.id).order('bout_order');
  if (fe) throw new Error(`fights: ${fe.message}`);
  const { data: loggedAll, error: le } = await supabase.from('prediction_log')
    .select('id, fighter1_id, fighter2_id, fighter1_name, fighter2_name, outcome, graded_at, logged_at')
    .eq('event_id', ev.id);
  if (le) throw new Error(`prediction_log: ${le.message}`);
  // A replay sees the log as it stood at REPLAY (later rows, and their grading, did not exist yet).
  const logged = REPLAY ? loggedAll.filter(r => r.logged_at < new Date(REPLAY).toISOString()).map(r => ({ ...r, outcome: null, graded_at: null })) : loggedAll;
  if (REPLAY) fights.forEach(f => { f.result = 'upcoming'; });

  const ids = [...new Set(fights.flatMap(f => [f.fighter1_id, f.fighter2_id]).filter(Boolean))];
  const { data: fighters } = ids.length
    ? await supabase.from('fighters').select('id, first_name, last_name').in('id', ids)
    : { data: [] };
  const nameOf = Object.fromEntries((fighters || []).map(f => [f.id, `${f.first_name} ${f.last_name}`.trim()]));

  console.log(`${ev.name} (${ev.date}): ${fights.length} bouts on card, ${logged.length} already logged`);
  const out = { logged: 0, skipped: 0, voided: 0, errors: 0 };

  // ── void logged picks whose matchup is gone ───────────────────────────────
  const onCard = new Set(fights.filter(f => f.fighter1_id && f.fighter2_id).map(f => pairKey(f.fighter1_id, f.fighter2_id)));
  const booked = new Set(fights.flatMap(f => [f.fighter1_id, f.fighter2_id]).filter(Boolean));
  for (const r of logged) {
    if (r.graded_at || onCard.has(pairKey(r.fighter1_id, r.fighter2_id))) continue;
    const reason = booked.has(r.fighter1_id) || booked.has(r.fighter2_id) ? 'matchup_changed' : 'cancelled';
    if (!VOID_MISSING) { console.log(`  not on card (pass --void-missing to void): ${r.fighter1_name} vs ${r.fighter2_name}`); continue; }
    if (DRY) { console.log(`  [dry] void ${reason}: ${r.fighter1_name} vs ${r.fighter2_name}`); out.voided++; continue; }
    const { error } = await supabase.from('prediction_log')
      .update({ outcome: 'void', void_reason: reason, correct: null, graded_at: new Date().toISOString() })
      .eq('id', r.id).is('graded_at', null);
    console.log(`  void ${reason}: ${r.fighter1_name} vs ${r.fighter2_name}${error ? '  ERROR ' + error.message : ''}`);
    if (error) out.errors++; else out.voided++;
  }

  // ── late replacements among the bouts about to be logged ─────────────────
  const loggedPairs = new Set(logged.map(r => pairKey(r.fighter1_id, r.fighter2_id)));
  let reps = new Map();
  if (fights.some(f => f.result === 'upcoming' && f.fighter1_id && f.fighter2_id && !loggedPairs.has(pairKey(f.fighter1_id, f.fighter2_id)))) {
    const found = await findReplacements({ ev, fights, logged, nameOf, asOf: REPLAY || new Date().toISOString(), wiki: !NO_WIKI });
    reps = found.byFight;
    found.notes.forEach(n => console.log(`  ! late replacements: ${n}`));
    for (const [fightId, r] of reps) {
      const f = fights.find(x => x.id === fightId);
      console.log(`  late replacement bo${f.bout_order}: ${nameOf[r.fighterId]} — ${r.days != null ? r.days + " days' notice" : 'notice not stated'} (${r.source}: ${(r.sentence || '').slice(0, 140)})`);
      if (DRY) continue;
      const { data: prev } = await supabase.from('fight_replacements').select('source').eq('fight_id', fightId).maybeSingle();
      if (prev && prev.source === 'wikipedia' && r.source === 'detected') continue;
      const { error } = await supabase.from('fight_replacements').upsert({ fight_id: fightId, fighter_id: r.fighterId, days: r.days, cue: r.cue,
        sentence: r.sentence, source: r.source, updated_at: new Date().toISOString() }, { onConflict: 'fight_id' });
      if (error) { console.log(`  ERROR fight_replacements ${fightId.slice(0, 8)}: ${error.message}`); out.errors++; }
    }
  }

  // ── log new bouts ─────────────────────────────────────────────────────────
  for (const f of fights) {
    const label = `bo${String(f.bout_order).padStart(2)} ${nameOf[f.fighter1_id] || '?'} vs ${nameOf[f.fighter2_id] || '?'}`;
    if (f.result !== 'upcoming') { console.log(`  skip ${label}: result=${f.result}`); out.skipped++; continue; }
    if (!f.fighter1_id || !f.fighter2_id) { console.log(`  skip ${label}: no fighter row`); out.skipped++; continue; }
    if (loggedPairs.has(pairKey(f.fighter1_id, f.fighter2_id))) { out.skipped++; continue; }

    const rounds = roundsFor(f);
    const rep = reps.get(f.id) || null;
    let p;
    try {
      p = await generatePrediction(f.fighter1_id, f.fighter2_id, f.weight_class_id ?? null,
        { scheduledRounds: rounds, skipCache: true, skipNarrative: true, ...(rep ? { notice: { fighterId: rep.fighterId, days: rep.days } } : {}) });
    } catch (e) {
      console.log(`  ERROR ${label}: ${e.message}`); out.errors++; continue;
    }
    // Guard: a fantasy / snapshot prediction can never be logged (the call above never asks
    // for one, but the log is write-once, so refuse rather than trust the caller).
    if (p.fantasy) { console.log(`  skip ${label}: fantasy prediction`); out.skipped++; continue; }
    if (rep && !p.notice) { console.log(`  ERROR ${label}: late-replacement context was not applied`); out.errors++; continue; }
    const f1Wins = p.fighter1_win_pct >= p.fighter2_win_pct; // exact 50/50 -> fighter1
    const pre = f1Wins ? 'fighter1' : 'fighter2';
    const methods = [['KO/TKO', p[`${pre}_ko_pct`]], ['SUB', p[`${pre}_sub_pct`]], ['DEC', p[`${pre}_dec_pct`]]];
    const method = methods.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    const row = {
      fight_id: f.id, event_id: ev.id, event_name: ev.name, event_date: ev.date,
      fighter1_id: f.fighter1_id, fighter2_id: f.fighter2_id,
      fighter1_name: nameOf[f.fighter1_id], fighter2_name: nameOf[f.fighter2_id],
      weight_class_id: f.weight_class_id ?? null, is_title_fight: !!f.is_title_fight, scheduled_rounds: rounds,
      model_version: p.model_version,
      fighter1_win_pct: p.fighter1_win_pct, fighter2_win_pct: p.fighter2_win_pct,
      fighter1_ko_pct: p.fighter1_ko_pct, fighter1_sub_pct: p.fighter1_sub_pct, fighter1_dec_pct: p.fighter1_dec_pct,
      fighter2_ko_pct: p.fighter2_ko_pct, fighter2_sub_pct: p.fighter2_sub_pct, fighter2_dec_pct: p.fighter2_dec_pct,
      predicted_winner_id: f1Wins ? f.fighter1_id : f.fighter2_id,
      predicted_method: method, confidence: p.confidence,
      // only on late-replacement picks, so inserts keep working before the columns exist
      ...(rep ? { replacement_fighter_id: rep.fighterId, notice_days: p.notice.days_used, notice_source: rep.source } : {}),
    };
    const pick = `${f1Wins ? row.fighter1_name : row.fighter2_name} ${Math.max(p.fighter1_win_pct, p.fighter2_win_pct).toFixed(1)}% by ${method}, ${p.confidence}, ${rounds} rds`
      + (rep ? ` [late replacement: ${nameOf[rep.fighterId]}, ${p.notice.days_used} days' notice (${rep.source})]` : '');
    if (DRY) { console.log(`  [dry] ${label}: ${pick}`); out.logged++; continue; }
    const { error } = await supabase.from('prediction_log').insert(row);
    if (error && error.code === '23505') { console.log(`  skip ${label}: already logged`); out.skipped++; continue; }
    if (error) { console.log(`  ERROR ${label}: ${error.message}${NOTICE_COLS.some(c => (error.message || '').includes(c)) ? ' (run migration 2026-12-18-late-replacements.sql)' : ''}`); out.errors++; continue; }
    loggedPairs.add(pairKey(f.fighter1_id, f.fighter2_id));
    console.log(`  logged ${label}: ${pick}`);
    out.logged++;
  }
  return out;
}

async function main() {
  let events;
  if (UPCOMING) {
    events = await selectEvents(cols => supabase.from('events').select(cols).gte('date', todayEt()).order('date'));
  } else {
    const data = await selectEvents(cols => supabase.from('events').select(cols).in('id', EVENT_IDS));
    const missing = EVENT_IDS.filter(id => !data.some(e => e.id === id));
    if (missing.length) throw new Error(`event(s) not found: ${missing.join(', ')}`);
    events = data.sort((a, b) => a.date.localeCompare(b.date));
  }
  const total = { logged: 0, skipped: 0, voided: 0, errors: 0 };
  for (const ev of events) {
    const r = await logEvent(ev);
    for (const k of Object.keys(total)) total[k] += r[k];
  }
  console.log(`\nDone${DRY ? ' (dry run)' : ''}: ${total.logged} logged, ${total.skipped} skipped, ${total.voided} voided, ${total.errors} errors`);
  if (total.errors) process.exitCode = 1;
}

main().catch(e => { console.error('Fatal:', e.message); process.exit(1); });
