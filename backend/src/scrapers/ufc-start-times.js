/**
 * ufc-start-times.js — scheduled start of each upcoming card from the ufc.com
 * events listing (https://www.ufc.com/events; robots.txt allows /events and /event).
 *
 * Each listing card (article.c-card-event--result) carries the broadcast start of
 * its segments as unix seconds: data-main-card-timestamp, data-prelims-card-timestamp
 * and, when there is one, data-early-card-timestamp. The earliest is the first bout.
 *
 *   fetchUfcStartTimes()      -> [{ url, headline, mainAt, firstBoutAt }]  (ISO strings)
 *   matchStartTime(ev, list)  -> the entry for a DB event { name, date }, or null
 *
 * Matching: the listing entry whose main card starts on the event's ET date (or the
 * day before / after — Asia and Australia cards straddle the US date line); with
 * more than one candidate, the one whose headline surnames appear in the event name.
 */
const cheerio = require('cheerio');

const UA = 'Mozilla/5.0 (compatible; UFCDBBot/1.0)';
const etDate = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const words = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean);

function parseListing(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('article.c-card-event--result').each((_, el) => {
    const card = $(el);
    const href = card.find('a[href^="/event/"]').first().attr('href');
    const date = card.find('[data-main-card-timestamp]').first();
    const ts = ['data-main-card-timestamp', 'data-prelims-card-timestamp', 'data-early-card-timestamp']
      .map(a => parseInt(date.attr(a), 10)).filter(n => Number.isFinite(n) && n > 0);
    if (!href || !ts.length) return;
    const main = parseInt(date.attr('data-main-card-timestamp'), 10);
    out.push({
      url: 'https://www.ufc.com' + href,
      headline: card.find('.c-card-event--result__headline').first().text().replace(/\s+/g, ' ').trim(),
      mainAt: new Date((Number.isFinite(main) ? main : Math.max(...ts)) * 1000).toISOString(),
      firstBoutAt: new Date(Math.min(...ts) * 1000).toISOString(),
    });
  });
  return out;
}

async function fetchUfcStartTimes() {
  const res = await fetch('https://www.ufc.com/events', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`ufc.com/events HTTP ${res.status}`);
  const list = parseListing(await res.text());
  if (!list.length) throw new Error('ufc.com/events: no event cards with start times (page layout changed?)');
  return list;
}

function matchStartTime(ev, list) {
  const shift = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const near = new Set([ev.date, shift(ev.date, -1), shift(ev.date, 1)]);
  const cands = list.filter(e => near.has(etDate(e.mainAt)));
  if (cands.length <= 1) return cands[0] || null;
  const evWords = new Set(words(ev.name));
  const named = cands.filter(e => { const h = words(e.headline).filter(w => w !== 'vs'); return h.length && h.every(w => evWords.has(w)); });
  if (named.length === 1) return named[0];
  const sameDay = cands.filter(e => etDate(e.mainAt) === ev.date);
  return sameDay.length === 1 ? sameDay[0] : null;
}

module.exports = { fetchUfcStartTimes, matchStartTime, parseListing };
