import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, Platform } from 'react-native';
import { mobileApiClient } from '../api/client.js';
import { mobileApi } from '../api/endpoints.js';
import type { PublicUser } from '../api/types.js';
import { getMobileConfig } from '../config.js';
import { HealthConnectProvider } from '../health/health-connect.js';
import { HealthKitProvider } from '../health/healthkit.js';
import { MockHealthProvider, type MobileMockScenario } from '../health/mock-provider.js';
import { SyncManager, type SyncExecutionResult } from '../health/sync-manager.js';
import type { HealthProvider } from '../health/types.js';
import type { MobileStoredSession } from '../storage/auth-storage.js';
import { syncLogStore, type SyncLogEntry } from '../storage/sync-log-storage.js';

interface AppContextValue {
  user: PublicUser | null;
  isLoading: boolean;
  canUseMockMode: boolean;
  useMockProvider: boolean;
  setUseMockProvider: (enabled: boolean) => void;
  mockScenario: MobileMockScenario;
  setMockScenario: (scenario: MobileMockScenario) => void;
  activeProvider: HealthProvider;
  isSyncing: boolean;
  lastSyncError: string | null;
  syncLog: SyncLogEntry[];
  login: (username: string, password: string) => Promise<void>;
  signup: (input: {
    inviteCode: string;
    username: string;
    displayName: string;
    password: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  clearSession: () => Promise<void>;
  refreshUser: () => Promise<void>;
  requestHealthPermissions: () => Promise<boolean>;
  syncNow: (trigger?: 'manual' | 'foreground') => Promise<SyncExecutionResult | null>;
  refreshSyncLog: () => Promise<void>;
  clearSyncLog: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const runtimeConfig = useMemo(() => getMobileConfig(), []);
  const [session, setSession] = useState<MobileStoredSession | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const [useMockProvider, setUseMockProvider] = useState(runtimeConfig.enableMockHealth);
  const [mockScenario, setMockScenarioState] = useState<MobileMockScenario>('realistic');
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [syncLog, setSyncLog] = useState<SyncLogEntry[]>([]);

  const healthKitProvider = useMemo(() => new HealthKitProvider(), []);
  const healthConnectProvider = useMemo(() => new HealthConnectProvider(), []);
  const mockProvider = useMemo(() => new MockHealthProvider('realistic'), []);
  const syncManager = useMemo(() => new SyncManager(mobileApi, syncLogStore), []);

  const setMockScenario = useCallback(
    (next: MobileMockScenario) => {
      mockProvider.setScenario(next);
      setMockScenarioState(next);
    },
    [mockProvider],
  );

  const activeProvider: HealthProvider = useMemo(() => {
    if (runtimeConfig.enableMockHealth && useMockProvider) {
      return mockProvider;
    }
    if (Platform.OS === 'ios') {
      return healthKitProvider;
    }
    if (Platform.OS === 'android') {
      return healthConnectProvider;
    }
    return mockProvider;
  }, [
    runtimeConfig.enableMockHealth,
    useMockProvider,
    mockProvider,
    healthKitProvider,
    healthConnectProvider,
  ]);

  const refreshSyncLog = useCallback(async () => {
    const entries = await syncLogStore.list();
    setSyncLog(entries);
  }, []);

  const clearSyncLog = useCallback(async () => {
    await syncLogStore.clear();
    setSyncLog([]);
  }, []);

  useEffect(() => {
    return mobileApiClient.onSessionChange((next) => setSession(next));
  }, []);

  useEffect(() => {
    let mounted = true;
    async function boot() {
      const [hydrated] = await Promise.all([mobileApiClient.hydrate(), refreshSyncLog()]);
      if (mounted) {
        setSession(hydrated);
      }
      if (hydrated) {
        try {
          const { user } = await mobileApi.getMe();
          const current = mobileApiClient.getCachedSession();
          if (mounted && current) {
            await mobileApiClient.setSession({ ...current, user });
          }
        } catch {
          // Invalid session already cleared by MobileApiClient
        }
      }
      if (mounted) setIsLoading(false);
    }
    void boot();
    return () => {
      mounted = false;
    };
  }, [refreshSyncLog]);

  const refreshUser = useCallback(async () => {
    const current = mobileApiClient.getCachedSession();
    if (!current) return;
    const { user } = await mobileApi.getMe();
    await mobileApiClient.setSession({ ...current, user });
  }, []);

  const syncNow = useCallback(
    async (trigger: 'manual' | 'foreground' = 'manual'): Promise<SyncExecutionResult | null> => {
      if (!mobileApiClient.getCachedSession()) return null;
      setIsSyncing(true);
      setLastSyncError(null);
      try {
        const result = await syncManager.sync(activeProvider, { trigger });
        await refreshSyncLog();
        if (!result.skipped) {
          await refreshUser().catch(() => undefined);
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Sync failed';
        setLastSyncError(message);
        await refreshSyncLog();
        return null;
      } finally {
        setIsSyncing(false);
      }
    },
    [activeProvider, syncManager, refreshSyncLog, refreshUser],
  );

  // Foreground auto-sync when app resumes (throttled inside SyncManager)
  const appStateRef = useRef<string>(AppState.currentState ?? 'active');
  useEffect(() => {
    if (!session) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (
        (appStateRef.current === 'background' || appStateRef.current === 'inactive') &&
        nextState === 'active'
      ) {
        void syncNow('foreground');
      }
      appStateRef.current = nextState;
    });
    return () => sub.remove();
  }, [session, syncNow]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await mobileApi.login({ username, password });
    await mobileApiClient.setSession({
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      user: res.user,
    });
  }, []);

  const signup = useCallback(
    async (input: {
      inviteCode: string;
      username: string;
      displayName: string;
      password: string;
    }) => {
      const res = await mobileApi.signup(input);
      await mobileApiClient.setSession({
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        user: res.user,
      });
    },
    [],
  );

  const logout = useCallback(async () => {
    const current = mobileApiClient.getCachedSession();
    await mobileApiClient.clearSession();
    if (current?.refreshToken) {
      await mobileApi.logout(current.refreshToken).catch(() => undefined);
    }
  }, []);

  const clearSession = useCallback(async () => {
    await mobileApiClient.clearSession();
  }, []);

  const requestHealthPermissions = useCallback(async () => {
    return activeProvider.requestPermissions();
  }, [activeProvider]);

  const value = useMemo<AppContextValue>(
    () => ({
      user: session?.user ?? null,
      isLoading,
      canUseMockMode: runtimeConfig.enableMockHealth,
      useMockProvider,
      setUseMockProvider,
      mockScenario,
      setMockScenario,
      activeProvider,
      isSyncing,
      lastSyncError,
      syncLog,
      login,
      signup,
      logout,
      clearSession,
      refreshUser,
      requestHealthPermissions,
      syncNow,
      refreshSyncLog,
      clearSyncLog,
    }),
    [
      session,
      isLoading,
      runtimeConfig.enableMockHealth,
      useMockProvider,
      mockScenario,
      setMockScenario,
      activeProvider,
      isSyncing,
      lastSyncError,
      syncLog,
      login,
      signup,
      logout,
      clearSession,
      refreshUser,
      requestHealthPermissions,
      syncNow,
      refreshSyncLog,
      clearSyncLog,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside <AppProvider>');
  }
  return ctx;
}
