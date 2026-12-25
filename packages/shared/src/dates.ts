import {
  MAX_FUTURE_DATE_OFFSET_DAYS,
  RETENTION_DAYS,
  SYNC_BACKFILL_DAYS,
} from './constants.js';

const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

export type ChallengeLifecycleState = 'upcoming' | 'active' | 'grace_period' | 'finalized';

export interface ChallengeLifecycleInput {
  startDate: string;
  endDate: string;
  gracePeriodHours: number;
  finalizedAt?: Date | string | null;
}

export interface ChallengeLifecycleInfo {
  state: ChallengeLifecycleState;
  startBoundaryUtc: Date;
  endBoundaryUtc: Date;
  lockAtUtc: Date;
  isAcceptingSyncs: boolean;
  isLocked: boolean;
}

export type ActivityDateValidationResult =
  | { valid: true }
  | {
      valid: false;
      reason: 'invalid_format' | 'future_date' | 'exceeds_retention';
      message: string;
    };

export function isValidCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE_REGEX.exec(value);
  if (!match) return false;

  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

export function parseCalendarDate(dateStr: string): Date {
  if (!isValidCalendarDate(dateStr)) {
    throw new RangeError(`Invalid calendar date "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const [year, month, day] = dateStr.split('-').map((part) => Number.parseInt(part, 10)) as [
    number,
    number,
    number,
  ];
  return new Date(Date.UTC(year, month - 1, day));
}

export function formatUtcCalendarDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatLocalCalendarDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addCalendarDays(dateStr: string, deltaDays: number): string {
  if (!Number.isInteger(deltaDays)) {
    throw new RangeError(`deltaDays must be an integer, received ${deltaDays}`);
  }
  const parsed = parseCalendarDate(dateStr);
  const shifted = new Date(parsed.getTime() + deltaDays * MS_PER_DAY);
  return formatUtcCalendarDate(shifted);
}

/**
 * Returns `endDateStr - startDateStr` in whole calendar days.
 */
export function diffCalendarDays(startDateStr: string, endDateStr: string): number {
  const start = parseCalendarDate(startDateStr);
  const end = parseCalendarDate(endDateStr);
  return Math.round((end.getTime() - start.getTime()) / MS_PER_DAY);
}

/**
 * Enumerates every calendar date between `startDateStr` and `endDateStr` inclusive.
 * Returns an empty array if `endDateStr < startDateStr`.
 */
export function enumerateCalendarDates(startDateStr: string, endDateStr: string): string[] {
  const span = diffCalendarDays(startDateStr, endDateStr);
  if (span < 0) return [];

  const startMs = parseCalendarDate(startDateStr).getTime();
  const dates: string[] = [];
  for (let offset = 0; offset <= span; offset += 1) {
    dates.push(formatUtcCalendarDate(new Date(startMs + offset * MS_PER_DAY)));
  }
  return dates;
}

/**
 * Computes the inclusive backfill date range ending on `localTodayStr` (default 14 days).
 */
export function getBackfillDateRange(
  localTodayStr: string,
  days: number = SYNC_BACKFILL_DAYS,
): { startDate: string; endDate: string; dates: string[] } {
  if (!Number.isInteger(days) || days < 1) {
    throw new RangeError(`Backfill days must be a positive integer, received ${days}`);
  }
  const startDate = addCalendarDays(localTodayStr, -(days - 1));
  return {
    startDate,
    endDate: localTodayStr,
    dates: enumerateCalendarDates(startDate, localTodayStr),
  };
}

/**
 * Validates that an incoming `activity_date` falls within the allowed server-side window:
 *   `[serverTodayUtc - 180 days, serverTodayUtc + 1 day]`
 *
 * The +1 day buffer accommodates client devices in UTC+14 timezones.
 */
export function validateActivityDateWindow(
  activityDate: string,
  serverTodayUtc: string = formatUtcCalendarDate(new Date()),
  retentionDays: number = RETENTION_DAYS,
): ActivityDateValidationResult {
  if (!isValidCalendarDate(activityDate)) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: `Invalid calendar date "${activityDate}". Expected YYYY-MM-DD.`,
    };
  }

  const maxAllowedDate = addCalendarDays(serverTodayUtc, MAX_FUTURE_DATE_OFFSET_DAYS);
  if (activityDate > maxAllowedDate) {
    return {
      valid: false,
      reason: 'future_date',
      message: `activity_date ${activityDate} cannot be beyond ${maxAllowedDate} (+${MAX_FUTURE_DATE_OFFSET_DAYS} day timezone buffer).`,
    };
  }

  const minAllowedDate = addCalendarDays(serverTodayUtc, -retentionDays);
  if (activityDate < minAllowedDate) {
    return {
      valid: false,
      reason: 'exceeds_retention',
      message: `activity_date ${activityDate} is older than the ${retentionDays}-day retention cutoff (${minAllowedDate}).`,
    };
  }

  return { valid: true };
}

/**
 * Evaluates a challenge's lifecycle state machine across global timezones:
 * - `upcoming`: before `startDate 00:00 UTC+14` (i.e. `startDate - 14h UTC`)
 * - `active`: from `startBoundaryUtc` until `endDate 24:00 UTC-12` (i.e. `endDate + 1 day 12:00 UTC`)
 * - `grace_period`: from `endBoundaryUtc` until `lockAtUtc = endBoundaryUtc + gracePeriodHours`
 * - `finalized`: once `now >= lockAtUtc` or `finalizedAt` is already recorded
 */
export function getChallengeLifecycle(
  input: ChallengeLifecycleInput,
  now: Date = new Date(),
): ChallengeLifecycleInfo {
  const startMidnightUtc = parseCalendarDate(input.startDate).getTime();
  const endMidnightUtc = parseCalendarDate(input.endDate).getTime();

  const startBoundaryUtc = new Date(startMidnightUtc - 14 * MS_PER_HOUR);
  const endBoundaryUtc = new Date(endMidnightUtc + MS_PER_DAY + 12 * MS_PER_HOUR);
  const lockAtUtc = new Date(endBoundaryUtc.getTime() + input.gracePeriodHours * MS_PER_HOUR);

  let state: ChallengeLifecycleState;
  if (input.finalizedAt != null || now.getTime() >= lockAtUtc.getTime()) {
    state = 'finalized';
  } else if (now.getTime() >= endBoundaryUtc.getTime()) {
    state = 'grace_period';
  } else if (now.getTime() >= startBoundaryUtc.getTime()) {
    state = 'active';
  } else {
    state = 'upcoming';
  }

  return {
    state,
    startBoundaryUtc,
    endBoundaryUtc,
    lockAtUtc,
    isAcceptingSyncs: state === 'active' || state === 'grace_period',
    isLocked: state === 'finalized',
  };
}
