import {
  SYNC_BACKFILL_DAYS,
  formatLocalCalendarDate,
  getBackfillDateRange,
  type DailyActivityEntry,
} from '@stride/shared';
import type { HealthProvider } from './types.js';

export const HEALTH_CONNECT_READ_PERMISSIONS = [
  { accessType: 'read', recordType: 'Steps' },
  { accessType: 'read', recordType: 'Distance' },
] as const;

/** Matches `SdkAvailabilityStatus.SDK_AVAILABLE` (3) in `react-native-health-connect`. */
export const HC_SDK_AVAILABLE = 3;

/** Matches `RecordingMethod.RECORDING_METHOD_MANUAL_ENTRY` (3) in `react-native-health-connect`. */
export const HC_RECORDING_METHOD_MANUAL_ENTRY = 3;

export interface HealthConnectBucket {
  startTime: string;
  endTime: string;
  value: number;
}

export interface HealthConnectRawIntervalSample {
  startTime: string;
  endTime: string;
  value: number;
  recordingMethod?: number;
}

export interface HealthConnectBridge {
  getSdkStatus(): Promise<number>;
  initialize(): Promise<boolean>;
  requestReadPermissions(): Promise<boolean>;
  aggregateStepsByDay(startLocalIso: string, endLocalIso: string): Promise<HealthConnectBucket[]>;
  aggregateDistanceMetersByDay(
    startLocalIso: string,
    endLocalIso: string,
  ): Promise<HealthConnectBucket[]>;
  readStepSamples(startIso: string, endIso: string): Promise<HealthConnectRawIntervalSample[]>;
  readDistanceMeterSamples(
    startIso: string,
    endIso: string,
  ): Promise<HealthConnectRawIntervalSample[]>;
}

function extractDateKey(isoOrLocalTimestamp: string): string {
  // Local timestamps from `aggregateGroupByPeriod` look like `2026-12-25T00:00:00`;
  // UTC/offset timestamps from `readRecords` are converted into local calendar date.
  if (/^\d{4}-\d{2}-\d{2}T/.test(isoOrLocalTimestamp) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(isoOrLocalTimestamp)) {
    return isoOrLocalTimestamp.slice(0, 10);
  }
  const parsed = new Date(isoOrLocalTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoOrLocalTimestamp.slice(0, 10);
  }
  return formatLocalCalendarDate(parsed);
}

/**
 * Interval-overlap deduplication fallback used ONLY on days where manual-entry
 * records eclipsed automated records inside Health Connect's aggregator.
 */
function deduplicateNonManualIntervals(
  samples: readonly HealthConnectRawIntervalSample[],
): number {
  if (samples.length === 0) return 0;

  const sorted = samples
    .map((s) => ({
      startMs: new Date(s.startTime).getTime(),
      endMs: new Date(s.endTime).getTime(),
      value: Math.max(0, s.value),
    }))
    .sort((a, b) => a.startMs - b.startMs);

  let total = 0;
  let clusterEnd = -Infinity;
  let clusterMax = 0;

  for (const item of sorted) {
    if (item.startMs >= clusterEnd) {
      total += clusterMax;
      clusterEnd = item.endMs;
      clusterMax = item.value;
    } else {
      clusterEnd = Math.max(clusterEnd, item.endMs);
      clusterMax = Math.max(clusterMax, item.value);
    }
  }

  return total + clusterMax;
}

/**
 * Pure on-device hybrid combining Health Connect's OS-level multi-source
 * deduplication (`aggregateGroupByPeriod`) with manual-entry exclusion
 * (`RecordingMethod.RECORDING_METHOD_MANUAL_ENTRY === 3`):
 *
 * - If a day has ZERO manual records (the normal case): uses `aggTotal` directly.
 * - If ALL records on a day are manual: returns `0`.
 * - If a day mixes sensor + manual records: subtracts manual volume from `aggTotal`
 *   when non-overlapping, or deduplicates the non-manual intervals when manual entries
 *   overlapped sensor intervals.
 */
