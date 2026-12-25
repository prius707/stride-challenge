import { describe, expect, it } from 'vitest';
import {
  rankGroupGoalContributors,
  scoreGroupGoal,
  scoreLeaderboard,
  scoreStreak,
  scoreTarget,
  scoreTeams,
  type ActivitySample,
  type ChallengeParticipant,
  type ChallengeTeamInput,
} from '../src/scoring/index.js';

function makeParticipant(
  id: string,
  overrides: Partial<ChallengeParticipant> = {},
): ChallengeParticipant {
  return {
    userId: id,
    displayName: `User ${id}`,
    teamId: null,
    joinedAt: '2026-12-01T00:00:00Z',
    lastSyncedAt: '2026-12-10T12:00:00Z',
    ...overrides,
  };
}

function makeActivity(
  userId: string,
  activityDate: string,
  steps: number,
  distanceMeters = Math.round(steps * 0.75),
): ActivitySample {
  return { userId, activityDate, steps, distanceMeters };
}

describe('Leaderboard scoring', () => {
  it('sums strictly within [startDate, endDate], assigns dense ranks on ties, and uses deterministic tie-breaks', () => {
    const participants: ChallengeParticipant[] = [
      makeParticipant('u1', { joinedAt: '2026-12-01T08:00:00Z' }),
      makeParticipant('u2', { joinedAt: '2026-12-01T09:00:00Z' }),
      makeParticipant('u3', { joinedAt: '2026-12-01T07:00:00Z' }),
      makeParticipant('u4', { joinedAt: '2026-12-01T10:00:00Z' }),
    ];

    const activities: ActivitySample[] = [
      // Out of window — must be ignored
      makeActivity('u4', '2026-11-30', 50_000),
      makeActivity('u4', '2026-12-08', 50_000),
      // In window (Dec 1..Dec 7)
      makeActivity('u1', '2026-12-01', 10_000),
      makeActivity('u1', '2026-12-02', 15_000), // total 25,000
      makeActivity('u2', '2026-12-01', 12_000),
      makeActivity('u2', '2026-12-03', 8_000), // total 20,000
      makeActivity('u3', '2026-12-04', 20_000), // tied at 20,000; joined earlier than u2
      makeActivity('u4', '2026-12-05', 5_000), // total 5,000
    ];

    const result = scoreLeaderboard({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      currentUserId: 'u4',
    });

    expect(result.items.map((e) => ({ id: e.userId, rank: e.rank, total: e.total }))).toEqual([
      { id: 'u1', rank: 1, total: 25_000 },
      { id: 'u3', rank: 2, total: 20_000 },
      { id: 'u2', rank: 2, total: 20_000 },
      { id: 'u4', rank: 3, total: 5_000 },
    ]);
    expect(result.currentUserEntry?.userId).toBe('u4');
    expect(result.currentUserEntry?.rank).toBe(3);
  });

  it('paginates 60 participants (25/page) and pins currentUserEntry even when on another page', () => {
    const participants: ChallengeParticipant[] = Array.from({ length: 60 }, (_, idx) =>
      makeParticipant(`u${String(idx + 1).padStart(2, '0')}`),
    );
    // Higher index -> lower steps so u55 lands on page 3 (rank 55)
    const activities: ActivitySample[] = participants.map((p, idx) =>
      makeActivity(p.userId, '2026-12-02', (60 - idx) * 1_000),
    );

    const page1 = scoreLeaderboard({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      currentUserId: 'u55',
      pagination: { page: 1, pageSize: 25 },
    });

    expect(page1.items).toHaveLength(25);
    expect(page1.totalItems).toBe(60);
    expect(page1.totalPages).toBe(3);
    expect(page1.items[0]!.userId).toBe('u01');
    expect(page1.items[24]!.userId).toBe('u25');
    expect(page1.currentUserEntry?.userId).toBe('u55');
    expect(page1.currentUserEntry?.rank).toBe(55);

    const page3 = scoreLeaderboard({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      currentUserId: 'u55',
      pagination: { page: 3, pageSize: 25 },
    });
    expect(page3.items).toHaveLength(10);
    expect(page3.items.some((e) => e.userId === 'u55')).toBe(true);
  });

  it('scores distance_meters metric accurately', () => {
    const participants = [makeParticipant('a'), makeParticipant('b')];
    const activities = [
      makeActivity('a', '2026-12-01', 10_000, 6_500),
      makeActivity('b', '2026-12-01', 9_000, 8_200),
    ];

    const result = scoreLeaderboard({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'distance_meters',
    });
    expect(result.items[0]!.userId).toBe('b');
    expect(result.items[0]!.total).toBe(8_200);
  });
});

