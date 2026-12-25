import type { PublicUser } from '../api/types.js';

export interface MobileStoredSession {
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

export interface AsyncSessionStorage {
  get(): Promise<MobileStoredSession | null>;
  set(session: MobileStoredSession): Promise<void>;
  clear(): Promise<void>;
}

const SESSION_KEY = 'stride_challenge_mobile_session_v1';

export function createSecureStoreSessionStorage(): AsyncSessionStorage {
  return {
    async get() {
      const SecureStore = await import('expo-secure-store');
      const raw = await SecureStore.getItemAsync(SESSION_KEY);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as Partial<MobileStoredSession>;
        if (
          typeof parsed.accessToken === 'string' &&
          typeof parsed.refreshToken === 'string' &&
          parsed.user &&
          typeof parsed.user.id === 'string'
        ) {
          return parsed as MobileStoredSession;
        }
        return null;
      } catch {
        return null;
      }
    },
    async set(session) {
      const SecureStore = await import('expo-secure-store');
      await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
    },
    async clear() {
      const SecureStore = await import('expo-secure-store');
      await SecureStore.deleteItemAsync(SESSION_KEY);
    },
  };
}