export function computeHealthConnectMetricByDay(
  dates: readonly string[],
  aggregateBuckets: readonly HealthConnectBucket[],
  rawSamples: readonly HealthConnectRawIntervalSample[],
): Map<string, number> {
  const aggByDate = new Map<string, number>();
  for (const bucket of aggregateBuckets) {
    const key = extractDateKey(bucket.startTime);
    aggByDate.set(key, Math.max(0, bucket.value));
  }

  const samplesByDate = new Map<string, HealthConnectRawIntervalSample[]>();
  for (const sample of rawSamples) {
    const key = extractDateKey(sample.startTime);
    const list = samplesByDate.get(key) ?? [];
    list.push(sample);
    samplesByDate.set(key, list);
  }

  const totals = new Map<string, number>();
  for (const date of dates) {
    const aggTotal = aggByDate.get(date) ?? 0;
    const daySamples = samplesByDate.get(date) ?? [];

    let manualSum = 0;
    let hasManual = false;
    const nonManual: HealthConnectRawIntervalSample[] = [];

    for (const sample of daySamples) {
      if (sample.recordingMethod === HC_RECORDING_METHOD_MANUAL_ENTRY) {
        hasManual = true;
        manualSum += Math.max(0, sample.value);
      } else {
        nonManual.push(sample);
      }
    }

    if (!hasManual) {
      totals.set(date, Math.max(0, Math.round(aggTotal)));
      continue;
    }

    if (nonManual.length === 0) {
      totals.set(date, 0);
      continue;
    }

    const nonManualDedup = deduplicateNonManualIntervals(nonManual);
    const subtracted = aggTotal - manualSum;
    const cleaned = subtracted > 0 ? Math.min(subtracted, nonManualDedup) : nonManualDedup;
    totals.set(date, Math.max(0, Math.round(cleaned)));
  }

  return totals;
}

export function mergeHealthConnectDailyTotals(
  dates: readonly string[],
  stepBuckets: readonly HealthConnectBucket[],
  stepSamples: readonly HealthConnectRawIntervalSample[],
  distanceBuckets: readonly HealthConnectBucket[],
  distanceSamples: readonly HealthConnectRawIntervalSample[],
): DailyActivityEntry[] {
  const stepsMap = computeHealthConnectMetricByDay(dates, stepBuckets, stepSamples);
  const distanceMap = computeHealthConnectMetricByDay(dates, distanceBuckets, distanceSamples);

  return dates.map((date) => ({
    date,
    steps: stepsMap.get(date) ?? 0,
    distance_meters: distanceMap.get(date) ?? 0,
  }));
}

