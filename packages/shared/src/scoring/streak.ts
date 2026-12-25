import { addCalendarDays, enumerateCalendarDates, isValidCalendarDate } from '../dates.js';
import {
  assignDenseRanks,
  compareParticipantTieBreak,
  indexActivitiesInWindow,
} from './helpers.js';
import { paginateRankedEntries } from './pagination.js';
import type {
  BaseChallengeScoreInput,
  PaginatedRankedResult,
  StreakEntry,
} from './types.js';

export interface StreakScoreInput extends BaseChallengeScoreInput {
  dailyTarget: number;
  /**
   * The viewer/evaluator's local calendar date (`YYYY-MM-DD`).
   * Used to apply the today-in-progress rollover rule when the challenge is active.
   */
  referenceDate: string;
  /**
   * When `true` (e.g. grace period closed and standings locked), today-in-progress
   * leniency is disabled and `currentStreak` is evaluated strictly through `endDate`.
   */
  isChallengeFinalized?: boolean;
}

export function rankStreakEntries(
  input: Omit<StreakScoreInput, 'currentUserId' | 'pagination'>,
): StreakEntry[] {
  if (!Number.isFinite(input.dailyTarget) || input.dailyTarget <= 0) {
    throw new RangeError(`dailyTarget must be positive, received ${input.dailyTarget}`);
  }
  if (!isValidCalendarDate(input.referenceDate)) {
    throw new RangeError(`Invalid referenceDate "${input.referenceDate}". Expected YYYY-MM-DD.`);
  }

  const indexed = indexActivitiesInWindow(
    input.activities,
    input.startDate,
    input.endDate,
    input.metric,
  );

  const isFinalized = input.isChallengeFinalized ?? false;
  const effectiveEndDate =
    input.referenceDate < input.endDate ? input.referenceDate : input.endDate;
  const evaluatedDates =
    effectiveEndDate >= input.startDate
      ? enumerateCalendarDates(input.startDate, effectiveEndDate)
      : [];

  const isReferenceWithinChallenge =
    input.referenceDate >= input.startDate && input.referenceDate <= input.endDate;
  const todayInProgress = !isFinalized && isReferenceWithinChallenge;

  const computed = input.participants.map((participant) => {
    const userDays = indexed.get(participant.userId);
    let total = 0;
    let qualifyingDays = 0;
    let longestStreak = 0;
    let runningStreak = 0;

    for (const date of evaluatedDates) {
      const value = userDays?.get(date) ?? 0;
      total += value;
      if (value >= input.dailyTarget) {
        qualifyingDays += 1;
        runningStreak += 1;
        if (runningStreak > longestStreak) {
          longestStreak = runningStreak;
        }
      } else {
        runningStreak = 0;
      }
    }

    const todayQualified = isReferenceWithinChallenge
      ? (userDays?.get(input.referenceDate) ?? 0) >= input.dailyTarget
      : false;

    // Today-in-progress rollover rule:
    // If today is still active and the user hasn't hit the daily threshold yet,
    // keep their active chain alive as of yesterday instead of falsely dropping to 0.
    let streakCursor: string | null = null;
    if (evaluatedDates.length > 0) {
      if (todayInProgress) {
        streakCursor = todayQualified
          ? input.referenceDate
          : addCalendarDays(input.referenceDate, -1);
      } else {
        streakCursor = effectiveEndDate;
      }
    }

    let currentStreak = 0;
    while (streakCursor !== null && streakCursor >= input.startDate) {
      const value = userDays?.get(streakCursor) ?? 0;
      if (value >= input.dailyTarget) {
        currentStreak += 1;
        streakCursor = addCalendarDays(streakCursor, -1);
      } else {
        break;
      }
    }

    return {
      userId: participant.userId,
      displayName: participant.displayName,
      teamId: participant.teamId,
      joinedAt: participant.joinedAt,
      lastSyncedAt: participant.lastSyncedAt,
      dailyTarget: input.dailyTarget,
      currentStreak,
      longestStreak,
      qualifyingDays,
      todayQualified,
      total,
    };
  });

  computed.sort((a, b) => {
    if (b.longestStreak !== a.longestStreak) return b.longestStreak - a.longestStreak;
    if (b.currentStreak !== a.currentStreak) return b.currentStreak - a.currentStreak;
    if (b.qualifyingDays !== a.qualifyingDays) return b.qualifyingDays - a.qualifyingDays;
    if (b.total !== a.total) return b.total - a.total;
    return compareParticipantTieBreak(a, b);
  });

  return assignDenseRanks(
    computed,
    (prev, curr) =>
      prev.longestStreak === curr.longestStreak &&
      prev.currentStreak === curr.currentStreak &&
      prev.qualifyingDays === curr.qualifyingDays &&
      prev.total === curr.total,
  );
}

export function scoreStreak(input: StreakScoreInput): PaginatedRankedResult<StreakEntry> {
  const ranked = rankStreakEntries(input);
  return paginateRankedEntries(ranked, input.currentUserId, input.pagination);
}