describe('Target scoring', () => {
  it('computes progress %, remaining, and exact completion date even with unsorted inputs', () => {
    const participants = [
      makeParticipant('early'),
      makeParticipant('late_high'),
      makeParticipant('partial'),
      makeParticipant('zero'),
    ];

    // Target = 25,000 steps
    const activities: ActivitySample[] = [
      // Passed out of chronological order intentionally
      makeActivity('early', '2026-12-03', 10_000),
      makeActivity('early', '2026-12-01', 15_000),
      makeActivity('early', '2026-12-02', 12_000), // crossed 25k on Dec 2 (15k + 12k = 27k), total 37k

      makeActivity('late_high', '2026-12-01', 5_000),
      makeActivity('late_high', '2026-12-04', 45_000), // crossed 25k on Dec 4, total 50k

      makeActivity('partial', '2026-12-02', 12_500), // 50% complete
    ];

    const result = scoreTarget({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      targetValue: 25_000,
    });

    expect(
      result.items.map((e) => ({
        id: e.userId,
        rank: e.rank,
        completed: e.completed,
        completedOnDate: e.completedOnDate,
        progressPct: e.progressPct,
        remaining: e.remaining,
      })),
    ).toEqual([
      {
        id: 'early',
        rank: 1,
        completed: true,
        completedOnDate: '2026-12-02',
        progressPct: 100,
        remaining: 0,
      },
      {
        id: 'late_high',
        rank: 2,
        completed: true,
        completedOnDate: '2026-12-04',
        progressPct: 100,
        remaining: 0,
      },
      {
        id: 'partial',
        rank: 3,
        completed: false,
        completedOnDate: null,
        progressPct: 50,
        remaining: 12_500,
      },
      {
        id: 'zero',
        rank: 4,
        completed: false,
        completedOnDate: null,
        progressPct: 0,
        remaining: 25_000,
      },
    ]);
  });
});

