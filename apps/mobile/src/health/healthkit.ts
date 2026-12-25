import {
  SYNC_BACKFILL_DAYS,
  formatLocalCalendarDate,
  getBackfillDateRange,
  type DailyActivityEntry,
} from '@stride/shared';
import type { HealthProvider } from './types.js';

export const HEALTHKIT_READ_IDENTIFIERS = [
  'HKQuantityTypeIdentifierStepCount',
  'HKQuantityTypeIdentifierDistanceWalkingRunning',
] as const;

/**
 * Matches `ComparisonPredicateOperator.equalTo` (NSComparisonPredicate.Operator.equalTo = 4)
 * from `@react-native-healthkit/core`.
 */
export const HK_OPERATOR_EQUAL_TO = 4;

export interface HealthKitStatisticsBucket {
  readonly startDate?: Date;
  readonly sumQuantity?: {
    readonly quantity: number;
    readonly unit: string;
  };
}

export interface HealthKitBridge {
  isHealthDataAvailable(): boolean;
  requestAuthorization(input: {
    toRead: readonly (typeof HEALTHKIT_READ_IDENTIFIERS)[number][];
    toShare: readonly never[];
  }): Promise<boolean>;
  queryStatisticsCollectionForQuantity(
    identifier: (typeof HEALTHKIT_READ_IDENTIFIERS)[number],
    statistics: readonly ['cumulativeSum'],
    anchorDate: Date,
    intervalComponents: { readonly day: number },
    options: {
      unit: 'count' | 'm';
      filter: ReturnType<typeof buildHealthKitSensorOnlyFilter>;
    },
  ): Promise<readonly HealthKitStatisticsBucket[]>;
}

/**
 * Builds the native HealthKit `HKStatisticsCollectionQuery` filter that:
 * 1. Restricts queries to `[startDate, endDate]`.
 * 2. Excludes all manually entered records (`HKWasUserEntered == true`, i.e.
 *    `HKMetadataKeyWasUserEntered`) directly inside HealthKit before aggregation.
 */
export function buildHealthKitSensorOnlyFilter(startDate: Date, endDate: Date) {
  return {
    date: { startDate, endDate },
    NOT: [
      {
        metadata: {
          withMetadataKey: 'HKWasUserEntered',
          operatorType: HK_OPERATOR_EQUAL_TO,
          value: true,
        },
      },
    ],
  };
}

/**
 * Converts native HealthKit cumulative daily buckets into strictly minimal
 * `{ date, steps, distance_meters }` objects. Discards all source/device metadata.
 */
export function mergeHealthKitDailyBuckets(
  dates: readonly string[],
  stepBuckets: readonly HealthKitStatisticsBucket[],
  distanceBuckets: readonly HealthKitStatisticsBucket[],
): DailyActivityEntry[] {
  const stepsByDate = new Map<string, number>();
  for (const bucket of stepBuckets) {
    if (!bucket.startDate) continue;
    const key = formatLocalCalendarDate(bucket.startDate);
    const val = Math.max(0, Math.round(bucket.sumQuantity?.quantity ?? 0));
    stepsByDate.set(key, val);
  }

  const distanceByDate = new Map<string, number>();
  for (const bucket of distanceBuckets) {
    if (!bucket.startDate) continue;
    const key = formatLocalCalendarDate(bucket.startDate);
    const val = Math.max(0, Math.round(bucket.sumQuantity?.quantity ?? 0));
    distanceByDate.set(key, val);
  }

  return dates.map((date) => ({
    date,
    steps: stepsByDate.get(date) ?? 0,
    distance_meters: distanceByDate.get(date) ?? 0,
  }));
}

function createLocalMidnight(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map((n) => Number.parseInt(n, 10)) as [
    number,
    number,
    number,
  ];
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

async function loadNativeHealthKitBridge(): Promise<HealthKitBridge> {
  const mod = await import('@kingstinct/react-native-healthkit');
  const hk = mod.default;
  return {
    isHealthDataAvailable: () => hk.isHealthDataAvailable(),
    requestAuthorization: (input) =>
      hk.requestAuthorization({
        toRead: [...input.toRead],
        toShare: [],
      }),
    queryStatisticsCollectionForQuantity: (identifier, statistics, anchorDate, interval, options) =>
      hk.queryStatisticsCollectionForQuantity(identifier, statistics, anchorDate, interval, options),
  };
}

export class HealthKitProvider implements HealthProvider {
  public readonly source = 'healthkit' as const;
  public readonly displayName = 'Apple Health (HealthKit)';

  constructor(private readonly bridgeLoader: () => Promise<HealthKitBridge> = loadNativeHealthKitBridge) {}

  async isAvailable(): Promise<boolean> {
    try {
      const bridge = await this.bridgeLoader();
      return bridge.isHealthDataAvailable();
    } catch {
      return false;
    }
  }

  async requestPermissions(): Promise<boolean> {
    const bridge = await this.bridgeLoader();
    return bridge.requestAuthorization({
      toRead: HEALTHKIT_READ_IDENTIFIERS,
      toShare: [],
    });
  }

  async fetchDailyTotals(
    days: number = SYNC_BACKFILL_DAYS,
    now: Date = new Date(),
  ): Promise<DailyActivityEntry[]> {
    const bridge = await this.bridgeLoader();
    const todayStr = formatLocalCalendarDate(now);
    const { startDate: startStr, dates } = getBackfillDateRange(todayStr, days);

    const anchorDate = createLocalMidnight(startStr);
    const endDate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    );
    const filter = buildHealthKitSensorOnlyFilter(anchorDate, endDate);

    const [stepBuckets, distanceBuckets] = await Promise.all([
      bridge.queryStatisticsCollectionForQuantity(
        'HKQuantityTypeIdentifierStepCount',
        ['cumulativeSum'],
        anchorDate,
        { day: 1 },
        { unit: 'count', filter },
      ),
      bridge.queryStatisticsCollectionForQuantity(
        'HKQuantityTypeIdentifierDistanceWalkingRunning',
        ['cumulativeSum'],
        anchorDate,
        { day: 1 },
        { unit: 'm', filter },
      ),
    ]);

    return mergeHealthKitDailyBuckets(dates, stepBuckets, distanceBuckets);
  }
}
