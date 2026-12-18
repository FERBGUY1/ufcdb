// â”€â”€ search.js â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const express = require('express');
const router = express.Router();
const supabase = require('../db/client');
const { nameFilter, withAliasFallback } = require('./fighterSearch');

// GET /api/search?q=jon+jones
router.get('/', async (req, res, next) => {
  try {
    const { q, limit: lim = 20 } = req.query;
    if (!q || q.length < 2) return res.json({ fighters: [], events: [] });

    const limitNum = Math.min(20, parseInt(lim));

    // Name, nickname or alias ("Jon Jones" matches first+last in either order).
    const fighterQ = () => supabase
      .from('fighters')
      .select('id, slug, first_name, last_name, nickname, status, wins, losses, draws, no_contests, pro_wins, pro_losses, pro_draws, pro_nc, photo_url, is_champion, weight_classes(name)');

    const [{ data: fighters }, { data: events }] = await Promise.all([
      withAliasFallback(useAliases => fighterQ()
        .or(nameFilter(q, useAliases))
        .order('is_champion', { ascending: false })
        .order('wins', { ascending: false })
        .limit(limitNum)),

      supabase
        .from('events')
        .select('id, slug, name, date, city, country')
        .ilike('name', `%${q}%`)
        .limit(5),
    ]);

    res.json({
      fighters: fighters || [],
      events: events || [],
      query: q,
    });
  } catch (err) { next(err); }
});

module.exports = router;