describe('Streak scoring & rollover edge cases', () => {
  const startDate = '2026-12-01';
  const endDate = '2026-12-10';
  const dailyTarget = 8_000;

  it('preserves active streak during today-in-progress before user finishes walking today', () => {
    const participants = [
      makeParticipant('rolling'),
      makeParticipant('finished_today'),
      makeParticipant('broken_yesterday'),
      makeParticipant('restarted_today'),
    ];

    const activities: ActivitySample[] = [
      // rolling: hit Dec 1..4; Dec 5 only has 2,000 so far at 8 AM -> currentStreak MUST stay 4
      makeActivity('rolling', '2026-12-01', 8_500),
      makeActivity('rolling', '2026-12-02', 9_000),
      makeActivity('rolling', '2026-12-03', 8_000),
      makeActivity('rolling', '2026-12-04', 10_000),
      makeActivity('rolling', '2026-12-05', 2_000),

      // finished_today: hit Dec 1..5 -> currentStreak = 5
      makeActivity('finished_today', '2026-12-01', 8_500),
      makeActivity('finished_today', '2026-12-02', 9_000),
      makeActivity('finished_today', '2026-12-03', 8_000),
      makeActivity('finished_today', '2026-12-04', 10_000),
      makeActivity('finished_today', '2026-12-05', 8_200),

      // broken_yesterday: hit Dec 1..3, missed Dec 4 (3k), Dec 5 only 2k -> currentStreak = 0, longest = 3
      makeActivity('broken_yesterday', '2026-12-01', 8_500),
      makeActivity('broken_yesterday', '2026-12-02', 8_500),
      makeActivity('broken_yesterday', '2026-12-03', 8_500),
      makeActivity('broken_yesterday', '2026-12-04', 3_000),
      makeActivity('broken_yesterday', '2026-12-05', 2_000),

      // restarted_today: hit Dec 1..3, missed Dec 4, hit Dec 5 -> currentStreak = 1, longest = 3, qualifying = 4
      makeActivity('restarted_today', '2026-12-01', 8_500),
      makeActivity('restarted_today', '2026-12-02', 8_500),
      makeActivity('restarted_today', '2026-12-03', 8_500),
      makeActivity('restarted_today', '2026-12-04', 3_000),
      makeActivity('restarted_today', '2026-12-05', 9_000),
    ];

    const result = scoreStreak({
      participants,
      activities,
      startDate,
      endDate,
      metric: 'steps',
      dailyTarget,
      referenceDate: '2026-12-05',
      isChallengeFinalized: false,
    });

    const byId = new Map(result.items.map((e) => [e.userId, e]));

    expect(byId.get('finished_today')).toMatchObject({
      rank: 1,
      currentStreak: 5,
      longestStreak: 5,
      qualifyingDays: 5,
      todayQualified: true,
    });
    expect(byId.get('rolling')).toMatchObject({
      rank: 2,
      currentStreak: 4,
      longestStreak: 4,
      qualifyingDays: 4,
      todayQualified: false,
    });
    expect(byId.get('restarted_today')).toMatchObject({
      rank: 3,
      currentStreak: 1,
      longestStreak: 3,
      qualifyingDays: 4,
      todayQualified: true,
    });
    expect(byId.get('broken_yesterday')).toMatchObject({
      rank: 4,
      currentStreak: 0,
      longestStreak: 3,
      qualifyingDays: 3,
      todayQualified: false,
    });
  });

  it('drops currentStreak to 0 when final day is missed after challenge ends / finalizes, and restores on backfill', () => {
    const participants = [makeParticipant('u1')];
    const baseActivities = [
      makeActivity('u1', '2026-12-08', 9_000),
      makeActivity('u1', '2026-12-09', 9_000),
      // Dec 10 (endDate) missing initially
    ];

    // During grace period (Dec 11): endDate has passed so missing Dec 10 yields currentStreak = 0
    const beforeBackfill = scoreStreak({
      participants,
      activities: baseActivities,
      startDate,
      endDate,
      metric: 'steps',
      dailyTarget,
      referenceDate: '2026-12-11',
      isChallengeFinalized: false,
    });
    expect(beforeBackfill.items[0]).toMatchObject({
      currentStreak: 0,
      longestStreak: 2,
      qualifyingDays: 2,
    });

    // User backfills Dec 10 during grace period -> currentStreak restored to 3!
    const afterBackfill = scoreStreak({
      participants,
      activities: [...baseActivities, makeActivity('u1', '2026-12-10', 8_500)],
      startDate,
      endDate,
      metric: 'steps',
      dailyTarget,
      referenceDate: '2026-12-11',
      isChallengeFinalized: true,
    });
    expect(afterBackfill.items[0]).toMatchObject({
      currentStreak: 3,
      longestStreak: 3,
      qualifyingDays: 3,
    });
  });

  it('handles pre-start referenceDate and Day 1 without underflowing before startDate', () => {
    const participants = [makeParticipant('u1')];
    const activities = [makeActivity('u1', '2026-12-01', 1_000)];

    const beforeStart = scoreStreak({
      participants,
      activities,
      startDate,
      endDate,
      metric: 'steps',
      dailyTarget,
      referenceDate: '2026-11-30',
    });
    expect(beforeStart.items[0]).toMatchObject({
      currentStreak: 0,
      longestStreak: 0,
      qualifyingDays: 0,
      total: 0,
    });

    const onDayOne = scoreStreak({
      participants,
      activities,
      startDate,
      endDate,
      metric: 'steps',
      dailyTarget,
      referenceDate: '2026-12-01',
    });
    expect(onDayOne.items[0]).toMatchObject({
      currentStreak: 0,
      longestStreak: 0,
      qualifyingDays: 0,
      todayQualified: false,
      total: 1_000,
    });
  });
});

