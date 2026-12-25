import {
  assignDenseRanks,
  compareParticipantTieBreak,
  indexActivitiesInWindow,
} from './helpers.js';
import { paginateRankedEntries } from './pagination.js';
import type {
  BaseChallengeScoreInput,
  LeaderboardEntry,
  PaginatedRankedResult,
} from './types.js';

export type LeaderboardScoreInput = BaseChallengeScoreInput;

export function rankLeaderboardEntries(
  input: Omit<LeaderboardScoreInput, 'currentUserId' | 'pagination'>,
): LeaderboardEntry[] {
  const indexed = indexActivitiesInWindow(
    input.activities,
    input.startDate,
    input.endDate,
    input.metric,
  );

  const computed = input.participants.map((participant) => {
    const userDays = indexed.get(participant.userId);
    let total = 0;
    let activeDays = 0;

    if (userDays) {
      for (const value of userDays.values()) {
        total += value;
        if (value > 0) activeDays += 1;
      }
    }

    return {
      userId: participant.userId,
      displayName: participant.displayName,
      teamId: participant.teamId,
      joinedAt: participant.joinedAt,
      lastSyncedAt: participant.lastSyncedAt,
      total,
      activeDays,
    };
  });

  computed.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return compareParticipantTieBreak(a, b);
  });

  return assignDenseRanks(computed, (prev, curr) => prev.total === curr.total);
}

export function scoreLeaderboard(
  input: LeaderboardScoreInput,
): PaginatedRankedResult<LeaderboardEntry> {
  const ranked = rankLeaderboardEntries(input);
  return paginateRankedEntries(ranked, input.currentUserId, input.pagination);
}
