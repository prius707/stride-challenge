-- ============================================================================
-- Migration 0005: Session token version + challenge activity date clamp
-- ============================================================================
-- 1. users.token_version lets the API reject access JWTs issued before a
--    password reset. Refresh tokens are already revoked on reset; without a
--    version claim, a stolen access token would keep working until TTL expiry.
-- 2. get_challenge_activities_for_member() previously trusted caller-supplied
--    start/end dates. Because the helper is SECURITY DEFINER with row_security
--    off, a member (or a compromised app query) could read co-member activity
--    outside the challenge window. Clamp the requested range to the challenge
--    dates so the helper cannot widen the original RLS privacy boundary.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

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
  INNER JOIN challenges c
    ON c.id = p_challenge_id
  WHERE is_challenge_member(p_challenge_id, app_current_user_id())
    AND da.activity_date BETWEEN GREATEST(p_start_date, c.start_date)
                             AND LEAST(p_end_date, c.end_date);
$$;

REVOKE ALL ON FUNCTION get_challenge_activities_for_member(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_challenge_activities_for_member(uuid, date, date) TO stride_app;