describe('Group Goal scoring', () => {
  it('computes collective progress, contribution shares, and handles zero total without NaN', () => {
    const participants = [makeParticipant('a'), makeParticipant('b'), makeParticipant('c')];

    const zeroResult = scoreGroupGoal({
      participants,
      activities: [],
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      targetValue: 100_000,
    });
    expect(zeroResult.summary).toEqual({
      groupTotal: 0,
      targetValue: 100_000,
      progressPct: 0,
      remaining: 100_000,
      isAchieved: false,
      participantCount: 3,
    });
    expect(zeroResult.contributors.items.every((c) => c.contributionPct === 0)).toBe(true);

    const achievedResult = scoreGroupGoal({
      participants,
      activities: [
        makeActivity('a', '2026-12-02', 60_000),
        makeActivity('b', '2026-12-03', 40_000),
        makeActivity('c', '2026-12-04', 20_000),
      ],
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      targetValue: 100_000,
      currentUserId: 'c',
    });
    expect(achievedResult.summary).toEqual({
      groupTotal: 120_000,
      targetValue: 100_000,
      progressPct: 100,
      remaining: 0,
      isAchieved: true,
      participantCount: 3,
    });
    expect(achievedResult.contributors.items.map((c) => c.contributionPct)).toEqual([
      50, 33.3, 16.7,
    ]);
    expect(achievedResult.contributors.currentUserEntry?.userId).toBe('c');
  });

  it('ranks every contributor even when the live leaderboard page size is capped at 100', () => {
    const participants = Array.from({ length: 150 }, (_, idx) =>
      makeParticipant(`g${String(idx + 1).padStart(3, '0')}`),
    );
    const activities = participants.map((participant, idx) =>
      makeActivity(participant.userId, '2026-12-02', 1_000 + idx),
    );

    const ranked = rankGroupGoalContributors({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      targetValue: 1_000_000,
    });
    expect(ranked.rankedContributors).toHaveLength(150);
    expect(ranked.summary.participantCount).toBe(150);

    const paged = scoreGroupGoal({
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
      targetValue: 1_000_000,
      pagination: { page: 1, pageSize: 150 },
    });
    expect(paged.contributors.items).toHaveLength(100);
    expect(paged.contributors.totalItems).toBe(150);
  });
});

