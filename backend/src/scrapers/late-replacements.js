/**
 * late-replacements.js — which not-yet-logged bouts on a scheduled card are late
 * replacements, and on how many days' notice. Used by log-predictions.js so the
 * pick is made with the model's `replacement` / `notice_days` features (trained
 * on fight_replacements) instead of assuming a full camp.
 *
 * Two sources, Wikipedia first (it is what training learned from):
 *   wikipedia  the event page's Background prose, read fresh (never cached) and parsed
 *              with wiki-short-notice.js: "X withdrew ... and was replaced by Y on three
 *              days' notice". Y must be a fighter on an unlogged bout of this card.
 *   detected   the card itself: a new bout where exactly one fighter had an earlier
 *              logged pick on this event whose matchup is gone, and the other fighter
 *              appears in no logged pick of the event -> the other fighter is the
 *              replacement. Notice = event date - the ET date the new bout row was
 *              created (the first sync that saw it); a slight undercount, since the
 *              booking was announced before we saw it. A reshuffle (both fighters
 *              come from other logged bouts) is ambiguous and only noted.
 * When Wikipedia names a replacement without a notice time, the detected days are
 * used if detection found the same fighter; otherwise days stay null (the model
 * then uses its "replaced, timing unknown" value, as in training).
 *
 *   findReplacements({ ev, fights, logged, nameOf, asOf, wiki }) ->
 *     { byFight: Map(fightId -> { fighterId, days, cue, source, sentence }), notes: [], wikiTitle }
 * Writes nothing.
 */
const sn = require('./wiki-short-notice');

const norm = s => (s || '').toLowerCase().replace(/[łŁ]/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const pairKey = (a, b) => [a, b].sort().join('|');
const etDate = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 86400000);

let wikiListCache = null;
async function wikiTitleFor(ev) {
  if (!wikiListCache) wikiListCache = await sn.fetchWikiEventList();
  const same = wikiListCache.filter(w => w.date === ev.date);
  if (same.length === 1) return same[0].title;
  const named = same.filter(w => norm(w.name) === norm(ev.name));
  return named.length === 1 ? named[0].title : null;
}

function detect(ev, fights, logged, asOf) {
  const out = new Map(), notes = [];
  const onCard = new Set(fights.filter(f => f.fighter1_id && f.fighter2_id).map(f => pairKey(f.fighter1_id, f.fighter2_id)));
  const loggedPairs = new Set(logged.map(r => pairKey(r.fighter1_id, r.fighter2_id)));
  const goneBouts = id => logged.filter(r => (r.fighter1_id === id || r.fighter2_id === id) && !onCard.has(pairKey(r.fighter1_id, r.fighter2_id)));
  const inAnyLog = id => logged.some(r => r.fighter1_id === id || r.fighter2_id === id);
  for (const f of fights) {
    if (!f.fighter1_id || !f.fighter2_id || loggedPairs.has(pairKey(f.fighter1_id, f.fighter2_id))) continue;
    const g1 = goneBouts(f.fighter1_id), g2 = goneBouts(f.fighter2_id);
    let rep = null;
    if (g1.length && !inAnyLog(f.fighter2_id)) rep = f.fighter2_id;
    else if (g2.length && !inAnyLog(f.fighter1_id)) rep = f.fighter1_id;
    else if (g1.length && g2.length) { notes.push(`bo${f.bout_order}: both fighters come from other logged bouts (reshuffle) — no replacement recorded`); continue; }
    if (!rep) continue;
    const seen = [f.created_at, asOf].filter(Boolean).map(etDate).sort()[0];
    const days = Math.max(0, dayDiff(ev.date, seen));
    const old = (rep === f.fighter2_id ? g1 : g2)[0];
    out.set(f.id, { fighterId: rep, days, cue: 'detected', source: 'detected',
      sentence: `card change: ${old.fighter1_name} vs ${old.fighter2_name} -> this bout, first seen ${seen}` });
  }
  return { out, notes };
}

async function fromWikipedia(ev, fights, logged, nameOf) {
  const title = await wikiTitleFor(ev);
  if (!title) return { out: new Map(), notes: [`no Wikipedia page found for ${ev.date} ${ev.name}`], title: null };
  const wikitext = await sn.fetchWikitext(title, { fresh: true });
  if (!wikitext) return { out: new Map(), notes: [`Wikipedia page ${title} is empty`], title };
  const loggedPairs = new Set(logged.map(r => pairKey(r.fighter1_id, r.fighter2_id)));
  const people = [];
  for (const f of fights) {
    if (!f.fighter1_id || !f.fighter2_id || loggedPairs.has(pairKey(f.fighter1_id, f.fighter2_id))) continue;
    for (const id of [f.fighter1_id, f.fighter2_id]) {
      const full = nameOf[id] || '';
      people.push({ id, fightId: f.id, full: norm(full), last: norm(full.split(/\s+/).slice(-1)[0]) });
    }
  }
  const out = new Map(), notes = [];
  for (const r of sn.extractReplacements(sn.backgroundSentences(wikitext), ev.date)) {
    const toks = r.name.split(/\s+/);
    let hit = people.filter(p => p.full === norm(r.name));
    if (!hit.length && toks.length >= 2) hit = people.filter(p => p.last === norm(toks[toks.length - 1]));
    if (new Set(hit.map(h => h.id)).size !== 1) continue; // names an already-logged bout, a scrapped one, or is ambiguous
    const h = hit[0], prev = out.get(h.fightId);
    if (!prev || (prev.days == null && r.days != null)) out.set(h.fightId, { fighterId: h.id, days: r.days, cue: r.cue, source: 'wikipedia', sentence: r.sentence });
  }
  return { out, notes, title };
}

async function findReplacements({ ev, fights, logged, nameOf, asOf = new Date().toISOString(), wiki = true }) {
  const det = detect(ev, fights, logged, asOf);
  const notes = [...det.notes];
  let w = { out: new Map(), title: null };
  if (wiki) {
    try { w = await fromWikipedia(ev, fights, logged, nameOf); notes.push(...(w.notes || [])); }
    catch (e) { notes.push(`Wikipedia replacement check failed (${e.message}) — card-change detection only`); }
  }
  const byFight = new Map(det.out);
  for (const [fightId, r] of w.out) {
    const d = det.out.get(fightId);
    if (d && d.fighterId !== r.fighterId) notes.push(`${fightId.slice(0, 8)}: Wikipedia names ${nameOf[r.fighterId]}, the card change suggests ${nameOf[d.fighterId]} — using Wikipedia`);
    byFight.set(fightId, { ...r, days: r.days != null ? r.days : d && d.fighterId === r.fighterId ? d.days : null });
  }
  return { byFight, notes, wikiTitle: w.title };
}

module.exports = { findReplacements, detect };
