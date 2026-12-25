import { describe, expect, it } from 'vitest';
import { MobileApiError } from '../src/api/client.js';
import { MockHealthProvider } from '../src/health/mock-provider.js';
import { SyncManager, serializeMinimalSyncPayload } from '../src/health/sync-manager.js';
import {
  SyncLogStore,
  type KeyValueStorageAdapter,
} from '../src/storage/sync-log-storage.js';

function createMemoryKv(): KeyValueStorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => {
      map.set(k, v);
    },
    removeItem: async (k) => {
      map.delete(k);
    },
  };
}

describe('SyncManager & On-Device 5-Entry Privacy & Sync Log', () => {
  it('strips any stray fields and logs the exact verbatim JSON payload sent on the wire', async () => {
    const kv = createMemoryKv();
    const logStore = new SyncLogStore(kv, 5);
    const sentPayloads: string[] = [];

    const transport = {
      syncActivityRawJson: async (raw: string) => {
        sentPayloads.push(raw);
        return {
          syncedCount: 14,
          syncedAt: '2026-12-25T12:00:00Z',
          acceptedDates: [],
        };
      },
    };

    const manager = new SyncManager(
      transport,
      logStore,
      300_000,
      () => new Date(2026, 11, 25, 12, 0, 0),
    );
    const provider = new MockHealthProvider('realistic');

    const res = await manager.sync(provider, { trigger: 'manual' });
    expect(res.skipped).toBe(false);
    expect(res.syncedCount).toBe(14);
    expect(sentPayloads).toHaveLength(1);

    const logged = await logStore.list();
    expect(logged).toHaveLength(1);
    expect(logged[0]!.rawPayloadJson).toBe(sentPayloads[0]);

    const parsed = JSON.parse(logged[0]!.rawPayloadJson) as {
      source: string;
      entries: Array<Record<string, unknown>>;
    };
    expect(Object.keys(parsed).sort()).toEqual(['entries', 'source']);
    expect(parsed.entries).toHaveLength(14);
    expect(Object.keys(parsed.entries[0]!).sort()).toEqual(['date', 'distance_meters', 'steps']);

    // Verify serializeMinimalSyncPayload strips accidental extra properties
    const dirtyEntry = {
      date: '2026-12-25',
      steps: 8_000,
      distance_meters: 6_000,
      heartRate: 72,
      deviceModel: 'iPhone',
    };
    const cleaned = serializeMinimalSyncPayload('healthkit', [dirtyEntry]);
    expect(cleaned).not.toContain('heartRate');
    expect(cleaned).not.toContain('deviceModel');
  });

  it('caps the Privacy & Sync Log ring buffer at 5 entries and throttles rapid foreground syncs', async () => {
    const kv = createMemoryKv();
    const logStore = new SyncLogStore(kv, 5);
    let nowMs = new Date('2026-12-25T12:00:00Z').getTime();

    const transport = {
      syncActivityRawJson: async () => ({
        syncedCount: 14,
        syncedAt: new Date(nowMs).toISOString(),
        acceptedDates: [],
      }),
    };

    const manager = new SyncManager(transport, logStore, 300_000, () => new Date(nowMs));
    const provider = new MockHealthProvider('realistic');

    // Run 7 manual syncs -> ring buffer retains strictly the latest 5
    for (let i = 0; i < 7; i += 1) {
      nowMs += 1_000;
      await manager.sync(provider, { trigger: 'manual' });
    }
    const entries = await logStore.list();
    expect(entries).toHaveLength(5);
    // Newest entry first
    expect(new Date(entries[0]!.timestamp).getTime()).toBeGreaterThan(
      new Date(entries[4]!.timestamp).getTime(),
    );

    // Foreground sync 10 seconds later is throttled
    nowMs += 10_000;
    const throttled = await manager.sync(provider, { trigger: 'foreground' });
    expect(throttled.skipped).toBe(true);
    expect(throttled.reason).toBe('throttled');

    // Foreground sync after 5-minute window runs cleanly
    nowMs += 300_000;
    const allowed = await manager.sync(provider, { trigger: 'foreground' });
    expect(allowed.skipped).toBe(false);
  });

  it('records failed sync attempts in the Privacy & Sync Log with HTTP status and error message', async () => {
    const kv = createMemoryKv();
    const logStore = new SyncLogStore(kv, 5);

    const transport = {
      syncActivityRawJson: async () => {
        throw new MobileApiError(400, 'VALIDATION_ERROR', 'Steps exceed 100,000 daily cap');
      },
    };

    const manager = new SyncManager(transport, logStore);
    const provider = new MockHealthProvider('invalid_spike');

    await expect(manager.sync(provider, { trigger: 'manual' })).rejects.toThrow(
      'Steps exceed 100,000 daily cap',
    );

    const logs = await logStore.list();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status: 'error',
      httpStatus: 400,
      errorMessage: 'Steps exceed 100,000 daily cap',
    });
  });
});
