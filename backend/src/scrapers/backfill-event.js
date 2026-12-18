/**
 * backfill-event.js — one-shot post-event backfill for a single UFC event,
 * targeted by ufcstats event id (never by name substring).
 *
 * Generalizes the manual sequence used for UFC Fight Night: Du Plessis vs.
 * Usman (2026-07-18), where the DB held a stale pre-imported booking:
 *   1. Event row: create it, or sync ufc_id/name (slug is NEVER changed on an
 *      existing row — EventPage resolves by slug via .single(); on create the
 *      slug is uniqueness-checked and the run aborts on collision).
 *   2. Diff the ufcstats card against DB fights: MATCHED / VARIANT (spelling,
 *      e.g. Tommy vs Thomas Petersen — one fighter exact + partner surname
 *      match) / STALE (cancelled or opponent replaced) / MISSING.
 *   3. DELETE stale rows. Guard: every stale row must have result NULL or
 *      'upcoming', no winner_id, no rounds_data — otherwise the whole run
 *      aborts before any write.
 *   4. CREATE missing fighter rows, gated by a near-match search (exact name,
 *      surname-only, initials-vs-full, first-name spelling lev<=2). An exact
 *      full-name hit ABORTS for manual review (namesakes are real: two Bruno
 *      Silvas). ufcstats "Record:" is the PRO record -> pro_*; UFC W/L stay 0.
 *   5. INSERT missing bouts as result='upcoming' (card_position null) and
 *      re-sequence bout_order of kept rows to the ufcstats page order (0 =
 *      main event). VARIANT-matched fighters get ufc_id backfilled when null
 *      so the results scraper can match them.
 *   6. Spawn ufcstats-fight-stats.js --write-results --ufc-id <id> (results,
 *      rounds_data, orientation-A swaps — winner becomes fighter1 atomically).
 *   7. Spawn fix-bout-order.js --event "<exact DB name>" for card_position,
 *      then report any row Wikipedia missed (manual follow-up).
 *   8. Set events.is_complete=true once every fight has a result.
 *
 * Deliberately NOT run here (defer until a batch of events is done):
 * fix-fighter-records.js, computeCareerStats.js, computeRatings.js,
 * validate.js, sherdog-pro-records.js.
 *
 * Flags:
 *   --ufc-id ID     (required) ufcstats event id, e.g. 681d07e328798ec0
 *   --apply         execute; default is dry-run (prints full plan, writes nothing)
 *   --title "0,3"   bout_order values (final card order) to flag is_title_fight
 *                   (the dry run also prints which bouts ufcstats marks as UFC title,
 *                   interim title, or tournament-final bouts)
 *   --new-fighter ID  ufcstats fighter id(s), comma-separated, to CREATE as a new
 *                   fighter even though a DB row with the same full name carries a
 *                   different ufc_id (a verified namesake, e.g. the two Anthony
 *                   Romeros). The new row gets the next free slug (name-2, name-3).
 *                   Without it that case still aborts for manual review.
 *   --summary-json PATH  write a machine-readable plan/outcome to PATH on exit
 *                   (used by weekly-update.js to decide whether a dry run is clean)
 *   --interim "1"   bout_order values to flag is_interim_title (and is_title_fight)
 *   --skip-results  stop after phase 5 (no results scraper, no bout-order fix)
 *   --delay MS      per-request delay for ufcstats fetches (default 1200)
 *   --upcoming      sync a SCHEDULED card (upcoming-cards.js): the event is read from
 *                   the ufcstats upcoming listing; kept rows get weight class, title
 *                   flags and time_format synced to the source (5 rounds for bo0 and
 *                   title bouts, else 3, unless --wiki-rounds says otherwise); a kept row that already carries a result
 *                   aborts; phases 6 and 8 are skipped (no results, no is_complete),
 *                   phase 7 (fix-bout-order.js for card_position) still runs.
 *   --wiki-rounds PATH  with --upcoming: JSON { url, sentences: [{ rounds, text }] } from
 *                   wiki-rounds.parseWikiRounds (written by upcoming-cards.js). A bout whose
 *                   two surnames appear in a sentence naming 3 or 5 rounds gets that
 *                   time_format; the rest keep the guess.
 *   --source-json PATH  with --upcoming: read the event + card from this file instead of
 *                   ufcstats (the Wikipedia fallback in upcoming-cards.js). Fighters
 *                   carry no ufcstats id, so they resolve by unique exact name (or a
 *                   VARIANT inside a kept bout); a fighter not in the DB aborts — a
 *                   debutant is never created from Wikipedia. --ufc-id is not used.
 *
 * Run:  node -r dotenv/config src/scrapers/backfill-event.js --ufc-id <id>
 */
require('dotenv').config();
const { chromium } = require('playwright-core');
const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');
const path = require('path');
const { spawnSync } = require('child_process');
const supabase = require('../db/client');

const UFCID  = (() => { const i = process.argv.indexOf('--ufc-id'); return i > -1 ? process.argv[i + 1] : null; })();
const APPLY  = process.argv.includes('--apply');
const SKIP_RESULTS = process.argv.includes('--skip-results');
const DELAY  = (() => { const i = process.argv.indexOf('--delay'); return i > -1 ? parseInt(process.argv[i + 1]) : 1200; })();
const NEW_FIGHTERS = (() => {
  const i = process.argv.indexOf('--new-fighter');
  return i > -1 ? process.argv[i + 1].split(',').map(s => s.trim()).filter(Boolean) : [];
})();
const SUMMARY_PATH = (() => { const i = process.argv.indexOf('--summary-json'); return i > -1 ? process.argv[i + 1] : null; })();
const TITLE_BOS = (() => {
  const i = process.argv.indexOf('--title');
  return i > -1 ? process.argv[i + 1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !Number.isNaN(n)) : [];
})();
const INTERIM_BOS = (() => {
  const i = process.argv.indexOf('--interim');
  return i > -1 ? process.argv[i + 1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !Number.isNaN(n)) : [];
})();
const UPCOMING = process.argv.includes('--upcoming');
const SOURCE_JSON = (() => { const i = process.argv.indexOf('--source-json'); return i > -1 ? process.argv[i + 1] : null; })();
const isTitleBo = i => TITLE_BOS.includes(i) || INTERIM_BOS.includes(i);
// ufcstats does not list scheduled rounds. With --wiki-rounds, a bout Wikipedia's
// prose names as three- or five-round takes that count; every other bout falls back to
// the guess: 5 for the main event and title bouts, else 3.
const WIKI_ROUNDS_PATH = (() => { const i = process.argv.indexOf('--wiki-rounds'); return i > -1 ? process.argv[i + 1] : null; })();
const WIKI_ROUNDS = new Map();   // bout index -> 3 | 5, filled once the card is read
const guessRounds = i => (i === 0 || isTitleBo(i) ? 5 : 3);
const fmtRounds = n => (n === 5 ? '5 Rnd (5-5-5-5-5)' : '3 Rnd (5-5-5)');
const timeFormatFor = i => fmtRounds(WIKI_ROUNDS.has(i) ? WIKI_ROUNDS.get(i) : guessRounds(i));

