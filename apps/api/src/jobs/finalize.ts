import {
  RETENTION_DAYS,
  addCalendarDays,
  getChallengeLifecycle,
  rankLeaderboardEntries,
  rankStreakEntries,
  rankTargetEntries,
  scoreGroupGoal,
  type ActivitySample,
  type ChallengeParticipant,
} from '@stride/shared';
import { Cron } from 'croner';
import type { ApiConfig } from '../config/env.js';
import type { AppStore, FinalizeStandingInput } from '../db/store-types.js';
import type { LoggerLike } from './retention.js';

export interface FinalizerRunResult {
  checkedCount: number;
  finalizedChallengeIds: string[];
}

/**
 * Inspects all unfinalized challenges and locks any whose 24–48h sync grace period
 * has closed (`now >= lockAtUtc`), freezing podium results into `challenge_final_standings`
 * with an `expires_at` date matching the 180-day data retention policy.
 */
export async function finalizeExpiredChallenges(
  store: AppStore,
  options: { now?: Date; retentionDays?: number } = {},
): Promise<FinalizerRunResult> {
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? RETENTION_DAYS;
  const unfinalized = await store.listUnfinalizedChallenges();
  const finalizedChallengeIds: string[] = [];

  for (const challenge of unfinalized) {
    const lifecycle = getChallengeLifecycle(challenge, now);
    if (lifecycle.state !== 'finalized') {
      continue;
    }

    const snapshot = await store.getChallengeSnapshotInputsForFinalizer(challenge.id);
    const participants: ChallengeParticipant[] = snapshot.members.map((m) => ({
      userId: m.userId,
      displayName: m.displayName,
      teamId: m.teamId,
      joinedAt: m.joinedAt,
      lastSyncedAt: m.lastSyncedAt,
    }));
    const activities: ActivitySample[] = snapshot.activities.map((a) => ({
      userId: a.user_id,
      activityDate: a.activity_date,
      steps: a.steps,
      distanceMeters: a.distance_meters,
    }));

    const expiresAt = addCalendarDays(challenge.endDate, retentionDays);
    let standings: FinalizeStandingInput[];

    switch (challenge.mode) {
      case 'leaderboard': {
        const ranked = rankLeaderboardEntries({
          participants,
          activities,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          metric: challenge.metric,
        });
        standings = ranked.map((entry) => ({
          userId: entry.userId,
          teamId: entry.teamId,
          rank: entry.rank,
          primaryScore: entry.total,
          secondaryScore: entry.activeDays,
          completed: false,
          expiresAt,
        }));
        break;
      }
      case 'target': {
        const ranked = rankTargetEntries({
          participants,
          activities,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          metric: challenge.metric,
          targetValue: challenge.targetValue!,
        });
        standings = ranked.map((entry) => ({
          userId: entry.userId,
          teamId: entry.teamId,
          rank: entry.rank,
          primaryScore: entry.total,
          secondaryScore: Math.round(entry.progressPct * 10),
          completed: entry.completed,
          expiresAt,
        }));
        break;
      }
      case 'streak': {
        const ranked = rankStreakEntries({
          participants,
          activities,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          metric: challenge.metric,
          dailyTarget: challenge.targetValue!,
          referenceDate: challenge.endDate,
          isChallengeFinalized: true,
        });
        standings = ranked.map((entry) => ({
          userId: entry.userId,
          teamId: entry.teamId,
          rank: entry.rank,
          primaryScore: entry.longestStreak,
          secondaryScore: entry.qualifyingDays,
          completed: entry.currentStreak > 0,
          expiresAt,
        }));
        break;
      }
      case 'group_goal': {
        const group = scoreGroupGoal({
          participants,
          activities,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          metric: challenge.metric,
          targetValue: challenge.targetValue!,
          pagination: { page: 1, pageSize: Math.max(1, participants.length) },
        });
        standings = group.contributors.items.map((entry) => ({
          userId: entry.userId,
          teamId: entry.teamId,
          rank: entry.rank,
          primaryScore: entry.total,
          secondaryScore: Math.round(entry.contributionPct * 10),
          completed: group.summary.isAchieved,
          expiresAt,
        }));
        break;
      }
    }

    await store.saveFinalStandingsAndLockChallenge(challenge.id, standings, now);
    finalizedChallengeIds.push(challenge.id);
  }

  return {
    checkedCount: unfinalized.length,
    finalizedChallengeIds,
  };
}

export function scheduleFinalizerJob(
  store: AppStore,
  config: Pick<ApiConfig, 'retentionDays'>,
  logger: LoggerLike,
): Cron {
  return new Cron(
    '*/15 * * * *',
    { timezone: 'UTC', protect: true },
    async () => {
      try {
        const result = await finalizeExpiredChallenges(store, {
          retentionDays: config.retentionDays,
        });
        if (result.finalizedChallengeIds.length > 0) {
          logger.info({ finalizer: result }, 'Finalized challenges whose grace period closed');
        }
      } catch (error) {
        logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          'Challenge finalizer job failed',
        );
      }
    },
  );
}
