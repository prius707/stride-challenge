-- ============================================================================
-- Migration 0002: Unified Cloud Health Integrations (Stridekick Parity)
-- ============================================================================
-- Adds support for cloud-synced step & distance providers alongside Apple Health
-- (HealthKit), Google Health Connect, and optional Strava:
--   - google_health (Google Health API v4 — covers Fitbit, Pixel Watch & Google Health)
--   - garmin        (Garmin Connect Personal API Key — covers all Garmin watches)
--   - withings      (Withings Public Health Data API v2)
--   - oura          (Oura Cloud API v2)
--   - polar         (Polar AccessLink v3)
--
-- Privacy Invariants Preserved:
--   1. `daily_activity` STILL contains strictly the 7 original columns.
--   2. `provider_connections` stores ONLY AES-256-GCM encrypted credentials and
--      opaque external IDs (zero athlete names, emails, or health payloads).
--   3. `provider_connections` enforces ENABLE + FORCE ROW LEVEL SECURITY
--      strictly self-only under `stride_app`, and ON DELETE CASCADE on user delete.
-- ============================================================================

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS chk_users_primary_source;

ALTER TABLE users
  ADD CONSTRAINT chk_users_primary_source
  CHECK (
    primary_health_source IN (
      'none',
      'healthkit',
      'health_connect',
      'google_health',
      'garmin',
      'withings',
      'oura',
      'polar',
      'strava',
      'mock'
    )
  );

ALTER TABLE daily_activity
  DROP CONSTRAINT IF EXISTS chk_daily_activity_source;

ALTER TABLE daily_activity
  ADD CONSTRAINT chk_daily_activity_source
  CHECK (
    source IN (
      'healthkit',
      'health_connect',
      'google_health',
      'garmin',
      'withings',
      'oura',
      'polar',
      'strava',
      'mock'
    )
  );

CREATE TABLE provider_connections (
  user_id           uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider          text        NOT NULL,
  external_user_id  text,
  access_token_enc  text,
  refresh_token_enc text,
  api_key_enc       text,
  expires_at        timestamptz,
  scope             text,
  last_synced_at    timestamptz,
  connected_at      timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, provider),

  CONSTRAINT chk_provider_connections_provider
    CHECK (provider IN ('google_health', 'garmin', 'withings', 'oura', 'polar'))
);

ALTER TABLE provider_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_connections FORCE ROW LEVEL SECURITY;

CREATE POLICY provider_connections_self_only
  ON provider_connections
  FOR ALL
  TO stride_app
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON provider_connections TO stride_app;
