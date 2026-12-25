import {
  assignDenseRanks,
  compareParticipantTieBreak,
  indexActivitiesInWindow,
  roundTo,
} from './helpers.js';
import { paginateRankedEntries } from './pagination.js';
import type {
  BaseChallengeScoreInput,
  GroupGoalContributorEntry,
  GroupGoalScoreResult,
  GroupGoalSummary,
} from './types.js';

export interface GroupGoalScoreInput extends BaseChallengeScoreInput {
  targetValue: number;
}

export interface GroupGoalRankResult {
  summary: GroupGoalSummary;
  rankedContributors: GroupGoalContributorEntry[];
}

export function rankGroupGoalContributors(
  input: Omit<GroupGoalScoreInput, 'currentUserId' | 'pagination'>,
): GroupGoalRankResult {
  if (!Number.isFinite(input.targetValue) || input.targetValue <= 0) {
    throw new RangeError(`targetValue must be positive, received ${input.targetValue}`);
  }

  const indexed = indexActivitiesInWindow(
    input.activities,
    input.startDate,
    input.endDate,
    input.metric,
  );

  let groupTotal = 0;
  const rawContributors = input.participants.map((participant) => {
    const userDays = indexed.get(participant.userId);
    let total = 0;
    if (userDays) {
      for (const value of userDays.values()) {
        total += value;
      }
    }
    groupTotal += total;

    return {
      userId: participant.userId,
      displayName: participant.displayName,
      teamId: participant.teamId,
      joinedAt: participant.joinedAt,
      lastSyncedAt: participant.lastSyncedAt,
      total,
    };
  });

  const withShares = rawContributors.map((entry) => ({
    ...entry,
    contributionPct: groupTotal > 0 ? roundTo((entry.total / groupTotal) * 100, 1) : 0,
  }));

  withShares.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return compareParticipantTieBreak(a, b);
  });

  const rankedContributors: GroupGoalContributorEntry[] = assignDenseRanks(
    withShares,
    (prev, curr) => prev.total === curr.total,
  );

  const summary: GroupGoalSummary = {
    groupTotal,
    targetValue: input.targetValue,
    progressPct: Math.min(100, roundTo((groupTotal / input.targetValue) * 100, 1)),
    remaining: Math.max(0, input.targetValue - groupTotal),
    isAchieved: groupTotal >= input.targetValue,
    participantCount: input.participants.length,
  };

  return { summary, rankedContributors };
}

export function scoreGroupGoal(input: GroupGoalScoreInput): GroupGoalScoreResult {
  const { summary, rankedContributors } = rankGroupGoalContributors(input);
  return {
    summary,
    contributors: paginateRankedEntries(
      rankedContributors,
      input.currentUserId,
      input.pagination,
    ),
  };
}
