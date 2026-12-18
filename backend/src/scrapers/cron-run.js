/**
 * cron-run.js — entry point of the Railway cron services (Dockerfile.cron).
 *
 *   weekly    -> weekly-update.js             (ufcdb-weekly, Mon + Thu)
 *   upcoming  -> upcoming-cards.js --apply    (ufcdb-upcoming, daily)
 *   upcoming-fightweek -> upcoming-cards.js --apply --fight-week
 *                (ufcdb-upcoming-fightweek, every 3 h Thu-Sat UTC except 12:00, when the
 *                daily job runs; two syncs of one card at once could double-insert bouts).
 *                Posts to Discord only when something happened: a failure, a "!"
 *                warning, or a pick logged / voided. Same summary as upcoming.
 *
 * Streams the job's one-line-per-step output. Both jobs write their full child
 * output to a log in the OS temp dir, which is gone once the container exits, so
 * on a failure the tail of that log is printed here and lands in the Railway logs.
 * A job that runs past its time limit is killed and counts as failed.
 *
 * Discord (DISCORD_WEBHOOK_URL; skipped with a note when unset), one message per run:
 *   red     the job exited non-zero, timed out or crashed (namesake / VARIANT /
 *           SUSPECT stop, failed apply, validate.js issues, ...): its ✗ lines and
 *           the last lines of output
 *   red     upcoming only: a card dated within MISSING_CARD_DAYS (ET) has no
 *           logged picks — counts as a failure
 *   orange  succeeded with a warning ("! " lines: ufcstats listing failed ->
 *           Wikipedia fallback; card fighters still without a sherdog_id).
 *           Warnings are also listed on a red message.
 *   green   summary: weekly = events added, picks graded, validate, track record
 *           (toss-up rule from routes/trackRecord.js; late-replacement picks' record
 *           on its own line once any is graded); upcoming = per card picks logged /
 *           voided, plus one line per late-replacement pick
 * Exits 1 on any red.
 *
 * Flags: --no-notify   print the message instead of posting it
 *
 * Run: node -r dotenv/config src/scrapers/cron-run.js weekly|upcoming [--no-notify]
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const supabase = require('../db/client');
const { TOSSUP_PCT } = require('../routes/trackRecord');

const JOBS = {
  weekly: { args: ['src/scrapers/weekly-update.js'], limitMin: 180 },
  upcoming: { args: ['src/scrapers/upcoming-cards.js', '--apply'], limitMin: 60 },
  'upcoming-fightweek': { args: ['src/scrapers/upcoming-cards.js', '--apply', '--fight-week'], limitMin: 45, quiet: true },
};
const LOG_TAIL_LINES = 300;
const MISSING_CARD_DAYS = 7;
const DISCORD_MAX = 1900; // Discord's limit is 2000 characters per message
const BACKEND = path.resolve(__dirname, '../..');
const NO_NOTIFY = process.argv.includes('--no-notify');

const name = process.argv[2];
const job = JOBS[name];
if (!job) { console.error(`Usage: cron-run.js ${Object.keys(JOBS).join('|')} [--no-notify]`); process.exit(1); }

const etDate = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function notify(content) {
  content = clip(content, DISCORD_MAX);
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (NO_NOTIFY || !url) { console.log(`\n── Discord message (${NO_NOTIFY ? '--no-notify' : 'DISCORD_WEBHOOK_URL not set'}) ──\n${content}`); return; }
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(15000),
    });
    console.log(`Discord: ${res.ok ? 'sent' : `HTTP ${res.status} ${clip(await res.text(), 200)}`}`);
  } catch (e) { console.log(`Discord: send failed (${e.message})`); }
}

// ── summaries ───────────────────────────────────────────────────────────────
async function trackRecord() {
  const rows = [];
  let cols = 'predicted_win_pct, correct, replacement_fighter_id';
  for (let page = 0; ; page++) {
    let { data, error } = await supabase.from('prediction_log').select(cols)
      .eq('outcome', 'graded').range(page * 1000, (page + 1) * 1000 - 1);
    if (error && error.code === '42703' && cols.includes('replacement')) { cols = 'predicted_win_pct, correct'; page--; continue; } // before the 2026-12-18 migration
    if (error) return `track record unavailable (${error.message})`;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const line = (rs, label) => {
    const scored = rs.filter(r => r.predicted_win_pct >= TOSSUP_PCT);
    const won = scored.filter(r => r.correct).length;
    return `${label} ${won}–${scored.length - won} (+${rs.length - scored.length} toss-ups)`;
  };
  const late = rows.filter(r => r.replacement_fighter_id);
  return [line(rows, 'track record'), ...(late.length ? [line(late, 'late-replacement picks')] : [])].join('\n');
}

async function weeklySummary(lines) {
  // event names contain colons ("UFC Fight Night: X vs. Y: 14/14 bouts — ..."), so anchor on the bout count
  const added = lines.map(l => l.match(/^✓ apply\s+(\d{4}-\d{2}-\d{2})\s+(.+?): \d+\/\d+ bouts/)).filter(Boolean).map(m => `${m[1].slice(5)} ${m[2]}`);
  const grade = lines.find(l => /grade-predictions\.js/.test(l));
  const validate = lines.find(l => /^\S validate\.js/.test(l));
  const parts = [added.length ? `${added.length} event${added.length > 1 ? 's' : ''} added: ${added.join(', ')}` : 'no new events'];
  if (grade) parts.push(grade.replace(/^\S grade-predictions\.js\s+/, ''));
  if (validate) parts.push(`validate: ${validate.replace(/^\S validate\.js\s+/, '')}`);
  parts.push(await trackRecord());
  return parts.join('\n');
}

function upcomingSummary(lines) {
  const cards = [];
  for (const l of lines) {
    const head = l.match(/^■ (\d{4}-\d{2}-\d{2}) (.+?) \[/);
    if (head) { cards.push({ date: head[1], name: head[2], picks: null, bad: false, late: [] }); continue; }
    const card = cards[cards.length - 1];
    if (!card) continue;
    const p = l.match(/predictions: (\d+) logged, (\d+) already logged\/skipped, (\d+) voided/);
    if (p) card.picks = { logged: +p[1], kept: +p[2], voided: +p[3] };
    if (/^\s*✗/.test(l)) card.bad = true;
    const lr = l.match(/^\s*late replacement pick: bo\s*\d+ (.+)$/);
    if (lr) card.late.push(lr[1]);
  }
  if (!cards.length) return 'no cards in the window';
  const tot = cards.reduce((t, c) => t + (c.picks ? c.picks.logged : 0), 0);
  const voided = cards.reduce((t, c) => t + (c.picks ? c.picks.voided : 0), 0);
  return [`${cards.length} card${cards.length > 1 ? 's' : ''} synced · ${tot} picks logged · ${voided} voided`,
    ...cards.flatMap(c => [`• ${c.date.slice(5)} ${c.name}: ${c.bad ? 'NOT synced' : c.picks ? `${c.picks.logged} new, ${c.picks.kept} locked${c.picks.voided ? `, ${c.picks.voided} voided` : ''}` : 'synced, picks not logged'}`,
      ...c.late.map(x => `   ↳ late replacement: ${x}`)])].join('\n');
}

// Cards in the DB dated (today, today + MISSING_CARD_DAYS] in ET with no logged pick.
async function missingCards() {
  const today = etDate(Date.now()), until = etDate(Date.now() + MISSING_CARD_DAYS * 86400000);
  const { data: events, error } = await supabase.from('events').select('id, name, date').gt('date', today).lte('date', until).order('date');
  if (error) return [`cannot check for missing cards: ${error.message}`];
  const missing = [];
  for (const ev of events) {
    const { count, error: e } = await supabase.from('prediction_log').select('id', { count: 'exact', head: true }).eq('event_id', ev.id);
    if (e) missing.push(`${ev.date} ${ev.name}: cannot count picks (${e.message})`);
    else if (!count) missing.push(`${ev.date} ${ev.name}: no picks logged`);
  }
  return missing;
}

// ── run ─────────────────────────────────────────────────────────────────────
async function finish(code, timedOut, spawnError, out) {
  const status = spawnError ? `could not start: ${spawnError}` : timedOut ? `killed after ${job.limitMin} min` : `exit ${code}`;
  let ok = !spawnError && !timedOut && code === 0;
  const lines = out.split('\n');
  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'numeric', day: 'numeric' });

  if (!ok) {
    const m = out.match(/full log: (.+)/);
    const logFile = m && m[1].trim();
    if (logFile && fs.existsSync(logFile)) {
      const logLines = fs.readFileSync(logFile, 'utf8').split('\n');
      console.log(`\n── last ${Math.min(LOG_TAIL_LINES, logLines.length)} lines of ${logFile} ──`);
      console.log(logLines.slice(-LOG_TAIL_LINES).join('\n'));
    }
  }

  const problems = [];
  if (name === 'upcoming' && !spawnError && !timedOut) problems.push(...await missingCards());
  if (problems.length) ok = false;

  const warn = lines.filter(l => /^! /.test(l)).map(l => l.slice(2));
  if (!ok) {
    const bad = lines.filter(l => /^\s*✗/.test(l)).map(l => l.trim());
    const tail = lines.filter(l => l.trim() && !/^full log:/.test(l)).slice(-12).join('\n');
    const body = [
      `🔴 **ufcdb ${name} FAILED** — ${day} (${status})`,
      ...problems.map(p => `⚠️ missing card — ${p}`),
      ...warn.map(w => `⚠️ ${w}`),
      bad.length ? '```\n' + clip(bad.join('\n'), 700) + '\n```' : '',
      tail ? 'last output:\n```\n' + clip(tail, 700) + '\n```' : '',
      `full log: Railway → ufcdb-${name} → logs`,
    ];
    await notify(body.filter(Boolean).join('\n'));
  } else if (job.quiet && !warn.length && !lines.some(l => /predictions: (?:[1-9]\d* logged|\d+ logged, \d+ already logged\/skipped, [1-9])/.test(l))) {
    console.log('quiet run: nothing logged or voided, no warnings — no Discord post');
  } else {
    const summary = name === 'weekly' ? await weeklySummary(lines) : upcomingSummary(lines);
    await notify([`${warn.length ? '🟠' : '🟢'} **ufcdb ${name}** — ${day}`, ...warn.map(w => `⚠️ ${w}`), summary].join('\n'));
  }
  console.log(`\ncron-run ${name}: ${ok ? 'OK' : 'FAILED'} (${status}${problems.length ? `; ${problems.length} missing card(s)` : ''})`);
  process.exitCode = ok ? 0 : 1;
}

console.log(`cron-run ${name} — ${new Date().toISOString()}`);
let out = '';
let timedOut = false;
let done = false;
const child = spawn('node', ['-r', 'dotenv/config', ...job.args], { cwd: BACKEND });
child.stdout.on('data', d => { out += d; process.stdout.write(d); });
child.stderr.on('data', d => { out += d; process.stdout.write(d); });
const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, job.limitMin * 60000);
const end = (code, err) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  finish(code, timedOut, err, out).catch(async e => {
    console.log(`cron-run: summary failed (${e.message})`);
    await notify(`🔴 **ufcdb ${name}** — runner error after the job (${e.message}); check the Railway logs`);
    process.exitCode = 1;
  });
};
child.on('error', e => end(null, e.message));
child.on('close', code => end(code, null));
