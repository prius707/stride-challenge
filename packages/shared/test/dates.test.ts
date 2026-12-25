import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  diffCalendarDays,
  enumerateCalendarDates,
  getBackfillDateRange,
  getChallengeLifecycle,
  isValidCalendarDate,
  validateActivityDateWindow,
} from '../src/dates.js';

describe('Calendar date utilities', () => {
  it('validates real calendar dates and rejects impossible ones', () => {
    expect(isValidCalendarDate('2026-12-25')).toBe(true);
    expect(isValidCalendarDate('2024-02-29')).toBe(true); // leap year
    expect(isValidCalendarDate('2026-02-29')).toBe(false); // non-leap year
    expect(isValidCalendarDate('2026-04-31')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);
    expect(isValidCalendarDate('2026-1-5')).toBe(false);
    expect(isValidCalendarDate('2026-12-25T00:00:00Z')).toBe(false);
  });

  it('performs accurate calendar arithmetic across month and year boundaries', () => {
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCalendarDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(diffCalendarDays('2026-12-01', '2026-12-14')).toBe(13);
    expect(enumerateCalendarDates('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(enumerateCalendarDates('2026-12-10', '2026-12-05')).toEqual([]);
  });

  it('computes an inclusive 14-day backfill window ending on localToday', () => {
    const range = getBackfillDateRange('2026-12-25');
    expect(range.startDate).toBe('2026-12-12');
    expect(range.endDate).toBe('2026-12-25');
    expect(range.dates).toHaveLength(14);
    expect(range.dates[0]).toBe('2026-12-12');
    expect(range.dates[13]).toBe('2026-12-25');
  });
});

describe('validateActivityDateWindow', () => {
  const serverToday = '2026-12-25';

  it('allows today, +1 day timezone buffer, and exactly -180 days', () => {
    expect(validateActivityDateWindow('2026-12-25', serverToday)).toEqual({ valid: true });
    expect(validateActivityDateWindow('2026-12-26', serverToday)).toEqual({ valid: true });
    expect(validateActivityDateWindow(addCalendarDays(serverToday, -180), serverToday)).toEqual({
      valid: true,
    });
  });

  it('rejects future dates beyond +1 day and expired dates beyond 180 days', () => {
    const tooFuture = validateActivityDateWindow('2026-12-27', serverToday);
    expect(tooFuture.valid).toBe(false);
    if (!tooFuture.valid) expect(tooFuture.reason).toBe('future_date');

    const tooOld = validateActivityDateWindow(addCalendarDays(serverToday, -181), serverToday);
    expect(tooOld.valid).toBe(false);
    if (!tooOld.valid) expect(tooOld.reason).toBe('exceeds_retention');

    const malformed = validateActivityDateWindow('2026-02-30', serverToday);
    expect(malformed.valid).toBe(false);
    if (!malformed.valid) expect(malformed.reason).toBe('invalid_format');
  });
});

describe('getChallengeLifecycle (grace period state machine)', () => {
  const base = {
    startDate: '2026-12-01',
    endDate: '2026-12-14',
    gracePeriodHours: 48,
  };

  it('transitions cleanly through upcoming -> active -> grace_period -> finalized', () => {
    // 1 minute before UTC+14 midnight on Dec 1 (= Nov 30 10:00 UTC)
    const upcoming = getChallengeLifecycle(base, new Date('2026-11-30T09:59:00Z'));
    expect(upcoming.state).toBe('upcoming');
    expect(upcoming.isAcceptingSyncs).toBe(false);
    expect(upcoming.isLocked).toBe(false);

    // Exactly UTC+14 midnight on Dec 1 (= Nov 30 10:00 UTC)
    const justActive = getChallengeLifecycle(base, new Date('2026-11-30T10:00:00Z'));
    expect(justActive.state).toBe('active');
    expect(justActive.isAcceptingSyncs).toBe(true);

    // 1 minute before UTC-12 end of Dec 14 (= Dec 15 12:00 UTC)
    const stillActive = getChallengeLifecycle(base, new Date('2026-12-15T11:59:00Z'));
    expect(stillActive.state).toBe('active');

    // Inside 48h grace period (Dec 15 12:00 UTC -> Dec 17 12:00 UTC)
    const inGrace = getChallengeLifecycle(base, new Date('2026-12-16T18:00:00Z'));
    expect(inGrace.state).toBe('grace_period');
    expect(inGrace.isAcceptingSyncs).toBe(true);
    expect(inGrace.isLocked).toBe(false);

    // At lock boundary (Dec 17 12:00 UTC)
    const finalized = getChallengeLifecycle(base, new Date('2026-12-17T12:00:00Z'));
    expect(finalized.state).toBe('finalized');
    expect(finalized.isAcceptingSyncs).toBe(false);
    expect(finalized.isLocked).toBe(true);
  });

  it('respects explicit finalizedAt timestamp even during grace period', () => {
    const manuallyLocked = getChallengeLifecycle(
      { ...base, finalizedAt: '2026-12-16T00:00:00Z' },
      new Date('2026-12-16T01:00:00Z'),
    );
    expect(manuallyLocked.state).toBe('finalized');
    expect(manuallyLocked.isLocked).toBe(true);
  });
});
