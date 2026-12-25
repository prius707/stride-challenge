import type { DailyActivityEntry } from '@stride/shared';

export type DeviceHealthSource = 'healthkit' | 'health_connect' | 'mock';

export interface HealthProvider {
  readonly source: DeviceHealthSource;
  readonly displayName: string;
  isAvailable(): Promise<boolean>;
  requestPermissions(): Promise<boolean>;
  /**
   * Queries on-device health storage locally, excludes manually entered records,
   * aggregates into one total per local calendar date, and returns ONLY
   * `{ date, steps, distance_meters }` — never raw samples or device metadata.
   */
  fetchDailyTotals(days?: number, now?: Date): Promise<DailyActivityEntry[]>;
}