if (SOURCE_JSON ? (!UPCOMING || UFCID) : (!UFCID || !/^[0-9a-f]{16}$/.test(UFCID)) || NEW_FIGHTERS.some(id => !/^[0-9a-f]{16}$/.test(id))) {
  console.error('Usage: backfill-event.js --ufc-id <16-hex ufcstats event id> [--apply] [--new-fighter <16-hex fighter id>,...]');
  console.error('   or: backfill-event.js --upcoming --source-json <card.json> [--apply]');
  process.exit(1);
}

// Plan/outcome for --summary-json. Filled in as phases run and written on any exit,
// including the process.exit(1) aborts, so a caller always learns why a run stopped.
const summary = {
  ufcId: UFCID, apply: APPLY, ok: false, abort: null,
  event: null, sourceCount: null, finalCount: null, titleBouts: [],
  matched: 0, variants: [], stale: [], creates: [], ufcIdBackfills: [],
  conflicts: [], nullCardPosition: [], unresolved: [], isComplete: false,
};
const _consoleError = console.error;
console.error = (...a) => {
  const msg = a.join(' ');
  if (/ABORT/.test(msg) && !summary.abort) summary.abort = msg.replace(/^\s*ABORT:\s*/, '').trim();
  _consoleError(...a);
};
process.on('exit', code => {
  if (!SUMMARY_PATH) return;
  summary.exitCode = code;
  if (code !== 0 && !summary.abort) summary.abort = `exited ${code}`;
  try { require('fs').writeFileSync(SUMMARY_PATH, JSON.stringify(summary, null, 2)); } catch (_) { /* best effort */ }
});

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const BASE = 'https://www.ufcstats.com';
const BACKEND = path.resolve(__dirname, '../..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── name helpers ────────────────────────────────────────────────────────────
function norm(s) {
  return (s || '').toLowerCase().replace(/[łŁ]/g, 'l')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}
const slugify = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function lev(a, b) {
  const m = []; for (let i = 0; i <= b.length; i++) m[i] = [i];
  for (let j = 0; j <= a.length; j++) m[0][j] = j;
  for (let i = 1; i <= b.length; i++) for (let j = 1; j <= a.length; j++)
    m[i][j] = b[i - 1] === a[j - 1] ? m[i - 1][j - 1] : Math.min(m[i - 1][j - 1] + 1, m[i][j - 1] + 1, m[i - 1][j] + 1);
  return m[b.length][a.length];
}

// ── gated HTTP (same path as ufcstats-fight-stats.js) ───────────────────────
let cookieJar = '';
async function solveGate() {
  console.log('  [gate] solving proof-of-work challenge via headless Chrome...');
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const ctx = await browser.newContext({ userAgent: UA });
    const page = await ctx.newPage();
    await page.goto(BASE + '/statistics/events/completed', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('a[href*="/event-details/"]', { timeout: 30000 });
    cookieJar = (await ctx.cookies(BASE)).map(c => c.name + '=' + c.value).join('; ');
    console.log('  [gate] solved');
  } finally { await browser.close(); }
}
const isChallenge = body => /Checking your browser/i.test(body) && body.length < 20000;
async function get(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { data, status } = await axios.get(url, {
        timeout: 25000, validateStatus: () => true,
        headers: { 'User-Agent': UA, Cookie: cookieJar },
      });
      const body = (data || '').toString();
      if (status === 200 && !isChallenge(body)) return body;
      if (isChallenge(body)) { await solveGate(); continue; }
      throw new Error('HTTP ' + status);
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(3000 * attempt);
    }
  }
  throw new Error(`ufcstats gate: still challenged after 3 attempts (${url})`);
}

// ── source parsing ──────────────────────────────────────────────────────────
const MONTHS = { January: '01', February: '02', March: '03', April: '04', May: '05', June: '06', July: '07', August: '08', September: '09', October: '10', November: '11', December: '12' };
const isoDate = t => {
  const m = (t || '').trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  return m ? `${m[3]}-${MONTHS[m[1]]}-${String(m[2]).padStart(2, '0')}` : null;
};

async function fetchListingEntry() {
  const $ = cheerio.load(await get(`${BASE}/statistics/events/${UPCOMING ? 'upcoming' : 'completed'}?page=all`));
  let hit = null;
  $('tr.b-statistics__table-row').each((_, tr) => {
    const a = $(tr).find('a.b-link[href*="/event-details/"]').first();
    if (!a.length) return;
    const id = (a.attr('href') || '').split('/').pop();
    if (id !== UFCID) return;
    hit = {
      id,
      name: a.text().replace(/\s+/g, ' ').trim(),
      date: isoDate($(tr).find('span.b-statistics__date').first().text().replace(/\s+/g, ' ').trim()),
      location: $(tr).find('td').eq(1).text().replace(/\s+/g, ' ').trim(),
    };
  });
  return hit;
}

async function fetchSourceCard() {
  const $ = cheerio.load(await get(`${BASE}/event-details/${UFCID}`));
  return $('tr[data-href*="/fight-details/"]').map((_, tr) => {
    const cols = $(tr).find('td');
    const fids = $(tr).find('a[href*="/fighter-details/"]').map((_, a) => ({
      ufcId: ($(a).attr('href') || '').split('/').pop(),
      name: $(a).text().trim(),
    })).get();
    const colP = i => $(cols[i]).find('p').map((_, x) => $(x).text().replace(/\s+/g, ' ').trim()).get();
    return {
      fightId: ($(tr).attr('data-href') || '').split('/').pop(),
      fighters: fids.slice(0, 2),
      title: $(tr).find('img[src*="/belt."]').length > 0,
      flags: $(cols[0]).find('.b-flag__text').map((_, x) => $(x).text().trim().toLowerCase()).get(),
      wc: (colP(6)[0] || '').trim(),
      methodRaw: (colP(7)[0] || '').trim(),
      round: parseInt((colP(8)[0] || '').trim(), 10) || null,
      time: (colP(9)[0] || '').trim() || null,
    };
  }).get().filter(r => r.fightId && r.fighters.length === 2);
}

