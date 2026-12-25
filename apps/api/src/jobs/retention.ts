import { RETENTION_DAYS, addCalendarDays, formatUtcCalendarDate } from '@stride/shared';
import { Cron } from 'croner';
import type { Pool } from 'pg';
import type { ApiConfig } from '../config/env.js';

export interface RetentionQueryResult {
  rowCount: number | null;
}

export interface RetentionClientLike {
  query(text: string, values?: readonly unknown[]): Promise<RetentionQueryResult>;
}

export interface RetentionPurgeOptions {
  retentionDays?: number;
  referenceDateUtc?: string;
}

export interface RetentionPurgeResult {
  referenceDateUtc: string;
  cutoffDate: string;
  retentionDays: number;
  deletedActivityRows: number;
  deletedStandingRows: number;
  deletedRefreshTokens: number;
  deletedResetTokens: number;
  vacuumedTables: string[];
}

export interface LoggerLike {
  info(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

/**
 * Permanently deletes all `daily_activity` rows older than `retentionDays` (default 180),
 * purges expired `challenge_final_standings` and expired auth tokens, then executes
 * `VACUUM (FULL, ANALYZE)` outside any transaction block so deleted rows are physically
 * rewritten and purged from disk.
 *
 * MUST be executed using the privileged maintenance role (`stride_owner`).
 */
export async function runRetentionPurge(
  client: RetentionClientLike,
  options: RetentionPurgeOptions = {},
): Promise<RetentionPurgeResult> {
  const retentionDays = options.retentionDays ?? RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw new RangeError(`retentionDays must be a positive integer, received ${retentionDays}`);
  }

  const referenceDateUtc = options.referenceDateUtc ?? formatUtcCalendarDate(new Date());
  const cutoffDate = addCalendarDays(referenceDateUtc, -retentionDays);

  const activityRes = await client.query(
    'DELETE FROM daily_activity WHERE activity_date < $1::date',
    [cutoffDate],
  );

  const standingsRes = await client.query(
    'DELETE FROM challenge_final_standings WHERE expires_at < $1::date',
    [referenceDateUtc],
  );

  const refreshRes = await client.query(
    "DELETE FROM refresh_tokens WHERE expires_at < now() OR revoked_at < (now() - INTERVAL '7 days')",
  );

  const resetRes = await client.query(
    'DELETE FROM password_reset_tokens WHERE expires_at < now() OR used_at IS NOT NULL',
  );

  // VACUUM FULL cannot execute inside a transaction block; each statement runs auto-committed.
  await client.query('VACUUM (FULL, ANALYZE) daily_activity');
  await client.query('VACUUM (FULL, ANALYZE) challenge_final_standings');

  return {
    referenceDateUtc,
    cutoffDate,
    retentionDays,
    deletedActivityRows: activityRes.rowCount ?? 0,
    deletedStandingRows: standingsRes.rowCount ?? 0,
    deletedRefreshTokens: refreshRes.rowCount ?? 0,
    deletedResetTokens: resetRes.rowCount ?? 0,
    vacuumedTables: ['daily_activity', 'challenge_final_standings'],
  };
}

export function scheduleRetentionJob(
  ownerPool: Pick<Pool, 'connect'>,
  config: Pick<ApiConfig, 'retentionDays' | 'retentionCronUtc'>,
  logger: LoggerLike,
): Cron {
  return new Cron(
    config.retentionCronUtc,
    { timezone: 'UTC', protect: true },
    async () => {
      const client = await ownerPool.connect();
      try {
        const result = await runRetentionPurge(client, {
          retentionDays: config.retentionDays,
        });
        logger.info({ retention: result }, 'Completed daily 180-day retention purge and VACUUM FULL');
      } catch (error) {
        logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          'Daily retention purge job failed',
        );
      } finally {
        client.release();
      }
    },
  );
}
