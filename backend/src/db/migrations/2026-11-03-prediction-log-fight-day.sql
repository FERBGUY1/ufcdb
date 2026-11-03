-- prediction_log: no picks on fight day. The insert guard used to refuse only
-- events dated before today in UTC, so a pick could land on fight day (and on a
-- US Saturday evening the UTC date is already Sunday). Event dates are US-local,
-- so the cutoff is now the America/New_York date, and fight day itself is refused.
-- Everything else in the guard is unchanged from 2026-10-15-prediction-log.sql.
--
-- Paste into the Supabase SQL editor and run.

CREATE OR REPLACE FUNCTION prediction_log_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  grade_cols CONSTANT TEXT[] := ARRAY['outcome', 'void_reason', 'actual_winner_id', 'actual_result',
                                      'actual_method', 'actual_round', 'actual_time', 'correct', 'graded_at'];
  o JSONB;
  n JSONB;
  c TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'prediction_log is append-only: rows cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.event_date <= (now() AT TIME ZONE 'America/New_York')::date THEN
      RAISE EXCEPTION 'prediction_log: event % (%) is today or already happened (ET)', NEW.event_name, NEW.event_date;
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
