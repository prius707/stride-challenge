-- ============================================================================
-- Private Step & Distance Challenge Platform — PostgreSQL 16 Schema & RLS
-- ============================================================================
-- Status: Approved (canonical reference; applied via apps/api/src/db/migrations/0001_initial.sql)
--
-- Privacy & Data Minimization Invariants:
--   1. `users` is strictly pseudonymous (no email, real name, or phone).
--   2. `daily_activity` contains ONLY the 7 required columns:
--        id, user_id, activity_date, steps, distance_meters, source, synced_at
--   3. Row Level Security (ENABLE + FORCE) is enforced on `daily_activity` and
--      sensitive tables using the non-superuser `stride_app` database role.
--   4. Hard-delete cascade: deleting a row in `users` immediately purges all
--      activity, memberships, standings, tokens, and Strava credentials.
--   5. 180-day automated retention job runs DELETE + VACUUM (FULL, ANALYZE)
--      outside a transaction using the maintenance role to physically purge
--      expired rows from disk.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS citext;

-- ----------------------------------------------------------------------------
-- 1. Database Roles (Least-Privilege RLS Separation)
-- ----------------------------------------------------------------------------
-- Migration/maintenance role (`stride_owner`) owns all objects and runs
-- migrations + the daily 180-day DELETE & VACUUM FULL job.
-- Runtime API role (`stride_app`) has NOBYPASSRLS so PostgreSQL enforces every
-- RLS policy regardless of application query bugs.
-- Password is set at container bootstrap via init script / env var.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stride_app') THEN
    CREATE ROLE stride_app NOINHERIT LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. RLS Context Helpers
-- ----------------------------------------------------------------------------
-- Every authenticated API request executes inside a transaction that sets:
--   SELECT set_config('app.current_user_id', '<uuid>', true);

CREATE OR REPLACE FUNCTION app_current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
$$;

-- ----------------------------------------------------------------------------
-- 3. Core Tables
-- ----------------------------------------------------------------------------

-- Pseudonymous user accounts (zero email / real name / PII)
CREATE TABLE users (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  username              citext      NOT NULL UNIQUE,
  display_name          text        NOT NULL,
  password_hash         text        NOT NULL,
  role                  text        NOT NULL DEFAULT 'member',
  primary_health_source text        NOT NULL DEFAULT 'none',
  last_synced_at        timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_users_username_fmt
    CHECK (char_length(username) BETWEEN 3 AND 32 AND username ~ '^[a-zA-Z0-9_.-]+$'),
  CONSTRAINT chk_users_display_name_len
    CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 40),
  CONSTRAINT chk_users_role
    CHECK (role IN ('member', 'admin')),
  CONSTRAINT chk_users_primary_source
    CHECK (primary_health_source IN ('none', 'healthkit', 'health_connect', 'strava', 'mock'))
);

-- Private invite codes (no open public registration)
CREATE TABLE invite_codes (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text        NOT NULL UNIQUE,
  label       text,
  created_by  uuid        REFERENCES users(id) ON DELETE SET NULL,
  max_uses    integer     NOT NULL DEFAULT 1,
  uses_count  integer     NOT NULL DEFAULT 0,
  expires_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_invite_codes_uses
    CHECK (max_uses > 0 AND uses_count >= 0 AND uses_count <= max_uses)
);