async function loadNativeHealthConnectBridge(): Promise<HealthConnectBridge> {
  const hc = await import('react-native-health-connect');

  async function readAllSteps(
    startIso: string,
    endIso: string,
  ): Promise<HealthConnectRawIntervalSample[]> {
    const all: HealthConnectRawIntervalSample[] = [];
    let pageToken: string | undefined;
    do {
      const res = await hc.readRecords('Steps', {
        timeRangeFilter: { operator: 'between', startTime: startIso, endTime: endIso },
        pageToken,
      });
      for (const record of res.records) {
        all.push({
          startTime: record.startTime,
          endTime: record.endTime,
          value: record.count,
          recordingMethod: record.metadata?.recordingMethod,
        });
      }
      pageToken = res.pageToken;
    } while (pageToken);
    return all;
  }

  async function readAllDistance(
    startIso: string,
    endIso: string,
  ): Promise<HealthConnectRawIntervalSample[]> {
    const all: HealthConnectRawIntervalSample[] = [];
    let pageToken: string | undefined;
    do {
      const res = await hc.readRecords('Distance', {
        timeRangeFilter: { operator: 'between', startTime: startIso, endTime: endIso },
        pageToken,
      });
      for (const record of res.records) {
        all.push({
          startTime: record.startTime,
          endTime: record.endTime,
          value: record.distance.inMeters,
          recordingMethod: record.metadata?.recordingMethod,
        });
      }
      pageToken = res.pageToken;
    } while (pageToken);
    return all;
  }

  return {
    getSdkStatus: () => hc.getSdkStatus(),
    initialize: () => hc.initialize(),
    requestReadPermissions: async () => {
      const granted = await hc.requestPermission([...HEALTH_CONNECT_READ_PERMISSIONS]);
      const hasSteps = granted.some(
        (p) => 'recordType' in p && p.recordType === 'Steps' && p.accessType === 'read',
      );
      const hasDistance = granted.some(
        (p) => 'recordType' in p && p.recordType === 'Distance' && p.accessType === 'read',
      );
      return hasSteps && hasDistance;
    },
    aggregateStepsByDay: async (startLocalIso, endLocalIso) => {
      const groups = await hc.aggregateGroupByPeriod({
        recordType: 'Steps',
        timeRangeFilter: { operator: 'between', startTime: startLocalIso, endTime: endLocalIso },
        timeRangeSlicer: { period: 'DAYS', length: 1 },
      });
      return groups.map((g) => ({
        startTime: g.startTime,
        endTime: g.endTime,
        value: g.result.COUNT_TOTAL ?? 0,
      }));
    },
    aggregateDistanceMetersByDay: async (startLocalIso, endLocalIso) => {
      const groups = await hc.aggregateGroupByPeriod({
        recordType: 'Distance',
        timeRangeFilter: { operator: 'between', startTime: startLocalIso, endTime: endLocalIso },
        timeRangeSlicer: { period: 'DAYS', length: 1 },
      });
      return groups.map((g) => ({
        startTime: g.startTime,
        endTime: g.endTime,
        value: g.result.DISTANCE?.inMeters ?? 0,
      }));
    },
    readStepSamples: readAllSteps,
    readDistanceMeterSamples: readAllDistance,
  };
}

export class HealthConnectProvider implements HealthProvider {
  public readonly source = 'health_connect' as const;
  public readonly displayName = 'Google Health Connect';

  constructor(
    private readonly bridgeLoader: () => Promise<HealthConnectBridge> = loadNativeHealthConnectBridge,
  ) {}

  async isAvailable(): Promise<boolean> {
    try {
      const bridge = await this.bridgeLoader();
      const status = await bridge.getSdkStatus();
      return status === HC_SDK_AVAILABLE;
    } catch {
      return false;
    }
  }

  async requestPermissions(): Promise<boolean> {
    const bridge = await this.bridgeLoader();
    const ok = await bridge.initialize();
    if (!ok) return false;
    return bridge.requestReadPermissions();
  }

  async fetchDailyTotals(
    days: number = SYNC_BACKFILL_DAYS,
    now: Date = new Date(),
  ): Promise<DailyActivityEntry[]> {
    const bridge = await this.bridgeLoader();
    await bridge.initialize();

    const todayStr = formatLocalCalendarDate(now);
    const { startDate: startStr, endDate: endStr, dates } = getBackfillDateRange(todayStr, days);

    // Local wall-clock strings (no `Z`) for `aggregateGroupByPeriod` day bucketing
    const startLocalIso = `${startStr}T00:00:00`;
    const endLocalIso = `${endStr}T23:59:59.999`;

    // Instant ISO bounds for `readRecords`
    const [sy, sm, sd] = startStr.split('-').map((n) => Number.parseInt(n, 10)) as [
      number,
      number,
      number,
    ];
    const startInstantIso = new Date(sy, sm - 1, sd, 0, 0, 0, 0).toISOString();
    const endInstantIso = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    ).toISOString();

    const [stepBuckets, distanceBuckets, stepSamples, distanceSamples] = await Promise.all([
      bridge.aggregateStepsByDay(startLocalIso, endLocalIso),
      bridge.aggregateDistanceMetersByDay(startLocalIso, endLocalIso),
      bridge.readStepSamples(startInstantIso, endInstantIso),
      bridge.readDistanceMeterSamples(startInstantIso, endInstantIso),
    ]);

    return mergeHealthConnectDailyTotals(
      dates,
      stepBuckets,
      stepSamples,
      distanceBuckets,
      distanceSamples,
    );
  }
}
