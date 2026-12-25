import {
  SYNC_BACKFILL_DAYS,
  formatLocalCalendarDate,
  getBackfillDateRange,
  type DailyActivityEntry,
} from '@stride/shared';
import type { HealthProvider } from './types.js';

export type MobileMockScenario = 'realistic' | 'streak_8k' | 'high_volume' | 'invalid_spike';

const REALISTIC_STEPS = [
  6_420, 9_150, 7_840, 11_210, 5_380, 12_640, 8_490,
  7_120, 9_880, 10_420, 6_890, 8_950, 11_730, 8_320,
];

/**
 * Dev-mode HealthProvider generating synthetic 14-day step/distance totals so
 * challenge math, leaderboards, and the Privacy & Sync Log can be tested in
 * simulators before compiling native HealthKit / Health Connect binaries.
 */
export class MockHealthProvider implements HealthProvider {
  public readonly source = 'mock' as const;
  public readonly displayName = 'Mock Health Provider (Dev Mode)';

  constructor(private scenario: MobileMockScenario = 'realistic') {}

  setScenario(next: MobileMockScenario): void {
    this.scenario = next;
  }

  getScenario(): MobileMockScenario {
    return this.scenario;
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async requestPermissions(): Promise<boolean> {
    return true;
  }

  async fetchDailyTotals(
    days: number = SYNC_BACKFILL_DAYS,
    now: Date = new Date(),
  ): Promise<DailyActivityEntry[]> {
    const todayStr = formatLocalCalendarDate(now);
    const { dates } = getBackfillDateRange(todayStr, days);

    return dates.map((date, idx) => {
      let steps: number;
      switch (this.scenario) {
        case 'realistic':
          steps = REALISTIC_STEPS[idx % REALISTIC_STEPS.length]!;
          break;
        case 'streak_8k':
          steps = 8_250 + ((idx * 541) % 3_200);
          break;
        case 'high_volume':
          steps = 14_500 + ((idx * 983) % 7_500);
          break;
        case 'invalid_spike':
          // Intentionally exceeds 100,000 steps on the final day to verify server-side rejection
          steps = idx === dates.length - 1 ? 150_000 : 8_000;
          break;
      }

      return {
        date,
        steps,
        distance_meters: Math.round(steps * 0.76),
      };
    });
  }
}
