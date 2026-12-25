import { ActivitySyncPayloadSchema } from '@stride/shared';
import { describe, expect, it } from 'vitest';
import {
  HC_RECORDING_METHOD_MANUAL_ENTRY,
  HC_SDK_AVAILABLE,
  HealthConnectProvider,
  computeHealthConnectMetricByDay,
  type HealthConnectBridge,
} from '../src/health/health-connect.js';
import {
  HEALTHKIT_READ_IDENTIFIERS,
  HK_OPERATOR_EQUAL_TO,
  HealthKitProvider,
  buildHealthKitSensorOnlyFilter,
  type HealthKitBridge,
} from '../src/health/healthkit.js';
import { MockHealthProvider } from '../src/health/mock-provider.js';

describe('HealthKitProvider (iOS strict permissions & HKWasUserEntered filter)', () => {
  it('requests strictly read-only StepCount & DistanceWalkingRunning with zero write types', async () => {
    let capturedAuth: unknown = null;
    const capturedQueries: Array<{ identifier: string; unit: string; filter: unknown }> = [];

    const fakeBridge: HealthKitBridge = {
      isHealthDataAvailable: () => true,
      requestAuthorization: async (input) => {
        capturedAuth = input;
        return true;
      },
      queryStatisticsCollectionForQuantity: async (
        identifier,
        _statistics,
        _anchor,
        _interval,
        options,
      ) => {
        capturedQueries.push({ identifier, unit: options.unit, filter: options.filter });
        if (identifier === 'HKQuantityTypeIdentifierStepCount') {
          return [{ startDate: new Date(2026, 11, 25, 0, 0, 0), sumQuantity: { quantity: 9421.6, unit: 'count' } }];
        }
        return [{ startDate: new Date(2026, 11, 25, 0, 0, 0), sumQuantity: { quantity: 7112.4, unit: 'm' } }];
      },
    };

    const provider = new HealthKitProvider(async () => fakeBridge);
    expect(await provider.isAvailable()).toBe(true);
    expect(await provider.requestPermissions()).toBe(true);

    expect(capturedAuth).toEqual({
      toRead: HEALTHKIT_READ_IDENTIFIERS,
      toShare: [],
    });

    const entries = await provider.fetchDailyTotals(14, new Date(2026, 11, 25, 14, 0, 0));
    expect(entries).toHaveLength(14);
    expect(entries[13]).toEqual({
      date: '2026-12-25',
      steps: 9422,
      distance_meters: 7112,
    });
    expect(Object.keys(entries[13]!).sort()).toEqual(['date', 'distance_meters', 'steps']);

    // Verify native HKWasUserEntered exclusion filter on both queries
    expect(capturedQueries).toHaveLength(2);
    for (const q of capturedQueries) {
      expect(q.filter).toMatchObject({
        NOT: [
          {
            metadata: {
              withMetadataKey: 'HKWasUserEntered',
              operatorType: HK_OPERATOR_EQUAL_TO,
              value: true,
            },
          },
        ],
      });
    }

    const filter = buildHealthKitSensorOnlyFilter(new Date(2026, 11, 12), new Date(2026, 11, 25));
    expect(filter.NOT[0]!.metadata.withMetadataKey).toBe('HKWasUserEntered');
  });
});

