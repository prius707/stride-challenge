import {
  getChallengeLifecycle,
  type ActivitySource,
  type ChallengeMemberRole,
  type ChallengeMetric,
  type ChallengeMode,
  type CloudIntegrationProvider,
  type DailyActivityEntry,
  type DailyActivityRow,
  type PrimaryHealthSource,
  type UserRole,
} from '@stride/shared';
import type { Pool } from 'pg';
import { withUserContext } from './rls.js';
import {
  StoreError,
  type AppStore,
  type ChallengeMemberRecord,
  type ChallengeRecord,
  type ChallengeTeamRecord,
  type FinalStandingRecord,
  type FinalizeStandingInput,
  type InviteCodeRecord,
  type PasswordResetTokenRecord,
  type ProviderConnectionRecord,
  type PublicUser,
  type RefreshTokenRecord,
  type StravaConnectionRecord,
  type SyncActivityResult,
  type UserChallengeSummary,
  type UserDataExport,
  type UserRecord,
} from './store-types.js';

/**
 * Full step+distance health sources (`healthkit`, `health_connect`, `google_health`,
 * `garmin`, `withings`, `oura`, `polar`, `mock`) overwrite same-source rows and
 * distance-only `strava` rows. If two different full-step trackers report on the
 * same calendar day, they NEVER sum — the higher step count wins cleanly (matching
 * Stridekick's anti-double-counting rule).
 */
export const UPSERT_PRIMARY_ACTIVITY_SQL = `
  INSERT INTO daily_activity (user_id, activity_date, steps, distance_meters, source, synced_at)
  VALUES ($1, $2::date, $3, $4, $5, now())
  ON CONFLICT (user_id, activity_date)
  DO UPDATE SET
    steps = CASE
      WHEN daily_activity.source = EXCLUDED.source OR daily_activity.source = 'strava' THEN EXCLUDED.steps
      WHEN EXCLUDED.steps >= daily_activity.steps THEN EXCLUDED.steps
      ELSE daily_activity.steps
    END,
    distance_meters = CASE
      WHEN daily_activity.source = EXCLUDED.source OR daily_activity.source = 'strava' THEN EXCLUDED.distance_meters
      WHEN EXCLUDED.steps >= daily_activity.steps THEN EXCLUDED.distance_meters
      ELSE daily_activity.distance_meters
    END,
    source = CASE
      WHEN daily_activity.source = EXCLUDED.source OR daily_activity.source = 'strava' THEN EXCLUDED.source
      WHEN EXCLUDED.steps >= daily_activity.steps THEN EXCLUDED.source
      ELSE daily_activity.source
    END,
    synced_at = now()
`;

/**
 * Strict Strava UPSERT (`allow_distance_fallback = false`):
 * Never overwrites an existing `healthkit`, `health_connect`, or `mock` row.
 */
export const UPSERT_STRAVA_STRICT_SQL = `
  INSERT INTO daily_activity (user_id, activity_date, steps, distance_meters, source, synced_at)
  VALUES ($1, $2::date, 0, $3, 'strava', now())
  ON CONFLICT (user_id, activity_date)
  DO UPDATE SET
    distance_meters = EXCLUDED.distance_meters,
    synced_at = now()
  WHERE daily_activity.source = 'strava'
`;

/**
 * Optional Strava distance fallback UPSERT (`allow_distance_fallback = true`):
 * Never sums distances; keeps device `steps` and `source` intact while taking
 * `GREATEST(existing.distance_meters, strava_distance)`.
 */
export const UPSERT_STRAVA_FALLBACK_SQL = `
  INSERT INTO daily_activity (user_id, activity_date, steps, distance_meters, source, synced_at)
  VALUES ($1, $2::date, 0, $3, 'strava', now())
  ON CONFLICT (user_id, activity_date)
  DO UPDATE SET
    distance_meters = CASE
      WHEN daily_activity.source = 'strava' THEN EXCLUDED.distance_meters
      ELSE GREATEST(daily_activity.distance_meters, EXCLUDED.distance_meters)
    END,
    synced_at = now()
`;

interface PgErrorLike {
  code?: string;
  constraint?: string;
}

function isPgError(error: unknown): error is PgErrorLike {
  return typeof error === 'object' && error !== null && 'code' in error;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  return toIso(value);
}

