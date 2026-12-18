// Fighter name search shared by GET /api/search and GET /api/fighters?search=.
//
// Matches first + last name (either order), nickname, and fighters.aliases_search
// (alternate names: married / legal / ring names and source spellings, e.g. "Valesca
// Machado" for Tina Black). aliases_search is kept by a trigger as the lowercased,
// accent-stripped text of fighters.aliases (migration 2026-12-18-fighter-aliases.sql),
// so the query side is normalised the same way here: "Lourenco" finds "Lourenço".
//
// Until that migration has run the column does not exist; the query is then retried
// without the alias clause, and aliases are re-tried after ALIAS_RETRY_MS.

const ALIAS_RETRY_MS = 5 * 60 * 1000;
let aliasesMissingSince = 0;

// Lowercase, strip accents, and drop everything PostgREST's or() syntax could trip on.
const aliasTerm = q => (q || '').toLowerCase().replace(/ł/g, 'l')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9 '-]/g, ' ').replace(/\s+/g, ' ').trim();

function nameFilter(search, useAliases) {
  const q = search.trim();
  const parts = q.split(/\s+/);
  const clauses = parts.length >= 2
    ? [
      `and(first_name.ilike.%${parts[0]}%,last_name.ilike.%${parts.slice(1).join(' ')}%)`,
      `and(first_name.ilike.%${parts.slice(1).join(' ')}%,last_name.ilike.%${parts[0]}%)`,
      `nickname.ilike.%${q}%`,
    ]
    : [`first_name.ilike.%${q}%`, `last_name.ilike.%${q}%`, `nickname.ilike.%${q}%`];
  const a = aliasTerm(q);
  if (useAliases && a.length >= 2) clauses.push(`aliases_search.ilike.%${a}%`);
  return clauses.join(',');
}

const isMissingAliasColumn = err => !!err && (err.code === '42703' || /aliases_search/.test(err.message || ''));

// build(useAliases) -> a Supabase query; returns its { data, error, count }.
async function withAliasFallback(build) {
  if (Date.now() - aliasesMissingSince > ALIAS_RETRY_MS) {
    const r = await build(true);
    if (!isMissingAliasColumn(r.error)) return r;
    aliasesMissingSince = Date.now();
    console.warn('[search] fighters.aliases_search missing (run migration 2026-12-18-fighter-aliases.sql) — searching without aliases');
  }
  return build(false);
}

module.exports = { nameFilter, withAliasFallback, aliasTerm };
