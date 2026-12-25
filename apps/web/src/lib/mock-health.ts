import {
  formatLocalCalendarDate,
  getBackfillDateRange,
  type DailyActivityEntry,
} from '@stride/shared';

export type MockScenario = 'realistic' | 'streak_8k' | 'high_volume';

const REALISTIC_STEPS = [
  6_420, 9_150, 7_840, 11_210, 5_380, 12_640, 8_490,
  7_120, 9_880, 10_420, 6_890, 8_950, 11_730, 8_320,
];

/**
 * Generates a strict 14-day mock `{ date, steps, distance_meters }` backfill batch
 * for browser/simulator testing when dev mock health mode is enabled.
 */
export function generateMockActivityEntries(
  scenario: MockScenario = 'realistic',
  todayDate: string = formatLocalCalendarDate(new Date()),
): DailyActivityEntry[] {
  const { dates } = getBackfillDateRange(todayDate, 14);

  return dates.map((date, idx) => {
    let steps: number;
    switch (scenario) {
      case 'realistic':
        steps = REALISTIC_STEPS[idx % REALISTIC_STEPS.length]!;
        break;
      case 'streak_8k':
        steps = 8_200 + ((idx * 617) % 3_500);
        break;
      case 'high_volume':
        steps = 14_000 + ((idx * 1_123) % 8_000);
        break;
    }

    return {
      date,
      steps,
      distance_meters: Math.round(steps * 0.76),
    };
  });
}
