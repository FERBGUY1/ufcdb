const express = require('express');
const router = express.Router();
const supabase = require('../db/client');

// GET /api/styles/fighters?style=Wrestler (Collegiate)
router.get('/fighters', async (req, res, next) => {
  try {
    const { style, limit = 20 } = req.query;
    if (!style) return res.status(400).json({ error: 'style param required' });

    const { data, error } = await supabase
      .from('fighters')
      .select('id, slug, first_name, last_name, wins, losses, draws, primary_style, secondary_style, rating_overall, resume_strength_score, status')
      .eq('primary_style', style)
      // An unrated fighter has no place on a strength-ranked list. Filtering on
      // the score itself rather than on stats_fight_count keeps early-era
      // fighters who have real bouts but no per-round stats rows.
      .not('resume_strength_score', 'is', null)
      // Postgres sorts DESC as NULLS FIRST, so any null that slips past the
      // filter would otherwise head the leaderboard.
      .order('resume_strength_score', { ascending: false, nullsFirst: false })
      .limit(parseInt(limit));

    if (error) throw error;
    res.json({ fighters: data || [] });
  } catch (err) { next(err); }
});

// GET /api/styles/profile/:slug — point-in-time style profile computed from
// the fighter's UFC fights (styleEngine.styleProfile), the same definition the
// predictor uses. Prefer this over fighters.primary_style, which is a
// current-career heuristic. ?asOf=YYYY-MM-DD limits it to the fights through that
// date (what the Predict page shows under a snapshot pick).
// Returns { fighter, profile: { axes, label, hasData }, as_of }.
router.get('/profile/:slug', async (req, res, next) => {
  try {
    const { data: f, error } = await supabase.from('fighters')
      .select('id, slug, first_name, last_name, primary_style').eq('slug', req.params.slug).single();
    if (error || !f) return res.status(404).json({ error: `Fighter not found: ${req.params.slug}` });
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(req.query.asOf || '') ? req.query.asOf : null;
    const { getStyleProfile, getStyleContext } = require('../ml/predictionEngine');
    const [profile, ctx] = await Promise.all([getStyleProfile(f.id, asOf), getStyleContext()]);
    res.json({ fighter: f, profile, scale: ctx.scale, as_of: asOf });
  } catch (err) { next(err); }
});

// ── Point-in-time style-vs-style records (styleEngine labels). Display only. ──
// Each fight is labelled from both fighters' pre-fight stats, so this is the
// same table the model gate tested; it never feeds a win probability.

// GET /api/styles/pairs — every label pair with n, raw win rate, 95% Wilson
// interval and an about_even flag. Pairs under min_n carry win_pct null.
router.get('/pairs', async (req, res, next) => {
  try {
    const { getStyleContext } = require('../ml/predictionEngine');
    const { pairRecord, STYLE_LABELS, MIN_PAIR_FIGHTS } = require('../ml/styleEngine');
    const ctx = await getStyleContext();
    const pairs = [];
    for (let i = 0; i < STYLE_LABELS.length; i++)
      for (let j = i + 1; j < STYLE_LABELS.length; j++)
        pairs.push(pairRecord(ctx.table, STYLE_LABELS[i], STYLE_LABELS[j]));
    res.json({ styles: STYLE_LABELS, min_n: MIN_PAIR_FIGHTS, fights_by_style: ctx.fightsByStyle, pairs });
  } catch (err) { next(err); }
});

// GET /api/styles/pairs/:a/vs/:b — one pair from A's side plus notable active
// fighters of each style (ranked by current Glicko rating; the rating is not returned).
router.get('/pairs/:a/vs/:b', async (req, res, next) => {
  try {
    const { getStyleContext } = require('../ml/predictionEngine');
    const { pairRecord, STYLE_LABELS } = require('../ml/styleEngine');
    const a = decodeURIComponent(req.params.a), b = decodeURIComponent(req.params.b);
    if (!STYLE_LABELS.includes(a) || !STYLE_LABELS.includes(b)) return res.status(400).json({ error: 'Unknown style' });
    const ctx = await getStyleContext();
    res.json({ matchup: pairRecord(ctx.table, a, b), notable: { [a]: ctx.notable[a], [b]: ctx.notable[b] } });
  } catch (err) { next(err); }
});

module.exports = router;