describe('Team / Department fair average scoring', () => {
  it('ranks uneven teams fairly by per-member average, includes inactive members in denominator, and excludes empty teams', () => {
    const teams: ChallengeTeamInput[] = [
      { id: 'eng', name: 'Engineering' }, // 5 members
      { id: 'ops', name: 'Operations' }, // 10 members
      { id: 'empty', name: 'New Hires' }, // 0 members
    ];

    const engMembers = Array.from({ length: 5 }, (_, i) =>
      makeParticipant(`eng_${i}`, { teamId: 'eng' }),
    );
    const opsMembers = Array.from({ length: 10 }, (_, i) =>
      makeParticipant(`ops_${i}`, { teamId: 'ops' }),
    );
    const soloMember = makeParticipant('solo_1', { teamId: null });

    // Engineering: 4 active members with 12,500 each + 1 inactive member with 0 = 50,000 / 5 = 10,000.0 avg
    // Operations: 10 active members with 8,000 each = 80,000 / 10 = 8,000.0 avg
    const activities: ActivitySample[] = [
      ...engMembers.slice(0, 4).map((m) => makeActivity(m.userId, '2026-12-02', 12_500)),
      ...opsMembers.map((m) => makeActivity(m.userId, '2026-12-02', 8_000)),
      makeActivity('solo_1', '2026-12-02', 50_000),
    ];

    const result = scoreTeams({
      mode: 'leaderboard',
      teams,
      participants: [...engMembers, ...opsMembers, soloMember],
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
    });

    expect(result.emptyTeams).toEqual([{ id: 'empty', name: 'New Hires' }]);
    expect(result.unassignedParticipantCount).toBe(1);
    expect(result.standings).toEqual([
      {
        rank: 1,
        teamId: 'eng',
        name: 'Engineering',
        memberCount: 5,
        teamTotal: 50_000,
        averageScore: 10_000,
        averageMetricTotal: 10_000,
      },
      {
        rank: 2,
        teamId: 'ops',
        name: 'Operations',
        memberCount: 10,
        teamTotal: 80_000,
        averageScore: 8_000,
        averageMetricTotal: 8_000,
      },
    ]);
  });

  it('assigns a tied Rank 1 when uneven teams have the exact same per-member average', () => {
    const teams: ChallengeTeamInput[] = [
      { id: 'small', name: 'Small Squad' },
      { id: 'large', name: 'Large Squad' },
    ];
    const small = [
      makeParticipant('s1', { teamId: 'small' }),
      makeParticipant('s2', { teamId: 'small' }),
    ];
    const large = [
      makeParticipant('l1', { teamId: 'large' }),
      makeParticipant('l2', { teamId: 'large' }),
      makeParticipant('l3', { teamId: 'large' }),
      makeParticipant('l4', { teamId: 'large' }),
    ];

    const result = scoreTeams({
      mode: 'leaderboard',
      teams,
      participants: [...small, ...large],
      activities: [
        ...small.map((m) => makeActivity(m.userId, '2026-12-02', 10_000)),
        ...large.map((m) => makeActivity(m.userId, '2026-12-02', 10_000)),
      ],
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      metric: 'steps',
    });

    expect(result.standings[0]!.rank).toBe(1);
    expect(result.standings[1]!.rank).toBe(1);
  });

  it('tracks target completion rates and scores team streaks fairly by average qualifying days', () => {
    const teams: ChallengeTeamInput[] = [
      { id: 't1', name: 'Alpha' },
      { id: 't2', name: 'Beta' },
    ];
    const participants = [
      makeParticipant('a1', { teamId: 't1' }),
      makeParticipant('a2', { teamId: 't1' }),
      makeParticipant('b1', { teamId: 't2' }),
      makeParticipant('b2', { teamId: 't2' }),
    ];
    const activities = [
      makeActivity('a1', '2026-12-01', 10_000),
      makeActivity('a1', '2026-12-02', 10_000),
      makeActivity('a2', '2026-12-01', 10_000),
      makeActivity('a2', '2026-12-02', 9_000), // Alpha: 4 qualifying days / 2 = 2.0 avg, 39k total
      makeActivity('b1', '2026-12-01', 25_000),
      makeActivity('b2', '2026-12-01', 25_000), // Beta: 2 qualifying days / 2 = 1.0 avg, 50k total
    ];

    const targetTeams = scoreTeams({
      mode: 'target',
      teams,
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      metric: 'steps',
      targetValue: 20_000,
    });
    expect(targetTeams.standings[0]).toMatchObject({
      teamId: 't2',
      averageScore: 25_000,
      completedMemberCount: 2,
      completionRatePct: 100,
    });
    expect(targetTeams.standings[1]).toMatchObject({
      teamId: 't1',
      averageScore: 19_500,
      completedMemberCount: 1,
      completionRatePct: 50,
    });

    const streakTeams = scoreTeams({
      mode: 'streak',
      teams,
      participants,
      activities,
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      metric: 'steps',
      targetValue: 8_000,
      referenceDate: '2026-12-02',
      isChallengeFinalized: true,
    });
    // Alpha wins streak mode (2.0 avg qualifying days vs 1.0), even though Beta had higher total steps
    expect(streakTeams.standings[0]).toMatchObject({
      rank: 1,
      teamId: 't1',
      averageQualifyingDays: 2,
      averageLongestStreak: 2,
    });
    expect(streakTeams.standings[1]).toMatchObject({
      rank: 2,
      teamId: 't2',
      averageQualifyingDays: 1,
      averageLongestStreak: 1,
    });
  });
});
