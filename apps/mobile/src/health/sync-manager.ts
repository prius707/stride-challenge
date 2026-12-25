import { SYNC_BACKFILL_DAYS, type DailyActivityEntry } from '@stride/shared';
import { MobileApiError } from '../api/client.js';
import type { SyncActivityResponse } from '../api/types.js';
import type { SyncLogEntry, SyncLogStore } from '../storage/sync-log-storage.js';
import type { HealthProvider } from './types.js';

export interface SyncTransport {
  syncActivityRawJson(rawPayloadJson: string): Promise<SyncActivityResponse>;
}

export interface SyncExecutionResult {
  skipped: boolean;
  reason?: 'throttled';
  syncedCount: number;
  syncedAt: string | null;
  logEntry?: SyncLogEntry;
  entries: DailyActivityEntry[];
}

const DEFAULT_FOREGROUND_THROTTLE_MS = 5 * 60_000; // 5 minutes

/**
 * Strips any accidental extra properties and builds the exact minimal JSON wire
 * payload `{ source, entries: [{ date, steps, distance_meters }] }`.
 */
export function serializeMinimalSyncPayload(
  source: HealthProvider['source'],
  entries: readonly DailyActivityEntry[],
): string {
  const sanitizedEntries = entries.map((e) => ({
    date: e.date,
    steps: Math.max(0, Math.round(e.steps)),
    distance_meters: Math.max(0, Math.round(e.distance_meters)),
  }));

  return JSON.stringify(
    {
      source,
      entries: sanitizedEntries,
    },
    null,
    2,
  );
}

/**
 * Coordinates 14-day local backfill syncs (both manual "Sync Now" and throttled
 * foreground app-open syncs) while recording the exact outbound JSON string into
 * the on-device 5-entry Privacy & Sync Log ring buffer.
 */
export class SyncManager {
  private lastAutoSyncMs: number | null = null;

  constructor(
    private readonly transport: SyncTransport,
    private readonly logStore: SyncLogStore,
    private readonly throttleMs: number = DEFAULT_FOREGROUND_THROTTLE_MS,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  async sync(
    provider: HealthProvider,
    options: { trigger: 'manual' | 'foreground'; days?: number } = { trigger: 'manual' },
  ): Promise<SyncExecutionResult> {
    const now = this.nowFn();
    if (
      options.trigger === 'foreground' &&
      this.lastAutoSyncMs !== null &&
      now.getTime() - this.lastAutoSyncMs < this.throttleMs
    ) {
      return {
        skipped: true,
        reason: 'throttled',
        syncedCount: 0,
        syncedAt: null,
        entries: [],
      };
    }

    const days = options.days ?? SYNC_BACKFILL_DAYS;
    const entries = await provider.fetchDailyTotals(days, now);
    const rawPayloadJson = serializeMinimalSyncPayload(provider.source, entries);
    const logId = `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const response = await this.transport.syncActivityRawJson(rawPayloadJson);
      this.lastAutoSyncMs = now.getTime();

      const logEntry: SyncLogEntry = {
        id: logId,
        timestamp: now.toISOString(),
        source: provider.source,
        endpoint: 'POST /api/v1/activity/sync',
        rawPayloadJson,
        status: 'success',
        httpStatus: 200,
        syncedCount: response.syncedCount,
        errorMessage: null,
      };
      await this.logStore.append(logEntry);

      return {
        skipped: false,
        syncedCount: response.syncedCount,
        syncedAt: response.syncedAt,
        logEntry,
        entries,
      };
    } catch (error) {
      const httpStatus = error instanceof MobileApiError ? error.status : null;
      const errorMessage = error instanceof Error ? error.message : String(error);

      const logEntry: SyncLogEntry = {
        id: logId,
        timestamp: now.toISOString(),
        source: provider.source,
        endpoint: 'POST /api/v1/activity/sync',
        rawPayloadJson,
        status: 'error',
        httpStatus,
        syncedCount: 0,
        errorMessage,
      };
      await this.logStore.append(logEntry);
      throw error;
    }
  }
}
