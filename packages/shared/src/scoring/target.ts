import {
  assignDenseRanks,
  compareParticipantTieBreak,
  indexActivitiesInWindow,
  roundTo,
} from './helpers.js';
import { paginateRankedEntries } from './pagination.js';
import type {
  BaseChallengeScoreInput,
  PaginatedRankedResult,
  TargetEntry,
} from './types.js';

export interface TargetScoreInput extends BaseChallengeScoreInput {
  targetValue: number;
}

export function rankTargetEntries(
  input: Omit<TargetScoreInput, 'currentUserId' | 'pagination'>,
): TargetEntry[] {
  if (!Number.isFinite(input.targetValue) || input.targetValue <= 0) {
    throw new RangeError(`targetValue must be positive, received ${input.targetValue}`);
  }

  const indexed = indexActivitiesInWindow(
    input.activities,
    input.startDate,
    input.endDate,
    input.metric,
  );

  const computed = input.participants.map((participant) => {
    const userDays = indexed.get(participant.userId);
    let total = 0;
    let completedOnDate: string | null = null;

    if (userDays) {
      const sortedDates = [...userDays.keys()].sort((a, b) => a.localeCompare(b));
      for (const date of sortedDates) {
        total += userDays.get(date) ?? 0;
        if (completedOnDate === null && total >= input.targetValue) {
          completedOnDate = date;
        }
      }
    }

    const completed = total >= input.targetValue;
    const progressPct = Math.min(100, roundTo((total / input.targetValue) * 100, 1));
    const remaining = Math.max(0, input.targetValue - total);

    return {
      userId: participant.userId,
      displayName: participant.displayName,
      teamId: participant.teamId,
      joinedAt: participant.joinedAt,
      lastSyncedAt: participant.lastSyncedAt,
      total,
      targetValue: input.targetValue,
      progressPct,
      remaining,
      completed,
      completedOnDate,
    };
  });

  computed.sort((a, b) => {
    if (a.completed !== b.completed) {
      return a.completed ? -1 : 1;
    }
    if (a.completed && b.completed && a.completedOnDate !== b.completedOnDate) {
      return (a.completedOnDate ?? '').localeCompare(b.completedOnDate ?? '');
    }
    if (b.total !== a.total) {
      return b.total - a.total;
    }
    return compareParticipantTieBreak(a, b);
  });

  return assignDenseRanks(
    computed,
    (prev, curr) =>
      prev.completed === curr.completed &&
      prev.completedOnDate === curr.completedOnDate &&
      prev.total === curr.total,
  );
}

export function scoreTarget(input: TargetScoreInput): PaginatedRankedResult<TargetEntry> {
  const ranked = rankTargetEntries(input);
  return paginateRankedEntries(ranked, input.currentUserId, input.pagination);
}