describe('HealthConnectProvider (Android manual-entry exclusion + dedup hybrid)', () => {
  it('uses OS-deduplicated aggregates when no manual entries exist and strips manual entries accurately', () => {
    const dates = ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];

    const aggregates = [
      // Dec 22: phone + watch overlap deduplicated by OS to 8,200 (zero manual records)
      { startTime: '2026-12-22T00:00:00', endTime: '2026-12-23T00:00:00', value: 8_200 },
      // Dec 23: 7,000 real + 15,000 manually typed in separate window -> agg = 22,000
      { startTime: '2026-12-23T00:00:00', endTime: '2026-12-24T00:00:00', value: 22_000 },
      // Dec 24: 100% manually typed 20,000 steps -> MUST become 0
      { startTime: '2026-12-24T00:00:00', endTime: '2026-12-25T00:00:00', value: 20_000 },
      // Dec 25: overlapping manual 15,000 eclipsed sensor 6,000 in same hour -> agg = 15,000
      { startTime: '2026-12-25T00:00:00', endTime: '2026-12-26T00:00:00', value: 15_000 },
    ];

    const rawSamples = [
      // Dec 22: overlapping phone (8,000) + watch (8,200) automated/unknown -> NO manual entries
      { startTime: '2026-12-22T09:00:00', endTime: '2026-12-22T10:00:00', value: 8_000, recordingMethod: 2 },
      { startTime: '2026-12-22T09:00:00', endTime: '2026-12-22T10:00:00', value: 8_200, recordingMethod: 0 },

      // Dec 23: 7,000 sensor + 15,000 manual
      { startTime: '2026-12-23T08:00:00', endTime: '2026-12-23T09:00:00', value: 7_000, recordingMethod: 2 },
      {
        startTime: '2026-12-23T18:00:00',
        endTime: '2026-12-23T18:30:00',
        value: 15_000,
        recordingMethod: HC_RECORDING_METHOD_MANUAL_ENTRY,
      },

      // Dec 24: strictly manual
      {
        startTime: '2026-12-24T12:00:00',
        endTime: '2026-12-24T13:00:00',
        value: 20_000,
        recordingMethod: HC_RECORDING_METHOD_MANUAL_ENTRY,
      },

      // Dec 25: overlapping sensor (6,000) + manual (15,000) in exact same interval
      { startTime: '2026-12-25T10:00:00', endTime: '2026-12-25T11:00:00', value: 6_000, recordingMethod: 2 },
      {
        startTime: '2026-12-25T10:00:00',
        endTime: '2026-12-25T11:00:00',
        value: 15_000,
        recordingMethod: HC_RECORDING_METHOD_MANUAL_ENTRY,
      },
    ];

    const result = computeHealthConnectMetricByDay(dates, aggregates, rawSamples);
    expect(result.get('2026-12-22')).toBe(8_200);
    expect(result.get('2026-12-23')).toBe(7_000);
    expect(result.get('2026-12-24')).toBe(0);
    expect(result.get('2026-12-25')).toBe(6_000);
  });

  it('fetches 14-day local backfill strictly returning { date, steps, distance_meters }', async () => {
    const fakeBridge: HealthConnectBridge = {
      getSdkStatus: async () => HC_SDK_AVAILABLE,
      initialize: async () => true,
      requestReadPermissions: async () => true,
      aggregateStepsByDay: async () => [
        { startTime: '2026-12-25T00:00:00', endTime: '2026-12-26T00:00:00', value: 11_200 },
      ],
      aggregateDistanceMetersByDay: async () => [
        { startTime: '2026-12-25T00:00:00', endTime: '2026-12-26T00:00:00', value: 8_450.7 },
      ],
      readStepSamples: async () => [],
      readDistanceMeterSamples: async () => [],
    };

    const provider = new HealthConnectProvider(async () => fakeBridge);
    expect(await provider.isAvailable()).toBe(true);
    expect(await provider.requestPermissions()).toBe(true);

    const entries = await provider.fetchDailyTotals(14, new Date(2026, 11, 25, 10, 0, 0));
    expect(entries).toHaveLength(14);
    expect(entries[13]).toEqual({
      date: '2026-12-25',
      steps: 11_200,
      distance_meters: 8_451,
    });
    expect(
      ActivitySyncPayloadSchema.safeParse({ source: provider.source, entries }).success,
    ).toBe(true);
  });
});

describe('MockHealthProvider (Dev mode)', () => {
  it('generates schema-valid 14-day datasets and supports invalid_spike scenario', async () => {
    const provider = new MockHealthProvider('streak_8k');
    const streakEntries = await provider.fetchDailyTotals(14, new Date(2026, 11, 25, 10, 0, 0));
    expect(streakEntries).toHaveLength(14);
    expect(streakEntries.every((e) => e.steps >= 8_000)).toBe(true);
    expect(
      ActivitySyncPayloadSchema.safeParse({ source: 'mock', entries: streakEntries }).success,
    ).toBe(true);

    provider.setScenario('invalid_spike');
    const spikeEntries = await provider.fetchDailyTotals(14, new Date(2026, 11, 25, 10, 0, 0));
    expect(spikeEntries[13]!.steps).toBe(150_000);
    expect(
      ActivitySyncPayloadSchema.safeParse({ source: 'mock', entries: spikeEntries }).success,
    ).toBe(false);
  });
});
