-- 2026-12-18 late replacements, part 2 of 2: pick cutoff = first bout's start.
-- Run after 2026-12-18-late-replacements.sql (needs events.first_bout_at).
-- Paste into the Supabase SQL editor and run.
--
-- Insert cutoff, replacing "no picks on the event's ET date" (2026-11-03):
--   * events.first_bout_at set AND its ET date is the event date or the day before
--     (Asia / Australia cards start on the US evening before): a pick is refused
--     from that moment on. Picks on fight day before the first bout are allowed.
--   * otherwise (NULL, or a timestamp outside that window = treated as bad data):
--     the old rule — refused on or after the event's ET date.
--   * always: refused once the ET date is past the event date, and refused when
--     event_date disagrees with events.date (the cutoff must not be dodged by
--     sending a different date).
-- Everything else (grading columns NULL on insert, frozen prediction columns,
-- write-once grading, no deletes) is unchanged.

CREATE OR REPLACE FUNCTION prediction_log_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  grade_cols CONSTANT TEXT[] := ARRAY['outcome', 'void_reason', 'actual_winner_id', 'actual_result',
                                      'actual_method', 'actual_round', 'actual_time', 'correct', 'graded_at'];
  o JSONB;
  n JSONB;
  c TEXT;
  ev_date DATE;
  first_bout TIMESTAMPTZ;
  today_et DATE := (now() AT TIME ZONE 'America/New_York')::date;
  fb_et DATE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'prediction_log is append-only: rows cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT e.date, e.first_bout_at INTO ev_date, first_bout FROM events e WHERE e.id = NEW.event_id;
    IF ev_date IS NULL THEN
      RAISE EXCEPTION 'prediction_log: event % not found', NEW.event_id;
    END IF;
    IF NEW.event_date IS DISTINCT FROM ev_date THEN
      RAISE EXCEPTION 'prediction_log: event_date % does not match events.date % for %', NEW.event_date, ev_date, NEW.event_name;
    END IF;
    IF NEW.event_date < today_et THEN
      RAISE EXCEPTION 'prediction_log: event % (%) already happened (ET)', NEW.event_name, NEW.event_date;
    END IF;
    fb_et := (first_bout AT TIME ZONE 'America/New_York')::date;
    IF first_bout IS NOT NULL AND fb_et BETWEEN NEW.event_date - 1 AND NEW.event_date THEN
      IF now() >= first_bout THEN
        RAISE EXCEPTION 'prediction_log: event % — first bout started at % (picks close then)', NEW.event_name, first_bout;
      END IF;
    ELSIF NEW.event_date <= today_et THEN
      RAISE EXCEPTION 'prediction_log: event % (%) is today or already happened (ET; no first_bout_at)', NEW.event_name, NEW.event_date;
    END IF;
    n := to_jsonb(NEW);
    FOREACH c IN ARRAY grade_cols LOOP
      IF n->>c IS NOT NULL THEN
        RAISE EXCEPTION 'prediction_log: % must be NULL on insert', c;
      END IF;
    END LOOP;
    NEW.logged_at := now();
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.graded_at IS NOT NULL THEN
    RAISE EXCEPTION 'prediction_log: row % is already graded', OLD.id;
  END IF;
  o := to_jsonb(OLD);
  n := to_jsonb(NEW);
  -- predicted_win_pct is generated (not yet computed in a BEFORE trigger) and
  -- derives from frozen columns, so it is left out of the comparison.
  IF (o - grade_cols - 'predicted_win_pct') IS DISTINCT FROM (n - grade_cols - 'predicted_win_pct') THEN
    RAISE EXCEPTION 'prediction_log: prediction columns are frozen (row %)', OLD.id;
  END IF;
  FOREACH c IN ARRAY grade_cols LOOP
    IF o->>c IS NOT NULL AND (n->c) IS DISTINCT FROM (o->c) THEN
      RAISE EXCEPTION 'prediction_log: % is already set (row %)', c, OLD.id;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
