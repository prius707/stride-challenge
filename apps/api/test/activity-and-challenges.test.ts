import { afterEach, describe, expect, it } from 'vitest';
import {
  UPSERT_PRIMARY_ACTIVITY_SQL,
  UPSERT_STRAVA_FALLBACK_SQL,
  UPSERT_STRAVA_STRICT_SQL,
} from '../src/db/postgres-store.js';
import { finalizeExpiredChallenges } from '../src/jobs/finalize.js';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Activity Sync, Source Precedence, Challenges, Teams & Finalizer', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('validates 14-day backfill sync strictly and guards mock/strava sources and date boundaries', async () => {
    ctx = await createTestApp({ ALLOW_MOCK_SOURCE: 'false' }, new Date('2026-12-25T12:00:00Z'));
    const user = await ctx.createInviteAndSignup({
      username: 'syncer',
      displayName: 'Syncer',
    });

    // Rejects extra health metadata (heartRate)
    const extraField = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-25', steps: 8_000, distance_meters: 6_000, heartRate: 68 }],
      },
    });
    expect(extraField.statusCode).toBe(400);

    // Rejects impossible single-day spike (> 100,000 steps)
    const spike = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-25', steps: 150_000, distance_meters: 60_000 }],
      },
    });
    expect(spike.statusCode).toBe(400);

    // Rejects future date beyond +1 day timezone buffer (`2026-12-27`)
    const tooFuture = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-27', steps: 5_000, distance_meters: 3_500 }],
      },
    });
    expect(tooFuture.statusCode).toBe(400);
    expect(tooFuture.json().error).toBe('INVALID_ACTIVITY_DATE');

    // Accepts +1 day timezone buffer (`2026-12-26`)
    const tzPlusOne = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'health_connect',
        entries: [{ date: '2026-12-26', steps: 5_000, distance_meters: 3_500 }],
      },
    });
    expect(tzPlusOne.statusCode).toBe(200);

    // Rejects date older than 180-day retention window
    const expiredDate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-06-01', steps: 5_000, distance_meters: 3_500 }],
      },
    });
    expect(expiredDate.statusCode).toBe(400);

    // Blocks `mock` source when ALLOW_MOCK_SOURCE=false
    const mockBlocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'mock',
        entries: [{ date: '2026-12-25', steps: 7_000, distance_meters: 5_000 }],
      },
    });
    expect(mockBlocked.statusCode).toBe(403);
    expect(mockBlocked.json().error).toBe('MOCK_SOURCE_DISABLED');

    // Blocks `strava` from client device sync endpoint
    const stravaClient = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'strava',
        entries: [{ date: '2026-12-25', steps: 0, distance_meters: 5_000 }],
      },
    });
    expect(stravaClient.statusCode).toBe(400);
  });

  it('enforces cross-source double-count prevention (device overrides Strava; Strava never sums)', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({ username: 'hybrid', displayName: 'Hybrid' });

    // SQL template sanity checks for production Postgres store
    expect(UPSERT_PRIMARY_ACTIVITY_SQL).toContain('ON CONFLICT (user_id, activity_date)');
    expect(UPSERT_STRAVA_STRICT_SQL).toContain("WHERE daily_activity.source = 'strava'");
    expect(UPSERT_STRAVA_FALLBACK_SQL).toContain(
      'GREATEST(daily_activity.distance_meters, EXCLUDED.distance_meters)',
    );

    // 1. Strava writes first on Dec 24
    await ctx.store.upsertDailyActivity(user.userId, 'strava', [
      { date: '2026-12-24', steps: 0, distance_meters: 5_000 },
    ]);
    // 2. HealthKit backfills Dec 24 -> overwrites Strava completely
    await ctx.store.upsertDailyActivity(user.userId, 'healthkit', [
      { date: '2026-12-24', steps: 9_000, distance_meters: 6_400 },
    ]);
    let rows = await ctx.store.listUserActivity(user.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'healthkit',
      steps: 9_000,
      distance_meters: 6_400,
    });

    // 3. Strava strict sync (default) on Dec 24 does NOT overwrite HealthKit
    const strictRes = await ctx.store.upsertDailyActivity(
      user.userId,
      'strava',
      [{ date: '2026-12-24', steps: 0, distance_meters: 10_000 }],
      { allowDistanceFallback: false },
    );
    expect(strictRes.syncedCount).toBe(0);
    rows = await ctx.store.listUserActivity(user.userId);
    expect(rows[0]).toMatchObject({
      source: 'healthkit',
      steps: 9_000,
      distance_meters: 6_400,
    });

    // 4. Optional Strava fallback takes GREATEST without summing and keeps device steps & source
    await ctx.store.upsertDailyActivity(
      user.userId,
      'strava',
      [{ date: '2026-12-24', steps: 0, distance_meters: 10_000 }],
      { allowDistanceFallback: true },
    );
    rows = await ctx.store.listUserActivity(user.userId);
    expect(rows[0]).toMatchObject({
      source: 'healthkit',
      steps: 9_000,
      distance_meters: 10_000, // GREATEST(6400, 10000), NOT 16400
    });
  });

  it('supports paginated 30-user leaderboards with pinned self-rank, team averages, and RLS isolation', async () => {
    ctx = await createTestApp({}, new Date('2026-12-25T12:00:00Z'));

    const organizer = await ctx.createInviteAndSignup({
      username: 'org_user',
      displayName: 'Organizer',
    });
    const outsider = await ctx.createInviteAndSignup({
      username: 'outsider',
      displayName: 'Outsider',
    });

    // Create a team-based leaderboard challenge
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: 'Company Step Cup',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-15',
        endDate: '2026-12-28',
        gracePeriodHours: 48,
        isTeamBased: true,
        teamNames: ['Engineering', 'Operations'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { challenge, teams } = createRes.json() as {
      challenge: { id: string; joinCode: string };
      teams: Array<{ id: string; name: string }>;
    };
    const engTeam = teams.find((t) => t.name === 'Engineering')!;
    const opsTeam = teams.find((t) => t.name === 'Operations')!;

    // Organizer syncs 12,500 steps (Engineering — distinct from coworkers 11k..14k)
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-20', steps: 12_500, distance_meters: 9_375 }],
      },
    });

    // Enroll 29 more coworkers (30 total): 4 more in Engineering (5 total), 25 in Operations
    let rank28Token = '';
    let rank28UserId = '';
    for (let i = 1; i <= 29; i += 1) {
      const member = await ctx.createInviteAndSignup({
        username: `coworker_${i}`,
        displayName: `Coworker ${i}`,
      });
      const teamId = i <= 4 ? engTeam.id : opsTeam.id;
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/challenges/join',
        headers: { authorization: `Bearer ${member.accessToken}` },
        payload: { joinCode: challenge.joinCode, teamId },
      });

      // Engineering coworkers get high steps (11,000..15,000), Ops coworkers descend lower
      const steps = i <= 4 ? 10_000 + i * 1_000 : (30 - i) * 300;
      await ctx.store.upsertDailyActivity(member.userId, 'health_connect', [
        { date: '2026-12-20', steps, distance_meters: Math.round(steps * 0.75) },
      ]);

      if (i === 27) {
        rank28Token = member.accessToken;
        rank28UserId = member.userId;
      }
    }

    // Outsider cannot view challenge leaderboard (privacy boundary)
    const outsiderRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${challenge.id}/leaderboard`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(outsiderRes.statusCode).toBe(404);

    // Coworker ranked #28 fetches Page 1 (25/page) -> still sees themselves pinned in currentUserEntry!
    const page1Res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${challenge.id}/leaderboard?page=1&pageSize=25`,
      headers: { authorization: `Bearer ${rank28Token}` },
    });
    expect(page1Res.statusCode).toBe(200);
    const body = page1Res.json() as {
      isFrozen: boolean;
      leaderboard: {
        items: Array<{ userId: string; rank: number; lastSyncedAt: string | null }>;
        totalItems: number;
        totalPages: number;
        currentUserEntry: { userId: string; rank: number } | null;
      };
      teams: {
        standings: Array<{ name: string; memberCount: number; rank: number; averageScore: number }>;
      };
    };

    expect(body.isFrozen).toBe(false);
    expect(body.leaderboard.items).toHaveLength(25);
    expect(body.leaderboard.totalItems).toBe(30);
    expect(body.leaderboard.totalPages).toBe(2);
    expect(body.leaderboard.items.some((e) => e.userId === rank28UserId)).toBe(false);
    expect(body.leaderboard.currentUserEntry?.userId).toBe(rank28UserId);
    expect(body.leaderboard.currentUserEntry?.rank).toBe(28);
    expect(body.leaderboard.items[0]!.lastSyncedAt).not.toBeNull();

    // Engineering (5 members, avg 12,500) beats Operations (25 members, much lower average)
    expect(body.teams.standings[0]).toMatchObject({
      rank: 1,
      name: 'Engineering',
      memberCount: 5,
      averageScore: 12_500,
    });
    expect(body.teams.standings[1]).toMatchObject({
      rank: 2,
      name: 'Operations',
      memberCount: 25,
    });
  });

  it('freezes final standings once grace period closes so late syncs cannot alter completed rankings', async () => {
    // Challenge runs Dec 1..Dec 5 with 24h grace period:
    // endBoundaryUtc = Dec 6 12:00 UTC, lockAtUtc = Dec 7 12:00 UTC
    ctx = await createTestApp({}, new Date('2026-12-06T18:00:00Z')); // inside grace period

    const alice = await ctx.createInviteAndSignup({ username: 'alice', displayName: 'Alice' });
    const bob = await ctx.createInviteAndSignup({ username: 'bob', displayName: 'Bob' });

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        title: 'Sprint Streak',
        mode: 'streak',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
        gracePeriodHours: 24,
        targetValue: 8_000,
      },
    });
    const { challenge } = createRes.json() as { challenge: { id: string; joinCode: string } };

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges/join',
      headers: { authorization: `Bearer ${bob.accessToken}` },
      payload: { joinCode: challenge.joinCode },
    });

    await ctx.store.upsertDailyActivity(alice.userId, 'healthkit', [
      { date: '2026-12-01', steps: 9_000, distance_meters: 6_500 },
      { date: '2026-12-02', steps: 9_000, distance_meters: 6_500 },
      { date: '2026-12-03', steps: 9_000, distance_meters: 6_500 },
    ]);
    await ctx.store.upsertDailyActivity(bob.userId, 'health_connect', [
      { date: '2026-12-01', steps: 8_500, distance_meters: 6_000 },
    ]);

    // Still inside grace period -> finalizer does NOT lock yet
    const earlyRun = await finalizeExpiredChallenges(ctx.store, {
      now: new Date('2026-12-07T11:59:00Z'),
    });
    expect(earlyRun.finalizedChallengeIds).toEqual([]);

    // Grace period closes at Dec 7 12:00 UTC -> finalizer locks standings
    const lockTime = new Date('2026-12-07T12:05:00Z');
    ctx.setNow(lockTime);
    const lockedRun = await finalizeExpiredChallenges(ctx.store, { now: lockTime });
    expect(lockedRun.finalizedChallengeIds).toEqual([challenge.id]);

    // Late backfill by Bob after lock must NOT alter frozen rankings
    await ctx.store.upsertDailyActivity(bob.userId, 'health_connect', [
      { date: '2026-12-02', steps: 15_000, distance_meters: 11_000 },
      { date: '2026-12-03', steps: 15_000, distance_meters: 11_000 },
      { date: '2026-12-04', steps: 15_000, distance_meters: 11_000 },
      { date: '2026-12-05', steps: 15_000, distance_meters: 11_000 },
    ]);

    const frozenRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${challenge.id}/leaderboard`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(frozenRes.statusCode).toBe(200);
    const frozenBody = frozenRes.json() as {
      isFrozen: boolean;
      leaderboard: {
        items: Array<{ userId: string; rank: number; primaryScore: number; expiresAt: string }>;
        currentUserEntry: { userId: string; rank: number } | null;
      };
    };

    expect(frozenBody.isFrozen).toBe(true);
    expect(frozenBody.leaderboard.items[0]).toMatchObject({
      userId: alice.userId,
      rank: 1,
      primaryScore: 3, // Alice's 3-day longest streak stayed #1
      expiresAt: '2027-06-03', // endDate (2026-12-05) + 180 days
    });
    expect(frozenBody.leaderboard.currentUserEntry).toMatchObject({
      userId: bob.userId,
      rank: 2,
    });
  });

  it('freezes every group-goal contributor even when membership exceeds the 100-row leaderboard page cap', async () => {
    ctx = await createTestApp({}, new Date('2026-12-06T18:00:00Z'));
    const organizer = await ctx.createInviteAndSignup({
      username: 'goal_org',
      displayName: 'Goal Organizer',
    });

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: 'Office Step Drive',
        mode: 'group_goal',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
        gracePeriodHours: 24,
        targetValue: 50_000,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { challenge } = createRes.json() as { challenge: { id: string; joinCode: string } };

    await ctx.store.upsertDailyActivity(organizer.userId, 'healthkit', [
      { date: '2026-12-02', steps: 4_000, distance_meters: 3_000 },
    ]);

    for (let i = 1; i <= 120; i += 1) {
      const invite = await ctx.store.createInviteCode({
        code: `GG-${String(i).padStart(3, '0')}`,
        label: null,
        createdBy: ctx.adminUserId,
        maxUses: 1,
        expiresAt: null,
      });
      const member = await ctx.store.signupWithInvite({
        inviteCode: invite.code,
        username: `goal_member_${i}`,
        displayName: `Goal Member ${i}`,
        passwordHash: 'unused-test-hash',
        now: new Date('2026-12-06T18:00:00Z'),
      });
      await ctx.store.joinChallengeByCode(
        member.id,
        challenge.joinCode,
        null,
        new Date('2026-12-06T18:00:00Z'),
      );
      await ctx.store.upsertDailyActivity(member.id, 'healthkit', [
        { date: '2026-12-02', steps: 1_000 + i, distance_meters: 800 },
      ]);
    }

    const lockTime = new Date('2026-12-07T12:05:00Z');
    ctx.setNow(lockTime);
    const lockedRun = await finalizeExpiredChallenges(ctx.store, { now: lockTime });
    expect(lockedRun.finalizedChallengeIds).toEqual([challenge.id]);

    const frozen = await ctx.store.getFinalStandingsForMember(organizer.userId, challenge.id);
    expect(frozen).toHaveLength(121);

    const frozenRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${challenge.id}/leaderboard?page=1&pageSize=25`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(frozenRes.statusCode).toBe(200);
    const frozenBody = frozenRes.json() as {
      isFrozen: boolean;
      leaderboard: { totalItems: number; items: unknown[] };
      groupGoalSummary: { participantCount: number; groupTotal: number } | null;
    };
    expect(frozenBody.isFrozen).toBe(true);
    expect(frozenBody.leaderboard.totalItems).toBe(121);
    expect(frozenBody.leaderboard.items).toHaveLength(25);
    expect(frozenBody.groupGoalSummary?.participantCount).toBe(121);
  });
});