function parseFighterPage(html) {
  const $ = cheerio.load(html);
  const recTxt = $('span.b-content__title-record').text().replace(/\s+/g, ' ').trim();
  const rec = (recTxt.match(/Record:\s*(\d+)-(\d+)-(\d+)(?:\s*\((\d+)\s*NC\))?/) || []);
  const nickname = $('p.b-content__Nickname').text().replace(/\s+/g, ' ').trim() || null;
  const info = {};
  $('li.b-list__box-list-item').each((_, li) => {
    const t = $(li).text().replace(/\s+/g, ' ').trim();
    const m = t.match(/^([^:]+):\s*(.*)$/);
    if (m) info[m[1].trim().toUpperCase()] = m[2].trim();
  });
  const hM = (info['HEIGHT'] || '').match(/(\d+)'\s*(\d+)/);
  const rM = (info['REACH'] || '').match(/(\d+)/);
  const wM = (info['WEIGHT'] || '').match(/(\d+)/);
  const dM = (info['DOB'] || '').match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  const MO = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
  return {
    nickname,
    height_inches: hM ? (+hM[1] * 12 + +hM[2]) : null,
    reach_inches: rM ? +rM[1] : null,
    weight_lbs: wM ? +wM[1] : null,
    stance: info['STANCE'] || null,
    date_of_birth: dM ? `${dM[3]}-${MO[dM[1].slice(0, 3)]}-${String(dM[2]).padStart(2, '0')}` : null,
    pro_w: rec[1] ? +rec[1] : null, pro_l: rec[2] ? +rec[2] : null,
    pro_d: rec[3] ? +rec[3] : null, pro_nc: rec[4] ? +rec[4] : 0,
    raw: { HEIGHT: info['HEIGHT'], REACH: info['REACH'], STANCE: info['STANCE'], DOB: info['DOB'], record: recTxt },
  };
}

// ── DB loading ──────────────────────────────────────────────────────────────
async function loadAll(table, cols) {
  const all = [];
  let page = 0;
  while (true) {
    const { data, error } = await supabase.from(table).select(cols).range(page * 1000, (page + 1) * 1000 - 1);
    if (error) throw new Error(`loadAll(${table}): ${error.message}`);
    if (!data?.length) break;
    all.push(...data);
    if (data.length < 1000) break;
    page++;
  }
  return all;
}

// ── child script runner ─────────────────────────────────────────────────────
function runChild(label, args) {
  console.log(`\n  >> node -r dotenv/config ${args.join(' ')}`);
  const res = spawnSync('node', ['-r', 'dotenv/config', ...args], { cwd: BACKEND, stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`  *** ${label} exited ${res.status} — stopping here; later phases not run.`);
    process.exit(1);
  }
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`backfill-event ${APPLY ? '*** APPLY ***' : '*** DRY RUN — plan only, nothing written ***'}`);
  console.log(SOURCE_JSON ? `source file: ${SOURCE_JSON}\n` : `target ufcstats id: ${UFCID}${UPCOMING ? ' (upcoming)' : ''}\n`);

  let src, card;
  if (SOURCE_JSON) {
    ({ card, ...src } = JSON.parse(require('fs').readFileSync(SOURCE_JSON, 'utf8')));
    console.log(`SOURCE EVENT: "${src.name}"  ${src.date}  [${src.location || '?'}]  (${src.source || 'file'})`);
  } else {
    await solveGate();
    src = await fetchListingEntry();
    if (!src) { console.error(`ABORT: ${UFCID} not found in the ufcstats ${UPCOMING ? 'upcoming' : 'completed'}-events listing.`); process.exit(1); }
    console.log(`SOURCE EVENT: "${src.name}"  ${src.date}  [${src.location}]`);
    await sleep(DELAY);
    card = await fetchSourceCard();
  }
  console.log(`SOURCE CARD : ${card.length} bouts\n`);
  if (!card.length) { console.error('ABORT: event page has no fight rows.'); process.exit(1); }
  summary.event = { name: src.name, date: src.date, location: src.location };
  summary.sourceCount = card.length;
  summary.cardPairs = card.map(r => r.fighters.map(f => f.name));
  // ufcstats puts the belt icon on TUF / Road to UFC tournament finals too, so a belt
  // only counts once the bout page title reads "UFC ... Title Bout" (no "Tournament").
  // Interim belts are reported separately: this script sets is_title_fight only.
  // The BMF belt counts as a title bout here (is_title_fight, 5 rounds) and is also
  // listed in bmfBouts. Champion flags never come from is_title_fight: rankings.js
  // sets them from the UFC.com rankings page, which has no BMF entry.
  summary.interimBouts = []; summary.tournamentBouts = []; summary.bmfBouts = [];
  for (let i = 0; i < card.length; i++) {
    if (!card[i].title) continue;
    await sleep(DELAY);
    const $f = cheerio.load(await get(`${BASE}/fight-details/${card[i].fightId}`));
    const label = $f('.b-fight-details__fight-title').first().text().replace(/\s+/g, ' ').trim();
    const kind = /tournament/i.test(label) || !/^UFC\b.*Title Bout$/i.test(label) ? 'tournament'
      : /interim/i.test(label) ? 'interim' : /\bBMF\b/i.test(label) ? 'bmf' : 'title';
    console.log(`  belt on bo${i}: "${label}" -> ${kind === 'bmf' ? 'title (BMF: 5 rounds, not a division belt)' : kind}`);
    if (kind === 'bmf') summary.bmfBouts.push(i);
    (kind === 'title' || kind === 'bmf' ? summary.titleBouts : kind === 'interim' ? summary.interimBouts : summary.tournamentBouts).push(i);
  }
  // Upcoming cards follow the source. Without --title / --interim, plan with the bouts
  // ufcstats marks, which is what upcoming-cards.js passes to the apply run; otherwise
  // the dry run shows title bouts losing their flag.
  if (UPCOMING && !process.argv.includes('--title')) TITLE_BOS.push(...summary.titleBouts);
  if (UPCOMING && !process.argv.includes('--interim')) INTERIM_BOS.push(...summary.interimBouts);
  // Scheduled rounds from Wikipedia (upcoming-cards.js writes the file; see wiki-rounds.js).
  summary.wikiRounds = [];
  if (UPCOMING && WIKI_ROUNDS_PATH) {
    const { sentences = [], url = '' } = JSON.parse(require('fs').readFileSync(WIKI_ROUNDS_PATH, 'utf8'));
    const { byBout, notes } = require('./wiki-rounds').matchWikiRounds(card, sentences);
    for (const [i, n] of [...byBout].sort((a, b) => a[0] - b[0])) {
      WIKI_ROUNDS.set(i, n);
      const guess = guessRounds(i);
      summary.wikiRounds.push(`bo${i} ${n} rounds (Wikipedia${n !== guess ? `; guess was ${guess}` : ''})`);
    }
    notes.forEach(n => summary.wikiRounds.push(`! ${n}`));
    console.log(`  Wikipedia rounds (${url || WIKI_ROUNDS_PATH}): ${summary.wikiRounds.join(' | ') || 'none stated — guess for every bout'}`);
  }
  const unusedNew = NEW_FIGHTERS.filter(id => !card.some(r => r.fighters.some(f => f.ufcId === id)));
  if (unusedNew.length) { console.error(`ABORT: --new-fighter id(s) not on this card: ${unusedNew.join(', ')}`); process.exit(1); }

  const events = await loadAll('events', 'id, ufc_id, name, slug, date, is_complete');
  const fighters = await loadAll('fighters', 'id, ufc_id, first_name, last_name, nickname, slug, wins, losses, draws, no_contests, career_wins, career_losses, pro_wins, pro_losses, status, date_of_birth');
  const { data: wcs } = await supabase.from('weight_classes').select('id, name');
  const wcByNorm = {}; (wcs || []).forEach(w => { wcByNorm[norm(w.name)] = w; });
  const fighterById = Object.fromEntries(fighters.map(f => [f.id, f]));
  const fighterByUfcId = {}; fighters.forEach(f => { if (f.ufc_id) fighterByUfcId[f.ufc_id] = f; });
  // Two different failure modes, kept distinct in the review output: a null id is a
  // name-only participant (the bout is booked, the fighter row does not exist yet); a
  // non-null id with no row is a dangling FK. Neither may print as a bare "null".
  const fname = id => {
    if (!id) return '*** NO FIGHTER ROW ***';
    const f = fighterById[id];
    return f ? `${f.first_name} ${f.last_name}` : `*** DANGLING ${id.slice(0, 8)} ***`;
  };

  // ── phase 1: event row ────────────────────────────────────────────────────
  console.log('━━━━ PHASE 1 — EVENT ROW ━━━━');
  let eventRow = (UFCID && events.find(e => e.ufc_id === UFCID)) || null;
  let eventByDate = null;
  if (!eventRow) {
    const sameDate = events.filter(e => e.date === src.date);
    if (sameDate.length > 1) {
      console.error(`ABORT: no event has ufc_id ${UFCID}, and ${sameDate.length} events share date ${src.date} — resolve by hand.`);
      sameDate.forEach(e => console.error(`   ${e.id}  ${e.name}  ufc_id=${e.ufc_id}`));
      process.exit(1);
    }
    eventByDate = sameDate[0] || null;
  }
  const eventPlan = { updates: {}, create: null };
  if (eventRow) {
    console.log(`  found by ufc_id: ${eventRow.id}  "${eventRow.name}"  slug=${eventRow.slug}  (${eventRow.date})`);
    if (eventRow.name !== src.name) { eventPlan.updates.name = src.name; console.log(`  name differs -> UPDATE name to "${src.name}" (display-only; slug untouched)`); }
  } else if (eventByDate) {
    eventRow = eventByDate;
    console.log(`  found by date: ${eventRow.id}  "${eventRow.name}"  ufc_id=${eventRow.ufc_id}`);
    if (UFCID && eventRow.ufc_id && eventRow.ufc_id !== UFCID) {
      console.error(`ABORT: date-matched event carries a DIFFERENT ufc_id (${eventRow.ufc_id}) — resolve by hand.`);
      process.exit(1);
    }
    if (UFCID && eventRow.ufc_id !== UFCID) {
      eventPlan.updates.ufc_id = UFCID;
      console.log(`  -> UPDATE ufc_id to ${UFCID}`);
    }
    if (eventRow.name !== src.name) { eventPlan.updates.name = src.name; console.log(`  name differs -> UPDATE name to "${src.name}" (slug untouched)`); }
  } else {
    const [city, state, country] = src.location.split(',').map(s => s.trim());
    const slug = slugify(src.name);
    const holder = events.find(e => e.slug === slug);
    if (holder) {
      console.error(`ABORT: proposed slug "${slug}" already held by ${holder.id} (${holder.name}) — resolve by hand.`);
      process.exit(1);
    }
    eventPlan.create = {
      id: crypto.randomUUID(), promotion_id: null, ufc_id: UFCID, name: src.name, slug,
      event_number: null, event_type: 'numbered', date: src.date, venue: null,
      city: city || null, state: state || null, country: country || null,
      attendance: null, ppv_buys: null, is_complete: false, main_event: null,
    };
    console.log(`  no event row -> CREATE ${eventPlan.create.id}  slug=${slug} (verified unique)  ${src.date}  ${src.location}`);
  }
  const EVENT_DB_ID = eventRow ? eventRow.id : eventPlan.create.id;

  // ── phase 2: diff ─────────────────────────────────────────────────────────
  console.log('\n━━━━ PHASE 2 — CARD DIFF ━━━━');
  const { data: dbFights } = eventRow
    ? await supabase.from('fights')
        .select('id, fighter1_id, fighter2_id, result, winner_id, method, round, time, bout_order, card_position, rounds_data, is_title_fight, is_interim_title, weight_class_id, time_format, judge1_score, judge2_score, judge3_score')
        .eq('event_id', EVENT_DB_ID).order('bout_order')
    : { data: [] };
  console.log(`  DB fights on event: ${dbFights.length}`);

  // score a source fighter against a DB fighter id
  const scoreFighter = (srcF, dbId) => {
    const dbF = fighterById[dbId];
    if (!dbF) return 0;
    if (dbF.ufc_id && dbF.ufc_id === srcF.ufcId) return 2;
    const sN = norm(srcF.name), dN = norm(`${dbF.first_name} ${dbF.last_name}`);
    if (sN === dN) return 2;
    const [sFirst, sLast] = [norm(srcF.name.split(' ')[0]), norm(srcF.name.split(' ').slice(1).join(' '))];
    const dFirst = norm(dbF.first_name || ''), dLast = norm(dbF.last_name || '');
    if (sLast && sLast === dLast) {
      if (lev(sFirst, dFirst) <= 2) return 1;                       // Tommy/Thomas, Damien/Damian
      if ((sFirst.length <= 3 || dFirst.length <= 3) && sFirst[0] === dFirst[0]) return 1; // RJ vs Robert
    }
    return 0;
  };

  const matchedDb = new Set();
  const pairing = []; // { row, pageIdx, dbf, kind }
  // pass 1: exact pairs (both fighters score 2)
  for (let i = 0; i < card.length; i++) {
    const row = card[i];
    const hit = dbFights.find(f => !matchedDb.has(f.id) &&
      ((scoreFighter(row.fighters[0], f.fighter1_id) === 2 && scoreFighter(row.fighters[1], f.fighter2_id) === 2) ||
       (scoreFighter(row.fighters[0], f.fighter2_id) === 2 && scoreFighter(row.fighters[1], f.fighter1_id) === 2)));
    if (hit) { matchedDb.add(hit.id); pairing.push({ row, pageIdx: i, dbf: hit, kind: 'MATCHED' }); }
    else pairing.push({ row, pageIdx: i, dbf: null, kind: null });
  }
  // pass 2: variant pairs (one exact + partner surname/spelling >= 1; total >= 3)
  for (const p of pairing.filter(x => !x.dbf)) {
    const row = p.row;
    let best = null;
    for (const f of dbFights) {
      if (matchedDb.has(f.id)) continue;
      const s1 = scoreFighter(row.fighters[0], f.fighter1_id) + scoreFighter(row.fighters[1], f.fighter2_id);
      const s2 = scoreFighter(row.fighters[0], f.fighter2_id) + scoreFighter(row.fighters[1], f.fighter1_id);
      const s = Math.max(s1, s2);
      const hasExact = [f.fighter1_id, f.fighter2_id].some(id =>
        scoreFighter(row.fighters[0], id) === 2 || scoreFighter(row.fighters[1], id) === 2);
      if (s >= 3 && hasExact && (!best || s > best.s)) best = { f, s };
    }
    if (best) { matchedDb.add(best.f.id); p.dbf = best.f; p.kind = 'VARIANT'; }
  }
  for (const p of pairing) if (!p.dbf) p.kind = 'MISSING';
  const stale = dbFights.filter(f => !matchedDb.has(f.id));

  console.log('\n  page | kind    | source bout');
  for (const p of pairing) {
    const extra = p.dbf ? `  -> DB ${p.dbf.id.slice(0, 8)} (${fname(p.dbf.fighter1_id)} vs ${fname(p.dbf.fighter2_id)}, bo=${p.dbf.bout_order})` : '';
    console.log(`   ${String(p.pageIdx).padStart(2)}  | ${p.kind.padEnd(7)} | ${p.row.fighters[0].name} vs ${p.row.fighters[1].name}${extra}`);
  }
  console.log(`\n  STALE DB rows (${stale.length}):`);
  for (const f of stale) {
    const reasons = [];
    for (const [id, otherId] of [[f.fighter1_id, f.fighter2_id], [f.fighter2_id, f.fighter1_id]]) {
      const onCard = card.find(r => r.fighters.some(sf => scoreFighter(sf, id) === 2));
      if (onCard) {
        const real = onCard.fighters.find(sf => scoreFighter(sf, id) !== 2);
        reasons.push(`${fname(id)} IS on the card vs ${real.name} (replaced ${fname(otherId)})`);
      }
    }
    console.log(`    ${f.id.slice(0, 8)}  bo=${f.bout_order}  ${fname(f.fighter1_id)} vs ${fname(f.fighter2_id)}  [${reasons.length ? reasons.join('; ') : 'neither fighter on card — cancelled'}]`);
  }
  summary.matched = pairing.filter(p => p.kind === 'MATCHED').length;
  summary.variants = pairing.filter(p => p.kind === 'VARIANT').map(p =>
    `${p.row.fighters[0].name} vs ${p.row.fighters[1].name} -> DB ${fname(p.dbf.fighter1_id)} vs ${fname(p.dbf.fighter2_id)}`);
  summary.stale = stale.map(f => `bo${f.bout_order} ${fname(f.fighter1_id)} vs ${fname(f.fighter2_id)}`);
  console.log(`\n  summary: matched=${pairing.filter(p => p.kind === 'MATCHED').length}  variant=${pairing.filter(p => p.kind === 'VARIANT').length}  missing=${pairing.filter(p => p.kind === 'MISSING').length}  stale=${stale.length}`);

  // ── phase 3 plan: delete guard ────────────────────────────────────────────
  console.log('\n━━━━ PHASE 3 — STALE DELETES ━━━━');
  let deleteBlocked = false;
  for (const f of stale) {
    const bad = [];
    if (f.result && f.result !== 'upcoming') bad.push(`result="${f.result}"`);
    if (f.winner_id) bad.push('winner_id set');
    if (f.rounds_data) bad.push('rounds_data set');
    // A bout with a name-only participant scores 0 in scoreFighter (fighterById[null]
    // is undefined), so it can never pair in either matching pass and always lands
    // here -- even when it IS on the source card. The other three conditions do not
    // catch it: an upcoming placeholder has no result, no winner_id and no
    // rounds_data, so without this the guard reads it as safe and the row, its odds,
    // its bout_order/card_position and its id are all destroyed. Never delete these;
    // stop and let a human decide.
    if (!f.fighter1_id || !f.fighter2_id) bad.push('null participant — unmatchable by id, never auto-deletable');
    console.log(`  DELETE ${f.id}  ${fname(f.fighter1_id)} vs ${fname(f.fighter2_id)}  result=${JSON.stringify(f.result)} winner=${JSON.stringify(f.winner_id)}  ${bad.length ? '*** HAS REAL DATA: ' + bad.join(', ') + ' ***' : 'safe'}`);
    if (bad.length) deleteBlocked = true;
  }
  if (!stale.length) console.log('  none');
  if (deleteBlocked) { console.error('\nABORT: a stale row carries real result data — nothing written.'); process.exit(1); }
  if (UPCOMING) {
    const decided = pairing.filter(p => p.dbf && ((p.dbf.result && p.dbf.result !== 'upcoming') || p.dbf.winner_id));
    if (decided.length) {
      decided.forEach(p => console.log(`  *** kept bo${p.pageIdx} ${fname(p.dbf.fighter1_id)} vs ${fname(p.dbf.fighter2_id)} already has result=${p.dbf.result} ***`));
      console.error('\nABORT: --upcoming on a card whose bouts already carry results — nothing written.');
      process.exit(1);
    }
  }

  // ── phase 4 plan: fighter resolution / creation ───────────────────────────
  console.log('\n━━━━ PHASE 4 — FIGHTER RESOLUTION ━━━━');
  const resolvedId = {};       // source name -> db fighter id
  const ufcIdBackfill = [];    // { dbId, ufcId } for variant matches with null ufc_id
  const toCreate = [];         // source fighter objects needing new rows
  let createBlocked = false;

  for (const p of pairing) {
    for (const sf of p.row.fighters) {
      if (resolvedId[sf.name] !== undefined) continue;
      // --source-json (Wikipedia): no ufcstats id, so a unique exact name or a VARIANT
      // inside a kept bout; anything else stops — debutants are never created here.
      if (!sf.ufcId) {
        const exacts = fighters.filter(f => norm(`${f.first_name} ${f.last_name}`) === norm(sf.name));
        const inPair = p.dbf && [p.dbf.fighter1_id, p.dbf.fighter2_id].find(id => scoreFighter(sf, id) >= 1);
        if (exacts.length === 1) { resolvedId[sf.name] = exacts[0].id; continue; }
        if (exacts.length > 1 && inPair && exacts.some(f => f.id === inPair)) { resolvedId[sf.name] = inPair; continue; }
        if (!exacts.length && inPair) {
          resolvedId[sf.name] = inPair;
          console.log(`  ${sf.name.padEnd(26)} -> existing ${inPair.slice(0, 8)} "${fname(inPair)}" (VARIANT within kept bout)`);
          continue;
        }
        const why = exacts.length > 1 ? `${exacts.length} DB fighters share this name` : 'not in the DB (a debutant cannot be created from Wikipedia)';
        console.log(`  ${sf.name.padEnd(26)} *** ${why} — STOP ***`);
        summary.conflicts.push(`${sf.name}: ${why}`);
        createBlocked = true; continue;
      }
      // direct identity
      const byId = fighterByUfcId[sf.ufcId];
      if (byId) { resolvedId[sf.name] = byId.id; continue; }
      const exact = fighters.find(f => norm(`${f.first_name} ${f.last_name}`) === norm(sf.name));
      if (exact && !exact.ufc_id) {
        resolvedId[sf.name] = exact.id;
        ufcIdBackfill.push({ dbId: exact.id, ufcId: sf.ufcId, name: sf.name });
        console.log(`  ${sf.name.padEnd(26)} -> existing ${exact.id.slice(0, 8)} (exact name, ufc_id null -> backfill ${sf.ufcId})`);
        continue;
      }
      const namesake = exact && exact.ufc_id && exact.ufc_id !== sf.ufcId;
      if (namesake && NEW_FIGHTERS.includes(sf.ufcId)) {
        console.log(`  ${sf.name.padEnd(26)} exact-name row ${exact.id.slice(0, 8)} carries ufc_id ${exact.ufc_id} — --new-fighter: creating a separate namesake row`);
      } else if (namesake) {
        console.log(`  ${sf.name.padEnd(26)} *** exact-name row ${exact.id.slice(0, 8)} carries DIFFERENT ufc_id ${exact.ufc_id} — namesake or bad id. STOP for manual review. ***`);
        summary.conflicts.push(`${sf.name} (${sf.ufcId}): exact-name row ${exact.id.slice(0, 8)} has ufc_id ${exact.ufc_id} — namesake (use --new-fighter ${sf.ufcId}) or bad id`);
        createBlocked = true; continue;
      }
      // variant within a matched pair: adopt the DB fighter from that pair
      if (p.dbf) {
        const cand = [p.dbf.fighter1_id, p.dbf.fighter2_id]
          .filter(id => !Object.values(resolvedId).includes(id))
          .map(id => ({ id, s: scoreFighter(sf, id) }))
          .filter(x => x.s >= 1).sort((a, b) => b.s - a.s)[0];
        if (cand) {
          resolvedId[sf.name] = cand.id;
          const dbF = fighterById[cand.id];
          console.log(`  ${sf.name.padEnd(26)} -> existing ${cand.id.slice(0, 8)} "${dbF.first_name} ${dbF.last_name}" (VARIANT spelling${dbF.ufc_id ? '' : `; ufc_id null -> backfill ${sf.ufcId}`})`);
          if (!dbF.ufc_id) ufcIdBackfill.push({ dbId: cand.id, ufcId: sf.ufcId, name: sf.name });
          else if (dbF.ufc_id !== sf.ufcId) { console.log(`     *** variant row has DIFFERENT ufc_id ${dbF.ufc_id} — STOP for manual review ***`); summary.conflicts.push(`${sf.name} (${sf.ufcId}): variant row ${cand.id.slice(0, 8)} "${dbF.first_name} ${dbF.last_name}" has ufc_id ${dbF.ufc_id}`); createBlocked = true; }
          continue;
        }
      }
      // genuinely unresolved -> near-match report, then create
      const [first, ...rest] = sf.name.split(' ');
      const nLast = norm(rest.join(' ')), nFirst = norm(first);
      const near = fighters.filter(f => norm(f.last_name || '') === nLast); // surname-only included
      // A near-match is SUSPECT (plausibly the same person) when the first names are
      // close: same initial, lev<=2, or either is a short nickname-like form (RJ).
      // The exact full-name row only reaches here via --new-fighter and is excluded.
      const suspect = near.filter(f => {
        const dFirst = norm(f.first_name || '');
        if (dFirst === nFirst) return false;
        return dFirst[0] === nFirst[0] || lev(dFirst, nFirst) <= 2 || nFirst.length <= 3 || dFirst.length <= 3;
      });
      console.log(`  ${sf.name.padEnd(26)} -> CREATE (ufcstats ${sf.ufcId}); near-matches (${near.length}, suspect ${suspect.length}):`);
      near.slice(0, 8).forEach(f => console.log(`       ${f.id.slice(0, 8)}  ${f.first_name} ${f.last_name}  UFC ${f.wins}-${f.losses}-${f.draws}  pro ${f.pro_wins}-${f.pro_losses}  ufc_id=${f.ufc_id}${suspect.includes(f) ? '  <- SUSPECT' : ''}`));
      summary.creates.push({ name: sf.name, ufcId: sf.ufcId, namesake: !!namesake,
        suspect: suspect.map(f => `${f.first_name} ${f.last_name} (${f.id.slice(0, 8)})`) });
      if (near.length > 8) console.log(`       ... ${near.length - 8} more (surname-only)`);
      toCreate.push(sf);
      resolvedId[sf.name] = null; // placeholder, filled on apply
    }
  }
  if (createBlocked) { console.error('\nABORT: fighter identity conflict above — nothing written.'); process.exit(1); }

  // slug collision check for creations. A --new-fighter namesake takes the next
  // free suffix (anthony-romero -> anthony-romero-2); anyone else aborts as before.
  const plannedSlug = {};
  const takenSlugs = new Set(fighters.map(f => f.slug));
  for (const sf of toCreate) {
    const base = slugify(sf.name);
    let slug = base;
    if (takenSlugs.has(slug)) {
      if (!NEW_FIGHTERS.includes(sf.ufcId)) {
        const holder = fighters.find(f => f.slug === slug);
        console.error(`ABORT: fighter slug "${slug}" already held by ${holder.id} (${holder.first_name} ${holder.last_name}) — resolve by hand.`);
        process.exit(1);
      }
      for (let n = 2; takenSlugs.has(slug); n++) slug = `${base}-${n}`;
      console.log(`  slug "${base}" taken -> ${sf.name} gets "${slug}"`);
    }
    takenSlugs.add(slug);
    plannedSlug[sf.ufcId] = slug;
  }
  summary.ufcIdBackfills = ufcIdBackfill.map(b => `${b.name} <- ${b.ufcId}`);

  // ── phase 5 plan: inserts + reorder ───────────────────────────────────────
  console.log('\n━━━━ PHASE 5 — BOUT INSERTS + REORDER ━━━━');
  const reorders = pairing.filter(p => p.dbf && p.dbf.bout_order !== p.pageIdx)
    .map(p => ({ id: p.dbf.id, from: p.dbf.bout_order, to: p.pageIdx, label: `${p.row.fighters[0].name} vs ${p.row.fighters[1].name}` }));
  const inserts = pairing.filter(p => !p.dbf);
  summary.inserts = inserts.map(p => `bo${p.pageIdx} ${p.row.fighters[0].name} vs ${p.row.fighters[1].name}`);
  console.log(`  reorders (${reorders.length}):`);
  reorders.forEach(r => console.log(`    ${r.id.slice(0, 8)}  bo ${r.from} -> ${r.to}  ${r.label}`));
  console.log(`  inserts (${inserts.length}):`);
  inserts.forEach(p => {
    const wc = wcByNorm[norm(p.row.wc)];
    const title = isTitleBo(p.pageIdx);
    console.log(`    bo=${String(p.pageIdx).padStart(2)}  ${p.row.fighters[0].name} vs ${p.row.fighters[1].name}  wc=${wc ? wc.id : 'NULL (' + p.row.wc + ')'}  is_title_fight=${title}${INTERIM_BOS.includes(p.pageIdx) ? ' (interim)' : ''}${UPCOMING ? '  ' + timeFormatFor(p.pageIdx) : ''}  result=upcoming`);
  });
  // Completed cards: title flags are only ever raised. Upcoming cards: kept rows
  // follow the source (a bout can lose a belt, change weight, move to the main event).
  const titleUpdates = UPCOMING ? [] : pairing.filter(p => p.dbf && isTitleBo(p.pageIdx) && !p.dbf.is_title_fight);
  if (titleUpdates.length) {
    console.log(`  title-flag updates on kept rows (${titleUpdates.length}):`);
    titleUpdates.forEach(p => console.log(`    ${p.dbf.id.slice(0, 8)}  bo=${p.pageIdx}  is_title_fight -> true`));
  }
  // Both kinds of card take ufcstats' weight class for kept rows (a missed weight after
  // the last upcoming sync turns into a catchweight); an unrecognised class keeps the
  // DB value. Only upcoming cards also sync title flags and time_format.
  const syncUpdates = pairing.filter(p => p.dbf).map(p => {
    const wc = wcByNorm[norm(p.row.wc)];
    const want = { weight_class_id: wc ? wc.id : p.dbf.weight_class_id };
    if (UPCOMING) Object.assign(want, {
      is_title_fight: isTitleBo(p.pageIdx),
      is_interim_title: INTERIM_BOS.includes(p.pageIdx),
      time_format: timeFormatFor(p.pageIdx),
    });
    const set = Object.fromEntries(Object.entries(want).filter(([k, v]) => (p.dbf[k] ?? null) !== v));
    return { p, set };
  }).filter(u => Object.keys(u.set).length);
  if (UPCOMING || syncUpdates.length) {
    console.log(`  kept-row sync (${syncUpdates.length}):`);
    syncUpdates.forEach(({ p, set }) => console.log(`    ${p.dbf.id.slice(0, 8)}  bo=${p.pageIdx}  ${Object.entries(set).map(([k, v]) => `${k} ${JSON.stringify(p.dbf[k] ?? null)} -> ${JSON.stringify(v)}`).join(', ')}`));
  }
  summary.syncUpdates = syncUpdates.map(({ p, set }) => `bo${p.pageIdx} ${Object.keys(set).join(',')}`);
  if (TITLE_BOS.length) console.log(`  --title bout_orders: ${TITLE_BOS.join(', ')}`);
  if (INTERIM_BOS.length) console.log(`  --interim bout_orders: ${INTERIM_BOS.join(', ')}`);
  const bos = a => (a.length ? a.map(i => 'bo' + i).join(', ') : 'none');
  console.log(`  ufcstats UFC title bouts: ${bos(summary.titleBouts)}${(summary.bmfBouts || []).length ? ` (BMF: ${bos(summary.bmfBouts)})` : ''}  |  interim: ${bos(summary.interimBouts)}  |  tournament finals (not flagged): ${bos(summary.tournamentBouts)}`);
  const finalCount = dbFights.length - stale.length + inserts.length;
  summary.finalCount = finalCount;
  console.log(`  final card: ${dbFights.length} - ${stale.length} + ${inserts.length} = ${finalCount} rows, bout_order 0..${card.length - 1}${finalCount !== card.length ? '  *** MISMATCH vs source ' + card.length + ' ***' : ''}`);

  // ── phases 6-8 preview ────────────────────────────────────────────────────
  console.log('\n━━━━ PHASES 6-8 — RESULTS / CARD POSITION / COMPLETE ━━━━');
  const eventNameFinal = eventPlan.create ? eventPlan.create.name : (eventPlan.updates.name || eventRow.name);
  if (UPCOMING) {
    console.log(`  --upcoming: no results, no is_complete; 7. fix-bout-order.js --event "${eventNameFinal}" (card_position)`);
  } else {
    console.log(`  6. ufcstats-fight-stats.js --write-results --ufc-id ${UFCID}`);
    console.log(`  7. fix-bout-order.js --event "${eventNameFinal}"  (then report any null card_position)`);
    console.log(`  8. events.is_complete -> true once all ${card.length} fights carry results`);
  }
  if (SKIP_RESULTS) console.log('  (--skip-results: phases 6-8 will NOT run)');

  if (!APPLY) {
    console.log('\n━━━━ DRY RUN VERIFICATION CHECKLIST ━━━━');
    console.log(`  [ ] source event/date correct: "${src.name}" ${src.date}`);
    console.log(`  [ ] every STALE row is genuinely cancelled/replaced (cross-check reasons above)`);
    console.log(`  [ ] every VARIANT match is the same person, not a namesake`);
    console.log(`  [ ] every CREATE has no plausible near-match in its printed list`);
    console.log(`  [ ] title bouts flagged (--title) match the real card`);
    console.log(`  [ ] final count ${finalCount} === source ${card.length}`);
    console.log('\nDry run complete — nothing written. Re-run with --apply to execute.');
    summary.ok = true;
    return;
  }

  // ═══ APPLY ═══════════════════════════════════════════════════════════════
  console.log('\n━━━━ APPLYING ━━━━');

  // 1. event row
  if (eventPlan.create) {
    const { error } = await supabase.from('events').insert(eventPlan.create);
    console.log(`  [1] insert event ${eventPlan.create.id}: ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
  } else if (Object.keys(eventPlan.updates).length) {
    const { error } = await supabase.from('events').update(eventPlan.updates).eq('id', EVENT_DB_ID);
    console.log(`  [1] update event (${Object.keys(eventPlan.updates).join(', ')}): ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
  } else console.log('  [1] event row: no changes needed');

  // 3. deletes (re-guarded row by row)
  for (const f of stale) {
    const { data: pre } = await supabase.from('fights').select('result, winner_id, rounds_data, fighter1_id, fighter2_id').eq('id', f.id).single();
    if (pre && ((pre.result && pre.result !== 'upcoming') || pre.winner_id || pre.rounds_data)) {
      console.error(`  *** ${f.id} now carries real data — ABORT ***`); process.exit(1);
    }
    if (pre && (!pre.fighter1_id || !pre.fighter2_id)) {
      console.error(`  *** ${f.id} has a null participant — never auto-deletable, ABORT ***`); process.exit(1);
    }
    const { error } = await supabase.from('fights').delete().eq('id', f.id);
    console.log(`  [3] delete ${f.id.slice(0, 8)}: ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
  }

  // 4. fighter creates + ufc_id backfills
  for (const b of ufcIdBackfill) {
    const { error } = await supabase.from('fighters').update({ ufc_id: b.ufcId }).eq('id', b.dbId).is('ufc_id', null);
    console.log(`  [4] backfill ufc_id ${b.ufcId} onto ${b.dbId.slice(0, 8)} (${b.name}): ${error ? 'ERROR ' + error.message : 'ok'}`);
  }
  for (const sf of toCreate) {
    await sleep(DELAY);
    const pg = parseFighterPage(await get(`${BASE}/fighter-details/${sf.ufcId}`));
    const bout = card.find(r => r.fighters.some(f => f.name === sf.name));
    const wc = wcByNorm[norm(bout.wc)] || null;
    const [first, ...rest] = sf.name.split(' ');
    const id = crypto.randomUUID();
    const row = {
      id, ufc_id: sf.ufcId, first_name: first, last_name: rest.join(' '),
      nickname: pg.nickname || null, slug: plannedSlug[sf.ufcId],
      primary_weight_class_id: wc ? wc.id : null, status: 'active',
      is_champion: false, is_interim_champ: false,
      height_inches: pg.height_inches, reach_inches: pg.reach_inches,
      stance: pg.stance || null, weight_lbs: pg.weight_lbs,
      wins: 0, losses: 0, draws: 0, no_contests: 0,
      wins_ko: 0, wins_sub: 0, wins_dec: 0, losses_ko: 0, losses_sub: 0, losses_dec: 0,
      career_wins: 0, career_losses: 0, career_draws: 0, career_no_contests: 0,
      pro_wins: pg.pro_w, pro_losses: pg.pro_l, pro_draws: pg.pro_d, pro_nc: pg.pro_nc,
      date_of_birth: pg.date_of_birth,
    };
    const { error } = await supabase.from('fighters').insert(row);
    console.log(`  [4] create ${sf.name} -> ${id}  pro ${pg.pro_w}-${pg.pro_l}-${pg.pro_d}: ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
    resolvedId[sf.name] = id;
    fighterById[id] = { id, first_name: row.first_name, last_name: row.last_name }; // keep fname() current for final verification
  }

  // 5. reorders, inserts, title flags
  for (const r of reorders) {
    const { error } = await supabase.from('fights').update({ bout_order: r.to }).eq('id', r.id);
    console.log(`  [5] reorder ${r.id.slice(0, 8)} bo ${r.from} -> ${r.to}: ${error ? 'ERROR ' + error.message : 'ok'}`);
  }
  for (const p of inserts) {
    const wc = wcByNorm[norm(p.row.wc)] || null;
    const f1 = resolvedId[p.row.fighters[0].name], f2 = resolvedId[p.row.fighters[1].name];
    if (!f1 || !f2) { console.error(`  *** cannot resolve ${p.row.fighters[0].name} / ${p.row.fighters[1].name} — ABORT ***`); process.exit(1); }
    const row = {
      id: crypto.randomUUID(), event_id: EVENT_DB_ID, fighter1_id: f1, fighter2_id: f2,
      winner_id: null, card_position: null, bout_order: p.pageIdx,
      weight_class_id: wc ? wc.id : null,
      is_title_fight: isTitleBo(p.pageIdx), is_interim_title: INTERIM_BOS.includes(p.pageIdx),
      result: 'upcoming', method: null, round: null, time: null,
      ...(UPCOMING ? { time_format: timeFormatFor(p.pageIdx) } : {}),
    };
    const { error } = await supabase.from('fights').insert(row);
    console.log(`  [5] insert bo=${p.pageIdx} ${p.row.fighters[0].name} vs ${p.row.fighters[1].name}: ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
  }
  for (const p of titleUpdates) {
    const { error } = await supabase.from('fights').update({ is_title_fight: true }).eq('id', p.dbf.id);
    console.log(`  [5] title flag bo=${p.pageIdx}: ${error ? 'ERROR ' + error.message : 'ok'}`);
  }
  for (const { p, set } of syncUpdates) {
    const { error } = await supabase.from('fights').update(set).eq('id', p.dbf.id);
    console.log(`  [5] sync bo=${p.pageIdx} (${Object.keys(set).join(', ')}): ${error ? 'ERROR ' + error.message : 'ok'}`);
    if (error) process.exit(1);
  }
  summary.eventId = EVENT_DB_ID;
  summary.createdIds = toCreate.map(sf => resolvedId[sf.name]).filter(Boolean);

  if (SKIP_RESULTS) { console.log('\n--skip-results set — stopping after phase 5.'); summary.ok = true; return; }

  if (UPCOMING) {
    runChild('fix-bout-order', ['src/scrapers/fix-bout-order.js', '--event', eventNameFinal]);
    const { data: fin } = await supabase.from('fights').select('bout_order, card_position, fighter1_id, fighter2_id')
      .eq('event_id', EVENT_DB_ID).order('bout_order');
    const nullPos = fin.filter(f => !f.card_position);
    console.log(`\n  rows: ${fin.length} (source ${card.length})${fin.length === card.length ? '' : '  *** MISMATCH ***'}  null card_position: ${nullPos.length}`);
    summary.finalCount = fin.length;
    summary.nullCardPosition = nullPos.map(f => f.bout_order);
    summary.ok = true;
    return;
  }

  // 6-7. child scripts
  runChild('results scraper', ['src/scrapers/ufcstats-fight-stats.js', '--write-results', '--ufc-id', UFCID]);
  runChild('fix-bout-order', ['src/scrapers/fix-bout-order.js', '--event', eventNameFinal]);

  // 8. is_complete + final verification
  console.log('\n━━━━ FINAL VERIFICATION ━━━━');
  const { data: finalFights } = await supabase.from('fights')
    .select('bout_order, card_position, fighter1_id, fighter2_id, winner_id, result, method, round, time, rounds_data, is_title_fight')
    .eq('event_id', EVENT_DB_ID).order('bout_order');
  finalFights.forEach(f => console.log(
    `  ${String(f.bout_order).padStart(2)} | ${String(f.card_position).padEnd(12)} | ${(fname(f.fighter1_id) + ' vs ' + fname(f.fighter2_id)).padEnd(44)} | ${f.result}/${f.method} R${f.round} ${f.time} | ${f.rounds_data ? f.rounds_data.length + 'r' : 'no-stats'}${f.is_title_fight ? ' | TITLE' : ''}`));
  const unresolved = finalFights.filter(f => !f.result || f.result === 'upcoming');
  const nullPos = finalFights.filter(f => !f.card_position);
  const badOrient = finalFights.filter(f => f.result === 'win' && f.winner_id !== f.fighter1_id);
  console.log(`\n  rows: ${finalFights.length} (source ${card.length})${finalFights.length === card.length ? '' : '  *** MISMATCH ***'}`);
  console.log(`  without result: ${unresolved.length}${unresolved.length ? '  *** ' + unresolved.map(f => 'bo' + f.bout_order).join(',') + ' ***' : ''}`);
  console.log(`  orientation-A violations: ${badOrient.length}${badOrient.length ? '  *** ' + badOrient.map(f => 'bo' + f.bout_order).join(',') + ' ***' : ''}`);
  console.log(`  null card_position: ${nullPos.length}${nullPos.length ? '  -> MANUAL: ' + nullPos.map(f => `bo${f.bout_order} (${fname(f.fighter1_id)} vs ${fname(f.fighter2_id)})`).join(', ') : ''}`);
  summary.eventId = EVENT_DB_ID;
  summary.finalCount = finalFights.length;
  summary.nullCardPosition = nullPos.map(f => f.bout_order);
  summary.unresolved = unresolved.map(f => f.bout_order);
  summary.orientationViolations = badOrient.map(f => f.bout_order);
  if (!unresolved.length && finalFights.length === card.length) {
    const { error } = await supabase.from('events').update({ is_complete: true }).eq('id', EVENT_DB_ID);
    console.log(`  [8] is_complete -> true: ${error ? 'ERROR ' + error.message : 'ok'}`);
    summary.isComplete = !error;
  } else {
    console.log('  [8] is_complete NOT set — unresolved fights or count mismatch above.');
  }
  console.log('\nDeferred (run once after the batch): fix-fighter-records.js, computeCareerStats.js, computeRatings.js, validate.js.');
  summary.ok = true;
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
