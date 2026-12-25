import { describe, expect, it } from 'vitest';
import {
  ActivitySyncPayloadSchema,
  CreateChallengeSchema,
  DailyActivityEntrySchema,
  SignupRequestSchema,
} from '../src/schemas/index.js';

describe('Privacy-first Zod schemas', () => {
  it('accepts a valid 14-day backfill activity sync payload', () => {
    const parsed = ActivitySyncPayloadSchema.safeParse({
      source: 'healthkit',
      entries: [
        { date: '2026-12-24', steps: 8412, distance_meters: 6320 },
        { date: '2026-12-25', steps: 10245, distance_meters: 7890 },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('hard-rejects ANY extra health or device metadata fields on activity entries', () => {
    const withHeartRate = DailyActivityEntrySchema.safeParse({
      date: '2026-12-25',
      steps: 8000,
      distance_meters: 6000,
      heartRate: 72,
    });
    expect(withHeartRate.success).toBe(false);

    const withDeviceMeta = ActivitySyncPayloadSchema.safeParse({
      source: 'health_connect',
      deviceModel: 'Pixel 10',
      entries: [{ date: '2026-12-25', steps: 8000, distance_meters: 6000 }],
    });
    expect(withDeviceMeta.success).toBe(false);
  });

  it('rejects negative values, impossible single-day spikes, floats, and duplicate dates', () => {
    expect(
      DailyActivityEntrySchema.safeParse({
        date: '2026-12-25',
        steps: -1,
        distance_meters: 0,
      }).success,
    ).toBe(false);

    expect(
      DailyActivityEntrySchema.safeParse({
        date: '2026-12-25',
        steps: 100_001,
        distance_meters: 50_000,
      }).success,
    ).toBe(false);

    expect(
      DailyActivityEntrySchema.safeParse({
        date: '2026-12-25',
        steps: 5000.5,
        distance_meters: 3000,
      }).success,
    ).toBe(false);

    expect(
      DailyActivityEntrySchema.safeParse({
        date: '2026-12-25',
        steps: 50_000,
        distance_meters: 150_001,
      }).success,
    ).toBe(false);

    expect(
      ActivitySyncPayloadSchema.safeParse({
        source: 'healthkit',
        entries: [
          { date: '2026-12-25', steps: 5000, distance_meters: 3500 },
          { date: '2026-12-25', steps: 6000, distance_meters: 4200 },
        ],
      }).success,
    ).toBe(false);

    // > 14 entries rejected
    const fifteenEntries = Array.from({ length: 15 }, (_, idx) => ({
      date: `2026-12-${String(idx + 1).padStart(2, '0')}`,
      steps: 5000,
      distance_meters: 3500,
    }));
    expect(
      ActivitySyncPayloadSchema.safeParse({
        source: 'healthkit',
        entries: fifteenEntries,
      }).success,
    ).toBe(false);
  });

  it('enforces pseudonymous signup (rejects unexpected email field)', () => {
    expect(
      SignupRequestSchema.safeParse({
        inviteCode: 'TEAM-WINTER-2026',
        username: 'trail_runner.1',
        displayName: 'Trail Runner',
        password: 'correct-horse-battery',
      }).success,
    ).toBe(true);

    expect(
      SignupRequestSchema.safeParse({
        inviteCode: 'TEAM-WINTER-2026',
        username: 'trail_runner.1',
        displayName: 'Trail Runner',
        password: 'correct-horse-battery',
        email: 'user@example.com',
      }).success,
    ).toBe(false);
  });

  it('validates challenge mode/target rules and date ranges', () => {
    // Valid leaderboard (no targetValue)
    expect(
      CreateChallengeSchema.safeParse({
        title: 'January Step Clash',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-14',
        gracePeriodHours: 48,
      }).success,
    ).toBe(true);

    // Leaderboard WITH targetValue rejected
    expect(
      CreateChallengeSchema.safeParse({
        title: 'Invalid Leaderboard',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-14',
        targetValue: 100_000,
      }).success,
    ).toBe(false);

    // Target WITHOUT targetValue rejected
    expect(
      CreateChallengeSchema.safeParse({
        title: 'Missing Goal',
        mode: 'target',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-14',
      }).success,
    ).toBe(false);

    // Streak with impossible daily target > 100,000 steps rejected
    expect(
      CreateChallengeSchema.safeParse({
        title: 'Impossible Streak',
        mode: 'streak',
        metric: 'steps',
        startDate: '2026-12-01',
        endDate: '2026-12-14',
        targetValue: 120_000,
      }).success,
    ).toBe(false);

    // endDate before startDate rejected
    expect(
      CreateChallengeSchema.safeParse({
        title: 'Backwards Dates',
        mode: 'group_goal',
        metric: 'distance_meters',
        startDate: '2026-12-14',
        endDate: '2026-12-01',
        targetValue: 500_000,
      }).success,
    ).toBe(false);
  });
});
