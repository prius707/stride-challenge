import { afterEach, describe, expect, it } from 'vitest';
import {
  runRetentionPurge,
  type RetentionClientLike,
  type RetentionQueryResult,
} from '../src/jobs/retention.js';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Security Hardening (CORS, Helmet, Body Limit & Rate Limiting)', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('enforces CORS allowlist, Helmet headers, and 64 KB body ceiling', async () => {
    ctx = await createTestApp();

    const allowed = await ctx.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/health',
      headers: {
        origin: 'https://prius707.github.io',
        'access-control-request-method': 'GET',
      },
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://prius707.github.io');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');

    const disallowed = await ctx.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/health',
      headers: {
        origin: 'https://evil-site.example',
        'access-control-request-method': 'GET',
      },
    });
    expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();

    // Body > 64 KB is rejected with 413
    const oversized = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'a', password: 'x'.repeat(70_000) }),
    });
    expect(oversized.statusCode).toBe(413);
  });

  it('rate-limits auth per client IP behind reverse proxy and sync per user token', async () => {
    ctx = await createTestApp({
      RATE_LIMIT_AUTH_MAX: '2',
      RATE_LIMIT_SYNC_MAX: '2',
    });

    const userA = await ctx.createInviteAndSignup({
      username: 'user_a',
      displayName: 'User A',
      ip: '198.51.100.1',
    });
    const userB = await ctx.createInviteAndSignup({
      username: 'user_b',
      displayName: 'User B',
      ip: '198.51.100.2',
    });

    // 1. Auth rate limit: 2 attempts allowed from IP 203.0.113.9, 3rd returns 429
    for (let i = 0; i < 2; i += 1) {
      const attempt = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.9' },
        payload: { username: 'nonexistent', password: 'wrong-password' },
      });
      expect(attempt.statusCode).toBe(401);
    }

    const blockedAuth = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'x-forwarded-for': '203.0.113.9' },
      payload: { username: 'nonexistent', password: 'wrong-password' },
    });
    expect(blockedAuth.statusCode).toBe(429);
    expect(blockedAuth.json().error).toBe('RATE_LIMIT_EXCEEDED');

    // 2. Sync rate limit: User A and User B share the exact same office NAT IP,
    // yet User A hitting 429 does NOT block User B!
    const sharedOfficeIp = '192.0.2.50';
    for (let i = 0; i < 2; i += 1) {
      const syncA = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/activity/sync',
        headers: {
          authorization: `Bearer ${userA.accessToken}`,
          'x-forwarded-for': sharedOfficeIp,
        },
        payload: {
          source: 'healthkit',
          entries: [{ date: '2026-12-25', steps: 5_000, distance_meters: 3_500 }],
        },
      });
      expect(syncA.statusCode).toBe(200);
    }

    const blockedSyncA = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: {
        authorization: `Bearer ${userA.accessToken}`,
        'x-forwarded-for': sharedOfficeIp,
      },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-25', steps: 5_100, distance_meters: 3_600 }],
      },
    });
    expect(blockedSyncA.statusCode).toBe(429);

    const allowedSyncB = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: {
        authorization: `Bearer ${userB.accessToken}`,
        'x-forwarded-for': sharedOfficeIp,
      },
      payload: {
        source: 'health_connect',
        entries: [{ date: '2026-12-25', steps: 6_000, distance_meters: 4_200 }],
      },
    });
    expect(allowedSyncB.statusCode).toBe(200);
  });
});

describe('180-Day Automated Retention Purge & VACUUM FULL Job', () => {
  it('deletes rows strictly older than 180 days, preserves boundary rows, and runs VACUUM FULL outside any transaction', async () => {
    // Simulated table state around 2026-12-25 (180 days earlier = 2026-06-28)
    let activityDates = [
      '2026-06-27', // 181 days old -> MUST be deleted
      '2026-06-28', // exactly 180 days old -> MUST be retained
      '2026-12-25', // today -> MUST be retained
    ];
    let standingExpiries = [
      '2026-12-24', // expired yesterday -> MUST be deleted
      '2026-12-25', // expires today (not `<`) -> MUST be retained
      '2027-06-01', // future -> MUST be retained
    ];

    const executedStatements: string[] = [];

    const fakeClient: RetentionClientLike = {
      async query(text: string, values?: readonly unknown[]): Promise<RetentionQueryResult> {
        const sql = text.trim();
        executedStatements.push(sql);

        if (sql.startsWith('DELETE FROM daily_activity')) {
          const cutoff = values![0] as string;
          const before = activityDates.length;
          activityDates = activityDates.filter((d) => d >= cutoff);
          return { rowCount: before - activityDates.length };
        }
        if (sql.startsWith('DELETE FROM challenge_final_standings')) {
          const refDate = values![0] as string;
          const before = standingExpiries.length;
          standingExpiries = standingExpiries.filter((d) => d >= refDate);
          return { rowCount: before - standingExpiries.length };
        }
        if (sql.startsWith('DELETE FROM refresh_tokens')) {
          return { rowCount: 4 };
        }
        if (sql.startsWith('DELETE FROM password_reset_tokens')) {
          return { rowCount: 2 };
        }
        return { rowCount: 0 };
      },
    };

    const result = await runRetentionPurge(fakeClient, {
      retentionDays: 180,
      referenceDateUtc: '2026-12-25',
    });

    expect(result).toEqual({
      referenceDateUtc: '2026-12-25',
      cutoffDate: '2026-06-28',
      retentionDays: 180,
      deletedActivityRows: 1,
      deletedStandingRows: 1,
      deletedRefreshTokens: 4,
      deletedResetTokens: 2,
      vacuumedTables: ['daily_activity', 'challenge_final_standings'],
    });

    expect(activityDates).toEqual(['2026-06-28', '2026-12-25']);
    expect(standingExpiries).toEqual(['2026-12-25', '2027-06-01']);

    // Verify VACUUM (FULL, ANALYZE) ran on both metric tables AFTER deletes and NEVER inside BEGIN/COMMIT
    expect(executedStatements).not.toContain('BEGIN');
    expect(executedStatements).not.toContain('COMMIT');
    const deleteActivityIdx = executedStatements.findIndex((s) =>
      s.startsWith('DELETE FROM daily_activity'),
    );
    const vacuumActivityIdx = executedStatements.indexOf('VACUUM (FULL, ANALYZE) daily_activity');
    const vacuumStandingsIdx = executedStatements.indexOf(
      'VACUUM (FULL, ANALYZE) challenge_final_standings',
    );
    expect(vacuumActivityIdx).toBeGreaterThan(deleteActivityIdx);
    expect(vacuumStandingsIdx).toBeGreaterThan(deleteActivityIdx);
  });
});
