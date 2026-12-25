-- ============================================================================
-- Migration 0004: Index refresh_tokens(token_family) for family revocation
-- ============================================================================
-- revokeRefreshTokenFamily() updates active tokens by token_family:
--   UPDATE refresh_tokens SET revoked_at = now()
--   WHERE token_family = $1 AND revoked_at IS NULL
-- Adding a partial index on (token_family) WHERE revoked_at IS NULL avoids a
-- sequential scan during reuse-detection family revocation.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_active
  ON refresh_tokens (token_family)
  WHERE revoked_at IS NULL;
