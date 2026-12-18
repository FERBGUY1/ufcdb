-- 2026-12-18 late replacements, part 1 of 2: columns.
-- Run this first, then 2026-12-18-prediction-log-first-bout.sql.
-- Paste into the Supabase SQL editor and run. Safe to re-run.

-- Scheduled start of the first bout (earliest broadcast segment on the ufc.com
-- events listing), written by upcoming-cards.js. Picks are accepted until this
-- moment (see the trigger in part 2); NULL = the old rule (no picks on the event's
-- ET date).
ALTER TABLE events ADD COLUMN IF NOT EXISTS first_bout_at TIMESTAMPTZ;

-- Late-replacement context the pick was made with (log-predictions.js). NULL on
-- every pick of an original booking. Frozen like every other prediction column:
-- the existing trigger compares all non-grading columns on update.
ALTER TABLE prediction_log ADD COLUMN IF NOT EXISTS replacement_fighter_id UUID REFERENCES fighters(id);
ALTER TABLE prediction_log ADD COLUMN IF NOT EXISTS notice_days INTEGER;
ALTER TABLE prediction_log ADD COLUMN IF NOT EXISTS notice_source TEXT;

DO $$ BEGIN
  ALTER TABLE prediction_log ADD CONSTRAINT prediction_log_notice_source_chk
    CHECK (notice_source IS NULL OR notice_source IN ('wikipedia', 'detected'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE prediction_log ADD CONSTRAINT prediction_log_notice_pair_chk
    CHECK ((replacement_fighter_id IS NULL) = (notice_source IS NULL)
       AND (replacement_fighter_id IS NULL OR replacement_fighter_id IN (fighter1_id, fighter2_id)));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- fight_replacements.source gains 'detected' (card change seen by log-predictions.js,
-- no Wikipedia sentence yet). It is plain TEXT, so nothing to alter; a Wikipedia row
-- replaces a 'detected' row when wiki-short-notice.js next runs.

-- Check: expect 4 rows
SELECT table_name, column_name FROM information_schema.columns
WHERE (table_name = 'events' AND column_name = 'first_bout_at')
   OR (table_name = 'prediction_log' AND column_name IN ('replacement_fighter_id', 'notice_days', 'notice_source'));
