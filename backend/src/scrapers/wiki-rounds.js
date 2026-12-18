/**
 * wiki-rounds.js — scheduled rounds per bout from a Wikipedia UFC event page.
 *
 * ufcstats lists no format for upcoming bouts, so backfill-event.js --upcoming
 * guesses 5 rounds for bo0 / title bouts and 3 for everything else. That misses
 * non-title five-round co-mains (Machado Garry vs. Amosov, 2026-12-05). Wikipedia's
 * Background prose names them: "A five-round welterweight bout between ... Ian
 * Machado Garry and ... Yaroslav Amosov served as the co-main event."
 *
 *   parseWikiRounds(html)        -> [{ rounds, text }]  one per prose sentence that
 *                                   names exactly one round count (3 or 5)
 *   matchWikiRounds(card, sents) -> { byBout: Map<boutIdx, rounds>, notes: [] }
 *                                   card = [{ fighters: [{ name }, { name }] }]
 *
 * A sentence counts for a bout only when both fighters' surnames appear in it and
 * no other bout on the card also matches; a bout given different counts by
 * different sentences is left to the guess. Nothing here writes anything.
 */
const cheerio = require('cheerio');

const WORD = { three: 3, five: 5, 3: 3, 5: 5 };
const ROUND_RE = /\b(three|five|3|5)[- ]rounds?\b|\b(?:over|for|to|at) (three|five) rounds\b/gi;
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

const words = s => ` ${(s || '').toLowerCase().replace(/[łŁ]/g, 'l').normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

function surname(name) {
  const parts = words(name).trim().split(' ').filter(Boolean);
  while (parts.length > 1 && SUFFIX.has(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] || '';
}

// Split on sentence ends, but not after Jr. / Sr. / St. / vs. / initials.
function sentences(text) {
  return text.split(/(?<!\b(?:Jr|Sr|St|vs|Mt|Dr|[A-Z]))\.\s+(?=[A-Z"“])/).map(s => s.trim()).filter(Boolean);
}

function parseWikiRounds(html) {
  const $ = cheerio.load(html);
  $('sup, style, .mw-editsection').remove();
  const out = [];
  $('.mw-parser-output p').each((_, p) => {
    for (const text of sentences($(p).text().replace(/\s+/g, ' ').trim())) {
      const found = new Set();
      for (const m of text.matchAll(ROUND_RE)) found.add(WORD[(m[1] || m[2]).toLowerCase()]);
      if (found.size === 1) out.push({ rounds: [...found][0], text });
    }
  });
  return out;
}

function matchWikiRounds(card, sents) {
  const names = card.map(b => b.fighters.map(f => surname(f.name)));
  const votes = new Map();   // boutIdx -> Set(rounds)
  const notes = [];
  for (const s of sents) {
    const w = words(s.text);
    const hits = names.map((n, i) => (n[0] && n[1] && w.includes(` ${n[0]} `) && w.includes(` ${n[1]} `) ? i : -1)).filter(i => i > -1);
    if (hits.length > 1) { notes.push(`ambiguous (bo${hits.join(', bo')}): "${s.text.slice(0, 120)}"`); continue; }
    if (!hits.length) continue;
    if (!votes.has(hits[0])) votes.set(hits[0], new Set());
    votes.get(hits[0]).add(s.rounds);
  }
  const byBout = new Map();
  for (const [i, set] of votes) {
    if (set.size === 1) byBout.set(i, [...set][0]);
    else notes.push(`bo${i}: Wikipedia gives conflicting counts (${[...set].join(' and ')}) — guess kept`);
  }
  return { byBout, notes };
}

module.exports = { parseWikiRounds, matchWikiRounds, surname };
