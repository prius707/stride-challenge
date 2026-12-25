-- ============================================================================
-- Migration 0003: Fast membership-checked challenge activity fetch
-- ============================================================================
-- Leaderboard reads previously joined daily_activity under RLS, which invoked
-- shares_challenge_for_date() once per activity row. At 500 members × 25 days
-- that per-row SECURITY DEFINER check dominated request latency.
--
-- This helper checks challenge membership once, then returns in-window rows for
-- members of THAT challenge only. Table RLS remains enabled as defense in depth
-- for every other query path.
-- ============================================================================

CREATE OR REPLACE FUNCTION get_challenge_activities_for_member(
  p_challenge_id uuid,
  p_start_date   date,
  p_end_date     date
)
RETURNS TABLE (
  id              uuid,
  user_id         uuid,
  activity_date   date,
  steps           integer,
  distance_meters integer,
  source          text,
  synced_at       timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
SET row_security = off
AS $$
  SELECT
    da.id,
    da.user_id,
    da.activity_date,
    da.steps,
    da.distance_meters,
    da.source,
    da.synced_at
  FROM daily_activity da
  INNER JOIN challenge_members cm
    ON cm.user_id = da.user_id
   AND cm.challenge_id = p_challenge_id
  WHERE is_challenge_member(p_challenge_id, app_current_user_id())
    AND da.activity_date BETWEEN p_start_date AND p_end_date;
$$;

REVOKE ALL ON FUNCTION get_challenge_activities_for_member(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_challenge_activities_for_member(uuid, date, date) TO stride_app;