interface RawUserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  primary_health_source: PrimaryHealthSource;
  last_synced_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapUser(row: RawUserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
    primaryHealthSource: row.primary_health_source,
    lastSyncedAt: toIsoOrNull(row.last_synced_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function toPublicUser(user: UserRecord): PublicUser {
  const { passwordHash: _ignored, ...rest } = user;
  return rest;
}

interface RawChallengeRow {
  id: string;
  title: string;
  description: string | null;
  mode: ChallengeMode;
  metric: ChallengeMetric;
  start_date: string;
  end_date: string;
  grace_period_hours: number;
  target_value: string | number | null;
  is_team_based: boolean;
  join_code: string;
  created_by: string | null;
  finalized_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapChallenge(row: RawChallengeRow): ChallengeRecord {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    mode: row.mode,
    metric: row.metric,
    startDate: row.start_date,
    endDate: row.end_date,
    gracePeriodHours: row.grace_period_hours,
    targetValue: row.target_value === null ? null : Number(row.target_value),
    isTeamBased: row.is_team_based,
    joinCode: row.join_code,
    createdBy: row.created_by,
    finalizedAt: toIsoOrNull(row.finalized_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

interface RawActivityRow {
  id: string;
  user_id: string;
  activity_date: string;
  steps: number;
  distance_meters: number;
  source: ActivitySource;
  synced_at: Date | string;
}

function mapActivityRow(row: RawActivityRow): DailyActivityRow {
  return {
    id: row.id,
    user_id: row.user_id,
    activity_date: row.activity_date,
    steps: row.steps,
    distance_meters: row.distance_meters,
    source: row.source,
    synced_at: toIso(row.synced_at),
  };
}

const CHALLENGE_SELECT_COLUMNS = `
  id, title, description, mode, metric,
  start_date::text AS start_date,
  end_date::text AS end_date,
  grace_period_hours, target_value, is_team_based,
  join_code, created_by, finalized_at, created_at, updated_at
`;

export class PostgresAppStore implements AppStore {
  constructor(
    private readonly appPool: Pool,
    private readonly ownerPool: Pool,
  ) {}

  async checkHealth(): Promise<boolean> {
    try {
      await this.appPool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async countAdmins(): Promise<number> {
    const res = await this.ownerPool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM users WHERE role = 'admin'",
    );
    return Number.parseInt(res.rows[0]?.count ?? '0', 10);
  }

  async createBootstrapAdmin(input: {
    username: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord> {
    const res = await this.ownerPool.query<RawUserRow>(
      `INSERT INTO users (username, display_name, password_hash, role)
       VALUES ($1, $2, $3, 'admin')
       RETURNING id, username, display_name, password_hash, role, primary_health_source, last_synced_at, created_at, updated_at`,
      [input.username, input.displayName, input.passwordHash],
    );
    return mapUser(res.rows[0]!);
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const res = await this.appPool.query<RawUserRow>(
      `SELECT id, username, display_name, password_hash, role, primary_health_source, last_synced_at, created_at, updated_at
       FROM users
       WHERE username = $1`,
      [username],
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const res = await this.appPool.query<RawUserRow>(
      `SELECT id, username, display_name, password_hash, role, primary_health_source, last_synced_at, created_at, updated_at
       FROM users
       WHERE id = $1`,
      [userId],
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async listUsersDirectory(): Promise<PublicUser[]> {
    const res = await this.appPool.query<RawUserRow>(
      `SELECT id, username, display_name, '' AS password_hash, role, primary_health_source, last_synced_at, created_at, updated_at
       FROM users
       ORDER BY created_at ASC`,
    );
    return res.rows.map((row) => toPublicUser(mapUser(row)));
  }

  async signupWithInvite(input: {
    inviteCode: string;
    username: string;
    displayName: string;
    passwordHash: string;
    now: Date;
  }): Promise<UserRecord> {
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');

      const inviteRes = await client.query<{ id: string }>(
        `UPDATE invite_codes
         SET uses_count = uses_count + 1
         WHERE code = $1
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > $2)
           AND uses_count < max_uses
         RETURNING id`,
        [input.inviteCode, input.now.toISOString()],
      );

      if (inviteRes.rows.length === 0) {
        throw new StoreError('INVALID_INVITE', 'Invite code is invalid, expired, revoked, or exhausted');
      }

      const userRes = await client.query<RawUserRow>(
        `INSERT INTO users (username, display_name, password_hash, role)
         VALUES ($1, $2, $3, 'member')
         RETURNING id, username, display_name, password_hash, role, primary_health_source, last_synced_at, created_at, updated_at`,
        [input.username, input.displayName, input.passwordHash],
      );

      await client.query('COMMIT');
      return mapUser(userRes.rows[0]!);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof StoreError) throw error;
      if (isPgError(error) && error.code === '23505') {
        throw new StoreError('USERNAME_TAKEN', 'Username is already taken');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateUserProfile(
    userId: string,
    patch: { displayName?: string; primaryHealthSource?: PrimaryHealthSource },
  ): Promise<PublicUser> {
    const res = await this.appPool.query<RawUserRow>(
      `UPDATE users
       SET display_name = COALESCE($2, display_name),
           primary_health_source = COALESCE($3, primary_health_source),
           updated_at = now()
       WHERE id = $1
       RETURNING id, username, display_name, '' AS password_hash, role, primary_health_source, last_synced_at, created_at, updated_at`,
      [userId, patch.displayName ?? null, patch.primaryHealthSource ?? null],
    );
    if (!res.rows[0]) {
      throw new StoreError('NOT_FOUND', 'User not found');
    }
    return toPublicUser(mapUser(res.rows[0]));
  }

  async updateUserPasswordAndRevokeSessions(
    userId: string,
    newPasswordHash: string,
    resetTokenId?: string,
  ): Promise<void> {
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1',
        [userId, newPasswordHash],
      );
      if (resetTokenId) {
        await client.query(
          'UPDATE password_reset_tokens SET used_at = now() WHERE id = $1',
          [resetTokenId],
        );
      }
      await client.query(
        'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async consumePasswordResetTokenAndUpdatePassword(input: {
    userId: string;
    tokenHash: string;
    newPasswordHash: string;
    now: Date;
  }): Promise<boolean> {
    const nowIso = input.now.toISOString();
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query<{ id: string }>(
        `UPDATE password_reset_tokens
         SET used_at = $3
         WHERE user_id = $1
           AND token_hash = $2
           AND used_at IS NULL
           AND expires_at > $3
         RETURNING id`,
        [input.userId, input.tokenHash, nowIso],
      );
      if (consumed.rows.length === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      await client.query(
        'UPDATE users SET password_hash = $2, updated_at = $3 WHERE id = $1',
        [input.userId, input.newPasswordHash, nowIso],
      );
      await client.query(
        'UPDATE refresh_tokens SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL',
        [input.userId, nowIso],
      );
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteUserCascade(userId: string): Promise<boolean> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{ id: string }>(
        'DELETE FROM users WHERE id = $1 RETURNING id',
        [userId],
      );
      return res.rows.length > 0;
    });
  }

  async createRefreshToken(input: {
    userId: string;
    tokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord> {
    const res = await this.appPool.query<{
      id: string;
      user_id: string;
      token_hash: string;
      token_family: string;
      expires_at: Date | string;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      `INSERT INTO refresh_tokens (user_id, token_hash, token_family, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, token_hash, token_family, expires_at, revoked_at, created_at`,
      [input.userId, input.tokenHash, input.tokenFamily, input.expiresAt.toISOString()],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      tokenFamily: row.token_family,
      expiresAt: toIso(row.expires_at),
      revokedAt: toIsoOrNull(row.revoked_at),
      createdAt: toIso(row.created_at),
    };
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const res = await this.appPool.query<{
      id: string;
      user_id: string;
      token_hash: string;
      token_family: string;
      expires_at: Date | string;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      `SELECT id, user_id, token_hash, token_family, expires_at, revoked_at, created_at
       FROM refresh_tokens
       WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      tokenFamily: row.token_family,
      expiresAt: toIso(row.expires_at),
      revokedAt: toIsoOrNull(row.revoked_at),
      createdAt: toIso(row.created_at),
    };
  }

  async rotateRefreshToken(input: {
    oldTokenId: string;
    userId: string;
    newTokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord | null> {
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      const revoked = await client.query<{ id: string }>(
        `UPDATE refresh_tokens
         SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [input.oldTokenId, input.userId],
      );
      if (revoked.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }
      const res = await client.query<{
        id: string;
        user_id: string;
        token_hash: string;
        token_family: string;
        expires_at: Date | string;
        revoked_at: Date | string | null;
        created_at: Date | string;
      }>(
        `INSERT INTO refresh_tokens (user_id, token_hash, token_family, expires_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, user_id, token_hash, token_family, expires_at, revoked_at, created_at`,
        [input.userId, input.newTokenHash, input.tokenFamily, input.expiresAt.toISOString()],
      );
      await client.query('COMMIT');
      const row = res.rows[0]!;
      return {
        id: row.id,
        userId: row.user_id,
        tokenHash: row.token_hash,
        tokenFamily: row.token_family,
        expiresAt: toIso(row.expires_at),
        revokedAt: toIsoOrNull(row.revoked_at),
        createdAt: toIso(row.created_at),
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokeRefreshTokenByHash(tokenHash: string): Promise<void> {
    await this.appPool.query(
      'UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
      [tokenHash],
    );
  }

  async revokeRefreshTokenFamily(tokenFamily: string): Promise<void> {
    await this.appPool.query(
      'UPDATE refresh_tokens SET revoked_at = now() WHERE token_family = $1 AND revoked_at IS NULL',
      [tokenFamily],
    );
  }

  async createInviteCode(input: {
    code: string;
    label: string | null;
    createdBy: string;
    maxUses: number;
    expiresAt: Date | null;
  }): Promise<InviteCodeRecord> {
    const res = await this.appPool.query<{
      id: string;
      code: string;
      label: string | null;
      created_by: string | null;
      max_uses: number;
      uses_count: number;
      expires_at: Date | string | null;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      `INSERT INTO invite_codes (code, label, created_by, max_uses, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, code, label, created_by, max_uses, uses_count, expires_at, revoked_at, created_at`,
      [
        input.code,
        input.label,
        input.createdBy,
        input.maxUses,
        input.expiresAt ? input.expiresAt.toISOString() : null,
      ],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      code: row.code,
      label: row.label,
      createdBy: row.created_by,
      maxUses: row.max_uses,
      usesCount: row.uses_count,
      expiresAt: toIsoOrNull(row.expires_at),
      revokedAt: toIsoOrNull(row.revoked_at),
      createdAt: toIso(row.created_at),
    };
  }

  async listInviteCodes(): Promise<InviteCodeRecord[]> {
    const res = await this.appPool.query<{
      id: string;
      code: string;
      label: string | null;
      created_by: string | null;
      max_uses: number;
      uses_count: number;
      expires_at: Date | string | null;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      `SELECT id, code, label, created_by, max_uses, uses_count, expires_at, revoked_at, created_at
       FROM invite_codes
       ORDER BY created_at DESC`,
    );
    return res.rows.map((row) => ({
      id: row.id,
      code: row.code,
      label: row.label,
      createdBy: row.created_by,
      maxUses: row.max_uses,
      usesCount: row.uses_count,
      expiresAt: toIsoOrNull(row.expires_at),
      revokedAt: toIsoOrNull(row.revoked_at),
      createdAt: toIso(row.created_at),
    }));
  }

  async revokeInviteCode(inviteId: string): Promise<InviteCodeRecord | null> {
    const res = await this.appPool.query<{
      id: string;
      code: string;
      label: string | null;
      created_by: string | null;
      max_uses: number;
      uses_count: number;
      expires_at: Date | string | null;
      revoked_at: Date | string | null;
      created_at: Date | string;
    }>(
      `UPDATE invite_codes
       SET revoked_at = COALESCE(revoked_at, now())
       WHERE id = $1
       RETURNING id, code, label, created_by, max_uses, uses_count, expires_at, revoked_at, created_at`,
      [inviteId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      code: row.code,
      label: row.label,
      createdBy: row.created_by,
      maxUses: row.max_uses,
      usesCount: row.uses_count,
      expiresAt: toIsoOrNull(row.expires_at),
      revokedAt: toIsoOrNull(row.revoked_at),
      createdAt: toIso(row.created_at),
    };
  }

  async createPasswordResetToken(input: {
    userId: string;
    tokenHash: string;
    issuedBy: string;
    expiresAt: Date;
  }): Promise<PasswordResetTokenRecord> {
    const res = await this.appPool.query<{
      id: string;
      user_id: string;
      token_hash: string;
      issued_by: string | null;
      expires_at: Date | string;
      used_at: Date | string | null;
      created_at: Date | string;
    }>(
      `INSERT INTO password_reset_tokens (user_id, token_hash, issued_by, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, token_hash, issued_by, expires_at, used_at, created_at`,
      [input.userId, input.tokenHash, input.issuedBy, input.expiresAt.toISOString()],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      issuedBy: row.issued_by,
      expiresAt: toIso(row.expires_at),
      usedAt: toIsoOrNull(row.used_at),
      createdAt: toIso(row.created_at),
    };
  }

  async findValidPasswordResetToken(
    userId: string,
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null> {
    const res = await this.appPool.query<{
      id: string;
      user_id: string;
      token_hash: string;
      issued_by: string | null;
      expires_at: Date | string;
      used_at: Date | string | null;
      created_at: Date | string;
    }>(
      `SELECT id, user_id, token_hash, issued_by, expires_at, used_at, created_at
       FROM password_reset_tokens
       WHERE user_id = $1
         AND token_hash = $2
         AND used_at IS NULL
         AND expires_at > $3`,
      [userId, tokenHash, now.toISOString()],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      tokenHash: row.token_hash,
      issuedBy: row.issued_by,
      expiresAt: toIso(row.expires_at),
      usedAt: toIsoOrNull(row.used_at),
      createdAt: toIso(row.created_at),
    };
  }

  async upsertDailyActivity(
    userId: string,
    source: ActivitySource,
    entries: readonly DailyActivityEntry[],
    options?: { allowDistanceFallback?: boolean },
  ): Promise<SyncActivityResult> {
    return withUserContext(this.appPool, userId, async (client) => {
      const acceptedDates: string[] = [];

      for (const entry of entries) {
        if (source === 'strava') {
          const sql = options?.allowDistanceFallback
            ? UPSERT_STRAVA_FALLBACK_SQL
            : UPSERT_STRAVA_STRICT_SQL;
          const res = await client.query(sql, [userId, entry.date, entry.distance_meters]);
          if ((res.rowCount ?? 0) > 0) {
            acceptedDates.push(entry.date);
          }
        } else {
          await client.query(UPSERT_PRIMARY_ACTIVITY_SQL, [
            userId,
            entry.date,
            entry.steps,
            entry.distance_meters,
            source,
          ]);
          acceptedDates.push(entry.date);
        }
      }

      const syncedRes = await client.query<{ synced_at: Date | string }>(
        `UPDATE users
         SET last_synced_at = now(),
             primary_health_source = CASE
               WHEN $2 <> 'strava' THEN $2
               WHEN primary_health_source = 'none' THEN $2
               ELSE primary_health_source
             END,
             updated_at = now()
         WHERE id = $1
         RETURNING last_synced_at AS synced_at`,
        [userId, source],
      );

      return {
        syncedCount: acceptedDates.length,
        syncedAt: syncedRes.rows[0] ? toIso(syncedRes.rows[0].synced_at) : new Date().toISOString(),
        acceptedDates,
      };
    });
  }

  async listUserActivity(
    userId: string,
    range?: { from?: string; to?: string },
  ): Promise<DailyActivityRow[]> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<RawActivityRow>(
        `SELECT id, user_id, activity_date::text AS activity_date, steps, distance_meters, source, synced_at
         FROM daily_activity
         WHERE user_id = $1
           AND ($2::date IS NULL OR activity_date >= $2::date)
           AND ($3::date IS NULL OR activity_date <= $3::date)
         ORDER BY activity_date DESC`,
        [userId, range?.from ?? null, range?.to ?? null],
      );
      return res.rows.map(mapActivityRow);
    });
  }

  async exportUserData(userId: string): Promise<UserDataExport | null> {
    return withUserContext(this.appPool, userId, async (client) => {
      const userRes = await client.query<RawUserRow>(
        `SELECT id, username, display_name, '' AS password_hash, role, primary_health_source, last_synced_at, created_at, updated_at
         FROM users
         WHERE id = $1`,
        [userId],
      );
      if (!userRes.rows[0]) return null;

      const stravaRes = await client.query<{ last_synced_at: Date | string | null }>(
        'SELECT last_synced_at FROM strava_connections WHERE user_id = $1',
        [userId],
      );

      const providersRes = await client.query<{
        provider: CloudIntegrationProvider;
        connected_at: Date | string;
        last_synced_at: Date | string | null;
      }>(
        `SELECT provider, connected_at, last_synced_at
         FROM provider_connections
         WHERE user_id = $1
         ORDER BY connected_at ASC`,
        [userId],
      );

      const membershipsRes = await client.query<{
        challenge_id: string;
        challenge_title: string;
        mode: ChallengeMode;
        metric: ChallengeMetric;
        start_date: string;
        end_date: string;
        role: ChallengeMemberRole;
        team_name: string | null;
        joined_at: Date | string;
      }>(
        `SELECT
           c.id AS challenge_id,
           c.title AS challenge_title,
           c.mode,
           c.metric,
           c.start_date::text AS start_date,
           c.end_date::text AS end_date,
           cm.role,
           ct.name AS team_name,
           cm.joined_at
         FROM challenge_members cm
         INNER JOIN challenges c ON c.id = cm.challenge_id
         LEFT JOIN challenge_teams ct ON ct.id = cm.team_id
         WHERE cm.user_id = $1
         ORDER BY cm.joined_at DESC`,
        [userId],
      );

      const activityRes = await client.query<RawActivityRow>(
        `SELECT id, user_id, activity_date::text AS activity_date, steps, distance_meters, source, synced_at
         FROM daily_activity
         WHERE user_id = $1
         ORDER BY activity_date DESC`,
        [userId],
      );

      return {
        exportedAt: new Date().toISOString(),
        account: toPublicUser(mapUser(userRes.rows[0])),
        strava: {
          connected: stravaRes.rows.length > 0,
          lastSyncedAt: stravaRes.rows[0] ? toIsoOrNull(stravaRes.rows[0].last_synced_at) : null,
        },
        connectedProviders: providersRes.rows.map((row) => ({
          provider: row.provider,
          connectedAt: toIso(row.connected_at),
          lastSyncedAt: toIsoOrNull(row.last_synced_at),
        })),
        memberships: membershipsRes.rows.map((row) => ({
          challengeId: row.challenge_id,
          challengeTitle: row.challenge_title,
          mode: row.mode,
          metric: row.metric,
          startDate: row.start_date,
          endDate: row.end_date,
          role: row.role,
          teamName: row.team_name,
          joinedAt: toIso(row.joined_at),
        })),
        dailyActivity: activityRes.rows.map(mapActivityRow),
      };
    });
  }

  async createChallenge(
    creatorUserId: string,
    input: {
      title: string;
      description: string | null;
      mode: ChallengeMode;
      metric: ChallengeMetric;
      startDate: string;
      endDate: string;
      gracePeriodHours: number;
      targetValue: number | null;
      isTeamBased: boolean;
      joinCode: string;
      teamNames?: string[];
    },
  ): Promise<{ challenge: ChallengeRecord; teams: ChallengeTeamRecord[] }> {
    return withUserContext(this.appPool, creatorUserId, async (client) => {
      const challengeRes = await client.query<RawChallengeRow>(
        `INSERT INTO challenges (
           title, description, mode, metric, start_date, end_date,
           grace_period_hours, target_value, is_team_based, join_code, created_by
         )
         VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, $11)
         RETURNING ${CHALLENGE_SELECT_COLUMNS}`,
        [
          input.title,
          input.description,
          input.mode,
          input.metric,
          input.startDate,
          input.endDate,
          input.gracePeriodHours,
          input.targetValue,
          input.isTeamBased,
          input.joinCode,
          creatorUserId,
        ],
      );
      const challenge = mapChallenge(challengeRes.rows[0]!);

      const teams: ChallengeTeamRecord[] = [];
      if (input.isTeamBased && input.teamNames && input.teamNames.length > 0) {
        const uniqueNames = [...new Set(input.teamNames.map((n) => n.trim()).filter(Boolean))];
        for (const teamName of uniqueNames) {
          const teamRes = await client.query<{
            id: string;
            challenge_id: string;
            name: string;
            created_at: Date | string;
          }>(
            `INSERT INTO challenge_teams (challenge_id, name)
             VALUES ($1, $2)
             RETURNING id, challenge_id, name, created_at`,
            [challenge.id, teamName],
          );
          const row = teamRes.rows[0]!;
          teams.push({
            id: row.id,
            challengeId: row.challenge_id,
            name: row.name,
            createdAt: toIso(row.created_at),
          });
        }
      }

      await client.query(
        `INSERT INTO challenge_members (challenge_id, user_id, team_id, role)
         VALUES ($1, $2, $3, 'organizer')`,
        [challenge.id, creatorUserId, teams[0]?.id ?? null],
      );

      return { challenge, teams };
    });
  }

  async listUserChallenges(userId: string): Promise<UserChallengeSummary[]> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<
        RawChallengeRow & {
          member_role: ChallengeMemberRole;
          member_team_id: string | null;
          member_joined_at: Date | string;
          member_count: string;
        }
      >(
        `SELECT
           c.id, c.title, c.description, c.mode, c.metric,
           c.start_date::text AS start_date,
           c.end_date::text AS end_date,
           c.grace_period_hours, c.target_value, c.is_team_based,
           c.join_code, c.created_by, c.finalized_at, c.created_at, c.updated_at,
           cm.role AS member_role,
           cm.team_id AS member_team_id,
           cm.joined_at AS member_joined_at,
           (SELECT COUNT(*)::text FROM challenge_members m2 WHERE m2.challenge_id = c.id) AS member_count
         FROM challenge_members cm
         INNER JOIN challenges c ON c.id = cm.challenge_id
         WHERE cm.user_id = $1
         ORDER BY c.start_date DESC, c.created_at DESC`,
        [userId],
      );

      return res.rows.map((row) => ({
        challenge: mapChallenge(row),
        membership: {
          role: row.member_role,
          teamId: row.member_team_id,
          joinedAt: toIso(row.member_joined_at),
        },
        memberCount: Number.parseInt(row.member_count, 10),
      }));
    });
  }

  async getChallengeDetailForMember(
    userId: string,
    challengeId: string,
  ): Promise<{
    challenge: ChallengeRecord;
    teams: ChallengeTeamRecord[];
    members: ChallengeMemberRecord[];
    currentMembership: ChallengeMemberRecord;
  } | null> {
    return withUserContext(this.appPool, userId, async (client) => {
      const challengeRes = await client.query<RawChallengeRow>(
        `SELECT ${CHALLENGE_SELECT_COLUMNS}
         FROM challenges
         WHERE id = $1`,
        [challengeId],
      );
      if (!challengeRes.rows[0]) return null;

      const membersRes = await client.query<{
        challenge_id: string;
        user_id: string;
        display_name: string;
        team_id: string | null;
        role: ChallengeMemberRole;
        joined_at: Date | string;
        last_synced_at: Date | string | null;
      }>(
        `SELECT
           cm.challenge_id,
           cm.user_id,
           u.display_name,
           cm.team_id,
           cm.role,
           cm.joined_at,
           u.last_synced_at
         FROM challenge_members cm
         INNER JOIN users u ON u.id = cm.user_id
         WHERE cm.challenge_id = $1
         ORDER BY cm.joined_at ASC, cm.user_id ASC`,
        [challengeId],
      );

      const members: ChallengeMemberRecord[] = membersRes.rows.map((row) => ({
        challengeId: row.challenge_id,
        userId: row.user_id,
        displayName: row.display_name,
        teamId: row.team_id,
        role: row.role,
        joinedAt: toIso(row.joined_at),
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
      }));

      const currentMembership = members.find((m) => m.userId === userId);
      if (!currentMembership) return null;

      const teamsRes = await client.query<{
        id: string;
        challenge_id: string;
        name: string;
        created_at: Date | string;
      }>(
        `SELECT id, challenge_id, name, created_at
         FROM challenge_teams
         WHERE challenge_id = $1
         ORDER BY name ASC`,
        [challengeId],
      );

      return {
        challenge: mapChallenge(challengeRes.rows[0]),
        teams: teamsRes.rows.map((row) => ({
          id: row.id,
          challengeId: row.challenge_id,
          name: row.name,
          createdAt: toIso(row.created_at),
        })),
        members,
        currentMembership,
      };
    });
  }

  async joinChallengeByCode(
    userId: string,
    joinCode: string,
    teamId: string | null,
    now: Date,
  ): Promise<{ challenge: ChallengeRecord; membership: ChallengeMemberRecord }> {
    return withUserContext(this.appPool, userId, async (client) => {
      const challengeRes = await client.query<RawChallengeRow>(
        `SELECT ${CHALLENGE_SELECT_COLUMNS}
         FROM challenges
         WHERE join_code = $1`,
        [joinCode],
      );
      if (!challengeRes.rows[0]) {
        throw new StoreError('NOT_FOUND', 'Challenge join code not found');
      }

      const challenge = mapChallenge(challengeRes.rows[0]);
      const lifecycle = getChallengeLifecycle(challenge, now);
      if (lifecycle.isLocked) {
        throw new StoreError('CHALLENGE_FINALIZED', 'Cannot join a finalized challenge');
      }

      if (teamId && !challenge.isTeamBased) {
        throw new StoreError('CONFLICT', 'This challenge does not use teams');
      }

      try {
        await client.query(
          `INSERT INTO challenge_members (challenge_id, user_id, team_id, role)
           VALUES ($1, $2, $3, 'participant')
           ON CONFLICT (challenge_id, user_id) DO NOTHING`,
          [challenge.id, userId, challenge.isTeamBased ? teamId : null],
        );
      } catch (error) {
        if (isPgError(error) && error.code === '23503') {
          throw new StoreError('NOT_FOUND', 'Selected team does not belong to this challenge');
        }
        throw error;
      }

      const memberRes = await client.query<{
        challenge_id: string;
        user_id: string;
        display_name: string;
        team_id: string | null;
        role: ChallengeMemberRole;
        joined_at: Date | string;
        last_synced_at: Date | string | null;
      }>(
        `SELECT cm.challenge_id, cm.user_id, u.display_name, cm.team_id, cm.role, cm.joined_at, u.last_synced_at
         FROM challenge_members cm
         INNER JOIN users u ON u.id = cm.user_id
         WHERE cm.challenge_id = $1 AND cm.user_id = $2`,
        [challenge.id, userId],
      );
      const row = memberRes.rows[0]!;
      return {
        challenge,
        membership: {
          challengeId: row.challenge_id,
          userId: row.user_id,
          displayName: row.display_name,
          teamId: row.team_id,
          role: row.role,
          joinedAt: toIso(row.joined_at),
          lastSyncedAt: toIsoOrNull(row.last_synced_at),
        },
      };
    });
  }

  async createChallengeTeam(
    actorUserId: string,
    challengeId: string,
    name: string,
  ): Promise<ChallengeTeamRecord> {
    return withUserContext(this.appPool, actorUserId, async (client) => {
      const checkRes = await client.query<{
        is_team_based: boolean;
        finalized_at: Date | string | null;
        is_org: boolean;
      }>(
        `SELECT
           c.is_team_based,
           c.finalized_at,
           is_challenge_organizer(c.id, $2) AS is_org
         FROM challenges c
         WHERE c.id = $1`,
        [challengeId, actorUserId],
      );
      const row = checkRes.rows[0];
      if (!row) throw new StoreError('NOT_FOUND', 'Challenge not found');
      if (!row.is_org) {
        throw new StoreError('FORBIDDEN', 'Only challenge organizers or admins can create teams');
      }
      if (!row.is_team_based) {
        throw new StoreError('CONFLICT', 'Teams are not enabled for this challenge');
      }
      if (row.finalized_at) {
        throw new StoreError('CHALLENGE_FINALIZED', 'Cannot add teams to a finalized challenge');
      }

      try {
        const res = await client.query<{
          id: string;
          challenge_id: string;
          name: string;
          created_at: Date | string;
        }>(
          `INSERT INTO challenge_teams (challenge_id, name)
           VALUES ($1, $2)
           RETURNING id, challenge_id, name, created_at`,
          [challengeId, name],
        );
        const created = res.rows[0]!;
        return {
          id: created.id,
          challengeId: created.challenge_id,
          name: created.name,
          createdAt: toIso(created.created_at),
        };
      } catch (error) {
        if (isPgError(error) && error.code === '23505') {
          throw new StoreError('CONFLICT', 'A team with that name already exists in this challenge');
        }
        throw error;
      }
    });
  }

  async assignMemberTeam(
    userId: string,
    challengeId: string,
    teamId: string | null,
    now: Date,
  ): Promise<ChallengeMemberRecord> {
    return withUserContext(this.appPool, userId, async (client) => {
      const challengeRes = await client.query<RawChallengeRow>(
        `SELECT ${CHALLENGE_SELECT_COLUMNS} FROM challenges WHERE id = $1`,
        [challengeId],
      );
      if (!challengeRes.rows[0]) {
        throw new StoreError('NOT_FOUND', 'Challenge not found');
      }
      const challenge = mapChallenge(challengeRes.rows[0]);
      if (!challenge.isTeamBased) {
        throw new StoreError('CONFLICT', 'This challenge does not use teams');
      }
      if (getChallengeLifecycle(challenge, now).isLocked) {
        throw new StoreError('CHALLENGE_FINALIZED', 'Cannot change teams after challenge is finalized');
      }

      try {
        const updateRes = await client.query<{
          challenge_id: string;
          user_id: string;
          team_id: string | null;
          role: ChallengeMemberRole;
          joined_at: Date | string;
        }>(
          `UPDATE challenge_members
           SET team_id = $3
           WHERE challenge_id = $1 AND user_id = $2
           RETURNING challenge_id, user_id, team_id, role, joined_at`,
          [challengeId, userId, teamId],
        );
        if (!updateRes.rows[0]) {
          throw new StoreError('FORBIDDEN', 'You are not a member of this challenge');
        }

        const userRes = await client.query<{
          display_name: string;
          last_synced_at: Date | string | null;
        }>('SELECT display_name, last_synced_at FROM users WHERE id = $1', [userId]);

        const updated = updateRes.rows[0];
        return {
          challengeId: updated.challenge_id,
          userId: updated.user_id,
          displayName: userRes.rows[0]?.display_name ?? '',
          teamId: updated.team_id,
          role: updated.role,
          joinedAt: toIso(updated.joined_at),
          lastSyncedAt: userRes.rows[0] ? toIsoOrNull(userRes.rows[0].last_synced_at) : null,
        };
      } catch (error) {
        if (error instanceof StoreError) throw error;
        if (isPgError(error) && error.code === '23503') {
          throw new StoreError('NOT_FOUND', 'Team does not belong to this challenge');
        }
        throw error;
      }
    });
  }

  async leaveChallenge(userId: string, challengeId: string): Promise<boolean> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{ user_id: string }>(
        'DELETE FROM challenge_members WHERE challenge_id = $1 AND user_id = $2 RETURNING user_id',
        [challengeId, userId],
      );
      return res.rows.length > 0;
    });
  }

  async getChallengeActivitiesForMember(
    viewerUserId: string,
    challengeId: string,
    startDate: string,
    endDate: string,
  ): Promise<DailyActivityRow[]> {
    return withUserContext(this.appPool, viewerUserId, async (client) => {
      const res = await client.query<RawActivityRow>(
        `SELECT
           id,
           user_id,
           activity_date::text AS activity_date,
           steps,
           distance_meters,
           source,
           synced_at
         FROM get_challenge_activities_for_member($1, $2::date, $3::date)`,
        [challengeId, startDate, endDate],
      );
      return res.rows.map(mapActivityRow);
    });
  }

  async getFinalStandingsForMember(
    viewerUserId: string,
    challengeId: string,
  ): Promise<FinalStandingRecord[]> {
    return withUserContext(this.appPool, viewerUserId, async (client) => {
      const res = await client.query<{
        challenge_id: string;
        user_id: string;
        display_name: string;
        team_id: string | null;
        rank: number;
        primary_score: string | number;
        secondary_score: string | number;
        completed: boolean;
        finalized_at: Date | string;
        expires_at: string;
        last_synced_at: Date | string | null;
      }>(
        `SELECT
           cfs.challenge_id,
           cfs.user_id,
           u.display_name,
           cfs.team_id,
           cfs.rank,
           cfs.primary_score,
           cfs.secondary_score,
           cfs.completed,
           cfs.finalized_at,
           cfs.expires_at::text AS expires_at,
           u.last_synced_at
         FROM challenge_final_standings cfs
         INNER JOIN users u ON u.id = cfs.user_id
         WHERE cfs.challenge_id = $1
         ORDER BY cfs.rank ASC, cfs.primary_score DESC, cfs.user_id ASC`,
        [challengeId],
      );

      return res.rows.map((row) => ({
        challengeId: row.challenge_id,
        userId: row.user_id,
        displayName: row.display_name,
        teamId: row.team_id,
        rank: row.rank,
        primaryScore: Number(row.primary_score),
        secondaryScore: Number(row.secondary_score),
        completed: row.completed,
        finalizedAt: toIso(row.finalized_at),
        expiresAt: row.expires_at,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
      }));
    });
  }

  async listUnfinalizedChallenges(): Promise<ChallengeRecord[]> {
    const res = await this.ownerPool.query<RawChallengeRow>(
      `SELECT ${CHALLENGE_SELECT_COLUMNS}
       FROM challenges
       WHERE finalized_at IS NULL
       ORDER BY end_date ASC`,
    );
    return res.rows.map(mapChallenge);
  }

  async getChallengeSnapshotInputsForFinalizer(challengeId: string): Promise<{
    members: ChallengeMemberRecord[];
    activities: DailyActivityRow[];
  }> {
    const challengeRes = await this.ownerPool.query<{ start_date: string; end_date: string }>(
      'SELECT start_date::text AS start_date, end_date::text AS end_date FROM challenges WHERE id = $1',
      [challengeId],
    );
    if (!challengeRes.rows[0]) {
      return { members: [], activities: [] };
    }

    const { start_date: startDate, end_date: endDate } = challengeRes.rows[0];
    const membersRes = await this.ownerPool.query<{
      challenge_id: string;
      user_id: string;
      display_name: string;
      team_id: string | null;
      role: ChallengeMemberRole;
      joined_at: Date | string;
      last_synced_at: Date | string | null;
    }>(
      `SELECT cm.challenge_id, cm.user_id, u.display_name, cm.team_id, cm.role, cm.joined_at, u.last_synced_at
       FROM challenge_members cm
       INNER JOIN users u ON u.id = cm.user_id
       WHERE cm.challenge_id = $1
       ORDER BY cm.joined_at ASC, cm.user_id ASC`,
      [challengeId],
    );

    const activitiesRes = await this.ownerPool.query<RawActivityRow>(
      `SELECT
         da.id, da.user_id, da.activity_date::text AS activity_date,
         da.steps, da.distance_meters, da.source, da.synced_at
       FROM daily_activity da
       INNER JOIN challenge_members cm
         ON cm.user_id = da.user_id
        AND cm.challenge_id = $1
       WHERE da.activity_date BETWEEN $2::date AND $3::date`,
      [challengeId, startDate, endDate],
    );

    return {
      members: membersRes.rows.map((row) => ({
        challengeId: row.challenge_id,
        userId: row.user_id,
        displayName: row.display_name,
        teamId: row.team_id,
        role: row.role,
        joinedAt: toIso(row.joined_at),
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
      })),
      activities: activitiesRes.rows.map(mapActivityRow),
    };
  }

  async saveFinalStandingsAndLockChallenge(
    challengeId: string,
    standings: readonly FinalizeStandingInput[],
    finalizedAt: Date,
  ): Promise<void> {
    const client = await this.ownerPool.connect();
    try {
      await client.query('BEGIN');

      for (const standing of standings) {
        await client.query(
          `INSERT INTO challenge_final_standings (
             challenge_id, user_id, team_id, rank, primary_score,
             secondary_score, completed, finalized_at, expires_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date)
           ON CONFLICT (challenge_id, user_id)
           DO UPDATE SET
             team_id = EXCLUDED.team_id,
             rank = EXCLUDED.rank,
             primary_score = EXCLUDED.primary_score,
             secondary_score = EXCLUDED.secondary_score,
             completed = EXCLUDED.completed,
             finalized_at = EXCLUDED.finalized_at,
             expires_at = EXCLUDED.expires_at`,
          [
            challengeId,
            standing.userId,
            standing.teamId,
            standing.rank,
            standing.primaryScore,
            standing.secondaryScore,
            standing.completed,
            finalizedAt.toISOString(),
            standing.expiresAt,
          ],
        );
      }

      await client.query(
        'UPDATE challenges SET finalized_at = $2, updated_at = now() WHERE id = $1 AND finalized_at IS NULL',
        [challengeId, finalizedAt.toISOString()],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getStravaConnection(userId: string): Promise<StravaConnectionRecord | null> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        strava_athlete_id: string | number;
        access_token_enc: string;
        refresh_token_enc: string;
        expires_at: Date | string;
        scope: string;
        allow_distance_fallback: boolean;
        last_synced_at: Date | string | null;
        connected_at: Date | string;
      }>(
        `SELECT user_id, strava_athlete_id, access_token_enc, refresh_token_enc,
                expires_at, scope, allow_distance_fallback, last_synced_at, connected_at
         FROM strava_connections
         WHERE user_id = $1`,
        [userId],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        userId: row.user_id,
        stravaAthleteId: Number(row.strava_athlete_id),
        accessTokenEnc: row.access_token_enc,
        refreshTokenEnc: row.refresh_token_enc,
        expiresAt: toIso(row.expires_at),
        scope: row.scope,
        allowDistanceFallback: row.allow_distance_fallback,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
        connectedAt: toIso(row.connected_at),
      };
    });
  }

  async upsertStravaConnection(input: {
    userId: string;
    stravaAthleteId: number;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
    scope: string;
  }): Promise<StravaConnectionRecord> {
    return withUserContext(this.appPool, input.userId, async (client) => {
      try {
        const res = await client.query<{
          user_id: string;
          strava_athlete_id: string | number;
          access_token_enc: string;
          refresh_token_enc: string;
          expires_at: Date | string;
          scope: string;
          allow_distance_fallback: boolean;
          last_synced_at: Date | string | null;
          connected_at: Date | string;
        }>(
          `INSERT INTO strava_connections (
             user_id, strava_athlete_id, access_token_enc, refresh_token_enc, expires_at, scope
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id)
           DO UPDATE SET
             strava_athlete_id = EXCLUDED.strava_athlete_id,
             access_token_enc = EXCLUDED.access_token_enc,
             refresh_token_enc = EXCLUDED.refresh_token_enc,
             expires_at = EXCLUDED.expires_at,
             scope = EXCLUDED.scope
           RETURNING user_id, strava_athlete_id, access_token_enc, refresh_token_enc,
                     expires_at, scope, allow_distance_fallback, last_synced_at, connected_at`,
          [
            input.userId,
            input.stravaAthleteId,
            input.accessTokenEnc,
            input.refreshTokenEnc,
            input.expiresAt.toISOString(),
            input.scope,
          ],
        );
        const row = res.rows[0]!;
        return {
          userId: row.user_id,
          stravaAthleteId: Number(row.strava_athlete_id),
          accessTokenEnc: row.access_token_enc,
          refreshTokenEnc: row.refresh_token_enc,
          expiresAt: toIso(row.expires_at),
          scope: row.scope,
          allowDistanceFallback: row.allow_distance_fallback,
          lastSyncedAt: toIsoOrNull(row.last_synced_at),
          connectedAt: toIso(row.connected_at),
        };
      } catch (error) {
        if (isPgError(error) && error.code === '23505') {
          throw new StoreError(
            'CONFLICT',
            'This Strava account is already connected to another user',
          );
        }
        throw error;
      }
    });
  }

  async updateStravaTokens(input: {
    userId: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
  }): Promise<void> {
    await withUserContext(this.appPool, input.userId, async (client) => {
      await client.query(
        `UPDATE strava_connections
         SET access_token_enc = $2,
             refresh_token_enc = $3,
             expires_at = $4
         WHERE user_id = $1`,
        [input.userId, input.accessTokenEnc, input.refreshTokenEnc, input.expiresAt.toISOString()],
      );
    });
  }

  async updateStravaSettings(
    userId: string,
    settings: { allowDistanceFallback: boolean },
  ): Promise<StravaConnectionRecord | null> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        strava_athlete_id: string | number;
        access_token_enc: string;
        refresh_token_enc: string;
        expires_at: Date | string;
        scope: string;
        allow_distance_fallback: boolean;
        last_synced_at: Date | string | null;
        connected_at: Date | string;
      }>(
        `UPDATE strava_connections
         SET allow_distance_fallback = $2
         WHERE user_id = $1
         RETURNING user_id, strava_athlete_id, access_token_enc, refresh_token_enc,
                   expires_at, scope, allow_distance_fallback, last_synced_at, connected_at`,
        [userId, settings.allowDistanceFallback],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        userId: row.user_id,
        stravaAthleteId: Number(row.strava_athlete_id),
        accessTokenEnc: row.access_token_enc,
        refreshTokenEnc: row.refresh_token_enc,
        expiresAt: toIso(row.expires_at),
        scope: row.scope,
        allowDistanceFallback: row.allow_distance_fallback,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
        connectedAt: toIso(row.connected_at),
      };
    });
  }

  async touchStravaLastSynced(userId: string, syncedAt: Date): Promise<void> {
    await withUserContext(this.appPool, userId, async (client) => {
      await client.query(
        'UPDATE strava_connections SET last_synced_at = $2 WHERE user_id = $1',
        [userId, syncedAt.toISOString()],
      );
    });
  }

  async deleteStravaConnection(userId: string): Promise<boolean> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{ user_id: string }>(
        'DELETE FROM strava_connections WHERE user_id = $1 RETURNING user_id',
        [userId],
      );
      return res.rows.length > 0;
    });
  }

  async listProviderConnections(userId: string): Promise<ProviderConnectionRecord[]> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        provider: CloudIntegrationProvider;
        external_user_id: string | null;
        access_token_enc: string | null;
        refresh_token_enc: string | null;
        api_key_enc: string | null;
        expires_at: Date | string | null;
        scope: string | null;
        last_synced_at: Date | string | null;
        connected_at: Date | string;
      }>(
        `SELECT user_id, provider, external_user_id, access_token_enc, refresh_token_enc,
                api_key_enc, expires_at, scope, last_synced_at, connected_at
         FROM provider_connections
         WHERE user_id = $1
         ORDER BY provider ASC`,
        [userId],
      );
      return res.rows.map((row) => ({
        userId: row.user_id,
        provider: row.provider,
        externalUserId: row.external_user_id,
        accessTokenEnc: row.access_token_enc,
        refreshTokenEnc: row.refresh_token_enc,
        apiKeyEnc: row.api_key_enc,
        expiresAt: toIsoOrNull(row.expires_at),
        scope: row.scope,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
        connectedAt: toIso(row.connected_at),
      }));
    });
  }

  async getProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<ProviderConnectionRecord | null> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        provider: CloudIntegrationProvider;
        external_user_id: string | null;
        access_token_enc: string | null;
        refresh_token_enc: string | null;
        api_key_enc: string | null;
        expires_at: Date | string | null;
        scope: string | null;
        last_synced_at: Date | string | null;
        connected_at: Date | string;
      }>(
        `SELECT user_id, provider, external_user_id, access_token_enc, refresh_token_enc,
                api_key_enc, expires_at, scope, last_synced_at, connected_at
         FROM provider_connections
         WHERE user_id = $1 AND provider = $2`,
        [userId, provider],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        userId: row.user_id,
        provider: row.provider,
        externalUserId: row.external_user_id,
        accessTokenEnc: row.access_token_enc,
        refreshTokenEnc: row.refresh_token_enc,
        apiKeyEnc: row.api_key_enc,
        expiresAt: toIsoOrNull(row.expires_at),
        scope: row.scope,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
        connectedAt: toIso(row.connected_at),
      };
    });
  }

  async upsertProviderConnection(input: {
    userId: string;
    provider: CloudIntegrationProvider;
    externalUserId?: string | null;
    accessTokenEnc?: string | null;
    refreshTokenEnc?: string | null;
    apiKeyEnc?: string | null;
    expiresAt?: Date | null;
    scope?: string | null;
  }): Promise<ProviderConnectionRecord> {
    return withUserContext(this.appPool, input.userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        provider: CloudIntegrationProvider;
        external_user_id: string | null;
        access_token_enc: string | null;
        refresh_token_enc: string | null;
        api_key_enc: string | null;
        expires_at: Date | string | null;
        scope: string | null;
        last_synced_at: Date | string | null;
        connected_at: Date | string;
      }>(
        `INSERT INTO provider_connections (
           user_id, provider, external_user_id, access_token_enc,
           refresh_token_enc, api_key_enc, expires_at, scope
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (user_id, provider)
         DO UPDATE SET
           external_user_id = COALESCE(EXCLUDED.external_user_id, provider_connections.external_user_id),
           access_token_enc = COALESCE(EXCLUDED.access_token_enc, provider_connections.access_token_enc),
           refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, provider_connections.refresh_token_enc),
           api_key_enc = COALESCE(EXCLUDED.api_key_enc, provider_connections.api_key_enc),
           expires_at = COALESCE(EXCLUDED.expires_at, provider_connections.expires_at),
           scope = COALESCE(EXCLUDED.scope, provider_connections.scope)
         RETURNING user_id, provider, external_user_id, access_token_enc, refresh_token_enc,
                   api_key_enc, expires_at, scope, last_synced_at, connected_at`,
        [
          input.userId,
          input.provider,
          input.externalUserId ?? null,
          input.accessTokenEnc ?? null,
          input.refreshTokenEnc ?? null,
          input.apiKeyEnc ?? null,
          input.expiresAt ? input.expiresAt.toISOString() : null,
          input.scope ?? null,
        ],
      );
      const row = res.rows[0]!;
      return {
        userId: row.user_id,
        provider: row.provider,
        externalUserId: row.external_user_id,
        accessTokenEnc: row.access_token_enc,
        refreshTokenEnc: row.refresh_token_enc,
        apiKeyEnc: row.api_key_enc,
        expiresAt: toIsoOrNull(row.expires_at),
        scope: row.scope,
        lastSyncedAt: toIsoOrNull(row.last_synced_at),
        connectedAt: toIso(row.connected_at),
      };
    });
  }

  async touchProviderLastSynced(
    userId: string,
    provider: CloudIntegrationProvider,
    syncedAt: Date,
  ): Promise<void> {
    await withUserContext(this.appPool, userId, async (client) => {
      await client.query(
        'UPDATE provider_connections SET last_synced_at = $3 WHERE user_id = $1 AND provider = $2',
        [userId, provider, syncedAt.toISOString()],
      );
    });
  }

  async deleteProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<boolean> {
    return withUserContext(this.appPool, userId, async (client) => {
      const res = await client.query<{ user_id: string }>(
        'DELETE FROM provider_connections WHERE user_id = $1 AND provider = $2 RETURNING user_id',
        [userId, provider],
      );
      return res.rows.length > 0;
    });
  }
}
