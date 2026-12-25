import type { ChallengeMetric } from '../constants.js';
import { isValidCalendarDate } from '../dates.js';
import type { ActivitySample, ChallengeParticipant } from './types.js';

export function getMetricValue(
  sample: Pick<ActivitySample, 'steps' | 'distanceMeters'>,
  metric: ChallengeMetric,
): number {
  return metric === 'steps' ? sample.steps : sample.distanceMeters;
}

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Deterministic participant tie-break so paginated leaderboards never shuffle
 * tied rows across pages: earliest join first, then userId ascending.
 */
export function compareParticipantTieBreak(
  a: Pick<ChallengeParticipant, 'joinedAt' | 'userId'>,
  b: Pick<ChallengeParticipant, 'joinedAt' | 'userId'>,
): number {
  const joinedCmp = a.joinedAt.localeCompare(b.joinedAt);
  if (joinedCmp !== 0) return joinedCmp;
  return a.userId.localeCompare(b.userId);
}

/**
 * Validates challenge date bounds and indexes all in-window activity values by
 * `userId -> Map<activityDate, metricValue>`.
 *
 * Rows outside `[startDate, endDate]` are ignored. If duplicate rows for the same
 * `(userId, activityDate)` appear in memory, the latest entry wins (mirroring SQL UPSERT).
 */
export function indexActivitiesInWindow(
  activities: readonly ActivitySample[],
  startDate: string,
  endDate: string,
  metric: ChallengeMetric,
): Map<string, Map<string, number>> {
  if (!isValidCalendarDate(startDate) || !isValidCalendarDate(endDate)) {
    throw new RangeError(`Invalid challenge date window: ${startDate}..${endDate}`);
  }
  if (endDate < startDate) {
    throw new RangeError(`endDate (${endDate}) cannot be earlier than startDate (${startDate})`);
  }

  const byUser = new Map<string, Map<string, number>>();
  for (const row of activities) {
    if (row.activityDate < startDate || row.activityDate > endDate) {
      continue;
    }

    let userDays = byUser.get(row.userId);
    if (!userDays) {
      userDays = new Map<string, number>();
      byUser.set(row.userId, userDays);
    }
    userDays.set(row.activityDate, getMetricValue(row, metric));
  }

  return byUser;
}

/**
 * Assigns 1-based DENSE_RANK values to an already-sorted array using `isSameRank`.
 */
export function assignDenseRanks<T>(
  sorted: readonly T[],
  isSameRank: (prev: T, current: T) => boolean,
): Array<T & { rank: number }> {
  const ranked: Array<T & { rank: number }> = [];
  let currentRank = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (i === 0 || !isSameRank(sorted[i - 1]!, item)) {
      currentRank += 1;
    }
    ranked.push({ ...item, rank: currentRank });
  }

  return ranked;
}
