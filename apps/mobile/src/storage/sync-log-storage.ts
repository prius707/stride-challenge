import { SYNC_LOG_MAX_ENTRIES, type ActivitySource } from '@stride/shared';

export interface SyncLogEntry {
  id: string;
  timestamp: string;
  source: ActivitySource;
  endpoint: string;
  /** Exact JSON string transmitted over the wire so users can audit every field. */
  rawPayloadJson: string;
  status: 'success' | 'error';
  httpStatus: number | null;
  syncedCount: number;
  errorMessage: string | null;
}

export interface KeyValueStorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const SYNC_LOG_STORAGE_KEY = 'stride_challenge_privacy_sync_log_v1';

export function createAsyncStorageAdapter(): KeyValueStorageAdapter {
  return {
    async getItem(key) {
      const mod = await import('@react-native-async-storage/async-storage');
      return mod.default.getItem(key);
    },
    async setItem(key, value) {
      const mod = await import('@react-native-async-storage/async-storage');
      await mod.default.setItem(key, value);
    },
    async removeItem(key) {
      const mod = await import('@react-native-async-storage/async-storage');
      await mod.default.removeItem(key);
    },
  };
}

/**
 * Strictly on-device ring buffer storing only the last 5 outbound sync payloads
 * for the "Privacy & Sync Log" inspector screen. Never uploaded to any server.
 */
export class SyncLogStore {
  constructor(
    private readonly storage: KeyValueStorageAdapter = createAsyncStorageAdapter(),
    private readonly maxEntries: number = SYNC_LOG_MAX_ENTRIES,
  ) {}

  async list(): Promise<SyncLogEntry[]> {
    const raw = await this.storage.getItem(SYNC_LOG_STORAGE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SyncLogEntry[]).slice(0, this.maxEntries) : [];
    } catch {
      return [];
    }
  }

  async append(entry: SyncLogEntry): Promise<SyncLogEntry[]> {
    const existing = await this.list();
    const next = [entry, ...existing].slice(0, this.maxEntries);
    await this.storage.setItem(SYNC_LOG_STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  async clear(): Promise<void> {
    await this.storage.removeItem(SYNC_LOG_STORAGE_KEY);
  }
}

export const syncLogStore = new SyncLogStore();