-- Rotating opaque refresh tokens (SHA-256 hashed; supports family reuse revocation)
CREATE TABLE refresh_tokens (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   text        NOT NULL UNIQUE,
  token_family uuid        NOT NULL,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_refresh_tokens_user ON refresh_tokens (user_id);
CREATE INDEX idx_refresh_tokens_expires ON refresh_tokens (expires_at);

-- Out-of-band admin-issued password reset tokens (zero email required)
CREATE TABLE password_reset_tokens (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text        NOT NULL UNIQUE,
  issued_by  uuid        REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_password_reset_tokens_expires ON password_reset_tokens (expires_at);

-- Optional Strava OAuth v3 credentials (encrypted at rest; zero athlete profile/activity data)
CREATE TABLE strava_connections (
  user_id                 uuid        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  strava_athlete_id       bigint      NOT NULL UNIQUE,
  access_token_enc        text        NOT NULL,
  refresh_token_enc       text        NOT NULL,
  expires_at              timestamptz NOT NULL,
  scope                   text        NOT NULL,
  allow_distance_fallback boolean     NOT NULL DEFAULT false,
  last_synced_at          timestamptz,
  connected_at            timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 4. Daily Activity Table — STRICTLY 7 COLUMNS ONLY
-- ----------------------------------------------------------------------------
-- Contains ONLY: id, user_id, activity_date, steps, distance_meters, source, synced_at.
-- No timestamps of walks, no GPS, no heart rate, no device metadata, no challenge_id.

CREATE TABLE daily_activity (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_date   date        NOT NULL,
  steps           integer     NOT NULL,
  distance_meters integer     NOT NULL,
  source          text        NOT NULL,
  synced_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_daily_activity_steps
    CHECK (steps >= 0 AND steps <= 100000),
  CONSTRAINT chk_daily_activity_distance
    CHECK (distance_meters >= 0 AND distance_meters <= 150000),
  CONSTRAINT chk_daily_activity_source
    CHECK (source IN ('healthkit', 'health_connect', 'strava', 'mock'))
);

-- Enforces at most one canonical daily total per user/date (prevents cross-source
-- double-counting) AND serves as a covering index on (user_id, activity_date) for
-- fast Index-Only Scans during challenge leaderboard aggregations.
CREATE UNIQUE INDEX uq_daily_activity_user_date
  ON daily_activity (user_id, activity_date)
  INCLUDE (steps, distance_meters, source, synced_at);

-- Accelerates the daily 180-day retention purge (`WHERE activity_date < ...`).
CREATE INDEX idx_daily_activity_date
  ON daily_activity (activity_date);

-- Server-side date sanity guard via trigger (avoids non-immutable CURRENT_DATE in CHECK):
-- Allows +1 day for UTC+14 timezones and rejects rows older than the 180-day retention window.
CREATE OR REPLACE FUNCTION guard_daily_activity_date()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.activity_date > (CURRENT_DATE + 1) THEN
    RAISE EXCEPTION 'activity_date % cannot be in the future beyond +1 day timezone buffer', NEW.activity_date
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.activity_date < (CURRENT_DATE - 180) THEN
    RAISE EXCEPTION 'activity_date % exceeds the 180-day retention window', NEW.activity_date
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_daily_activity_date_guard
  BEFORE INSERT OR UPDATE OF activity_date ON daily_activity
  FOR EACH ROW
  EXECUTE FUNCTION guard_daily_activity_date();

-- ----------------------------------------------------------------------------
-- 5. Challenges, Teams & Memberships
-- ----------------------------------------------------------------------------

CREATE TABLE challenges (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  title              text        NOT NULL,
  description        text,
  mode               text        NOT NULL,
  metric             text        NOT NULL,
  start_date         date        NOT NULL,
  end_date           date        NOT NULL,
  grace_period_hours integer     NOT NULL DEFAULT 48,
  target_value       bigint,
  is_team_based      boolean     NOT NULL DEFAULT false,
  join_code          text        NOT NULL UNIQUE,
  created_by         uuid        REFERENCES users(id) ON DELETE SET NULL,
  finalized_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_challenges_title_len
    CHECK (char_length(btrim(title)) BETWEEN 3 AND 100),
  CONSTRAINT chk_challenges_desc_len
    CHECK (description IS NULL OR char_length(description) <= 500),
  CONSTRAINT chk_challenges_mode
    CHECK (mode IN ('leaderboard', 'target', 'streak', 'group_goal')),
  CONSTRAINT chk_challenges_metric
    CHECK (metric IN ('steps', 'distance_meters')),
  CONSTRAINT chk_challenges_dates
    CHECK (end_date >= start_date AND (end_date - start_date) <= 180),
  CONSTRAINT chk_challenges_grace_hours
    CHECK (grace_period_hours BETWEEN 0 AND 72),
  CONSTRAINT chk_challenges_target_by_mode
    CHECK (
      (mode = 'leaderboard' AND target_value IS NULL)
      OR (mode IN ('target', 'streak', 'group_goal') AND target_value IS NOT NULL AND target_value > 0)
    )
);

CREATE INDEX idx_challenges_dates ON challenges (start_date, end_date);

-- Optional Teams / Departments scoped to a challenge (fair per-member averages)
CREATE TABLE challenge_teams (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id uuid        NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  name         text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_challenge_teams_name_len
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  CONSTRAINT uq_challenge_teams_challenge_name
    UNIQUE (challenge_id, name),
  -- Composite uniqueness enables same-challenge FK integrity from challenge_members
  CONSTRAINT uq_challenge_teams_id_challenge
    UNIQUE (id, challenge_id)
);

CREATE TABLE challenge_members (
  challenge_id uuid        NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id      uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id      uuid,
  role         text        NOT NULL DEFAULT 'participant',
  joined_at    timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (challenge_id, user_id),

  CONSTRAINT chk_challenge_members_role
    CHECK (role IN ('participant', 'organizer')),
  -- Guarantees a member's team always belongs to the same challenge; deleting a team
  -- cleanly detaches team_id without removing the participant (PostgreSQL 15+ syntax).
  CONSTRAINT fk_challenge_members_team_same_challenge
    FOREIGN KEY (team_id, challenge_id)
    REFERENCES challenge_teams (id, challenge_id)
    ON DELETE SET NULL (team_id)
);

-- Supports "my challenges" queries and RLS shared-challenge lookups
CREATE INDEX idx_challenge_members_user_challenge
  ON challenge_members (user_id, challenge_id);

-- Supports fast Team / Department average aggregations on large challenges (50-500 users)
CREATE INDEX idx_challenge_members_challenge_team
  ON challenge_members (challenge_id, team_id)
  WHERE team_id IS NOT NULL;

-- Locked standings frozen once a challenge's 24-48h grace period ends.
-- Purged automatically alongside daily_activity after 180 days (and on account delete).
CREATE TABLE challenge_final_standings (
  challenge_id     uuid        NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  user_id          uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id          uuid,
  rank             integer     NOT NULL CHECK (rank > 0),
  primary_score    bigint      NOT NULL CHECK (primary_score >= 0),
  secondary_score  bigint      NOT NULL DEFAULT 0 CHECK (secondary_score >= 0),
  completed        boolean     NOT NULL DEFAULT false,
  finalized_at     timestamptz NOT NULL DEFAULT now(),
  expires_at       date        NOT NULL,

  PRIMARY KEY (challenge_id, user_id),

  CONSTRAINT fk_final_standings_team
    FOREIGN KEY (team_id, challenge_id)
    REFERENCES challenge_teams (id, challenge_id)
    ON DELETE SET NULL (team_id)
);

CREATE INDEX idx_final_standings_challenge_rank
  ON challenge_final_standings (challenge_id, rank, user_id);

CREATE INDEX idx_final_standings_expires
  ON challenge_final_standings (expires_at);

-- ----------------------------------------------------------------------------
-- 6. SECURITY DEFINER Membership Helpers (Prevents RLS Infinite Recursion)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION is_challenge_member(
  p_challenge_id uuid,
  p_user_id      uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM challenge_members
    WHERE challenge_id = p_challenge_id
      AND user_id = p_user_id
  );
$$;

CREATE OR REPLACE FUNCTION is_challenge_organizer(
  p_challenge_id uuid,
  p_user_id      uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM challenge_members
    WHERE challenge_id = p_challenge_id
      AND user_id = p_user_id
      AND role = 'organizer'
  ) OR EXISTS (
    SELECT 1
    FROM users
    WHERE id = p_user_id
      AND role = 'admin'
  );
$$;

-- Core privacy boundary for `daily_activity` reads:
-- Viewer may only see Target's daily_activity rows for dates falling inside a
-- challenge that BOTH Viewer and Target actively belong to.
CREATE OR REPLACE FUNCTION shares_challenge_for_date(
  p_target_user_id uuid,
  p_viewer_user_id uuid,
  p_activity_date  date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM challenge_members cm_target
    INNER JOIN challenge_members cm_viewer
      ON cm_viewer.challenge_id = cm_target.challenge_id
    INNER JOIN challenges c
      ON c.id = cm_target.challenge_id
    WHERE cm_target.user_id = p_target_user_id
      AND cm_viewer.user_id = p_viewer_user_id
      AND p_activity_date BETWEEN c.start_date AND c.end_date
  );
$$;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (RLS) Policies
-- ----------------------------------------------------------------------------

-- 7a. daily_activity (Strict Privacy Boundary)
ALTER TABLE daily_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_activity FORCE ROW LEVEL SECURITY;

CREATE POLICY daily_activity_select_own_or_shared_challenge
  ON daily_activity
  FOR SELECT
  TO stride_app
  USING (
    user_id = app_current_user_id()
    OR shares_challenge_for_date(user_id, app_current_user_id(), activity_date)
  );

CREATE POLICY daily_activity_insert_own
  ON daily_activity
  FOR INSERT
  TO stride_app
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY daily_activity_update_own
  ON daily_activity
  FOR UPDATE
  TO stride_app
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY daily_activity_delete_own
  ON daily_activity
  FOR DELETE
  TO stride_app
  USING (user_id = app_current_user_id());

-- 7b. strava_connections (Strictly Self-Only — Even Admins Cannot Read Others' Tokens)
ALTER TABLE strava_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE strava_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY strava_connections_self_only
  ON strava_connections
  FOR ALL
  TO stride_app
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

-- 7c. challenge_members (Visible Only to Members of That Challenge)
ALTER TABLE challenge_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE challenge_members FORCE ROW LEVEL SECURITY;

CREATE POLICY challenge_members_select_same_challenge
  ON challenge_members
  FOR SELECT
  TO stride_app
  USING (
    user_id = app_current_user_id()
    OR is_challenge_member(challenge_id, app_current_user_id())
  );

CREATE POLICY challenge_members_insert_self_or_organizer
  ON challenge_members
  FOR INSERT
  TO stride_app
  WITH CHECK (
    user_id = app_current_user_id()
    OR is_challenge_organizer(challenge_id, app_current_user_id())
  );

CREATE POLICY challenge_members_update_self_or_organizer
  ON challenge_members
  FOR UPDATE
  TO stride_app
  USING (
    user_id = app_current_user_id()
    OR is_challenge_organizer(challenge_id, app_current_user_id())
  )
  WITH CHECK (
    user_id = app_current_user_id()
    OR is_challenge_organizer(challenge_id, app_current_user_id())
  );

CREATE POLICY challenge_members_delete_self_or_organizer
  ON challenge_members
  FOR DELETE
  TO stride_app
  USING (
    user_id = app_current_user_id()
    OR is_challenge_organizer(challenge_id, app_current_user_id())
  );

-- 7d. challenge_final_standings (Visible Only to Challenge Members)
ALTER TABLE challenge_final_standings ENABLE ROW LEVEL SECURITY;
ALTER TABLE challenge_final_standings FORCE ROW LEVEL SECURITY;

CREATE POLICY final_standings_select_members
  ON challenge_final_standings
  FOR SELECT
  TO stride_app
  USING (is_challenge_member(challenge_id, app_current_user_id()));

-- ----------------------------------------------------------------------------
-- 8. Privileges for Runtime Application Role (`stride_app`)
-- ----------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO stride_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  users,
  invite_codes,
  refresh_tokens,
  password_reset_tokens,
  strava_connections,
  daily_activity,
  challenges,
  challenge_teams,
  challenge_members
TO stride_app;

-- `stride_app` only reads final standings; the maintenance finalizer job writes them.
GRANT SELECT ON challenge_final_standings TO stride_app;

REVOKE ALL ON FUNCTION
  app_current_user_id(),
  is_challenge_member(uuid, uuid),
  is_challenge_organizer(uuid, uuid),
  shares_challenge_for_date(uuid, uuid, date)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app_current_user_id(),
  is_challenge_member(uuid, uuid),
  is_challenge_organizer(uuid, uuid),
  shares_challenge_for_date(uuid, uuid, date)
TO stride_app;

-- ----------------------------------------------------------------------------
-- 9. Reference: Daily 180-Day Retention & Physical Purge Statements
-- ----------------------------------------------------------------------------
-- Executed daily by apps/api/src/jobs/retention.ts on the `stride_owner`
-- maintenance connection (outside a transaction block so VACUUM FULL succeeds):
--
--   DELETE FROM daily_activity
--   WHERE activity_date < (CURRENT_DATE - INTERVAL '180 days')::date;
--
--   DELETE FROM challenge_final_standings
--   WHERE expires_at < CURRENT_DATE;
--
--   DELETE FROM refresh_tokens
--   WHERE expires_at < now() OR revoked_at < (now() - INTERVAL '7 days');
--
--   DELETE FROM password_reset_tokens
--   WHERE expires_at < now() OR used_at IS NOT NULL;
--
--   VACUUM (FULL, ANALYZE) daily_activity;
--   VACUUM (FULL, ANALYZE) challenge_final_standings;
