import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiClient, type StoredSession } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { PublicUser } from '../api/types.js';

interface AuthContextValue {
  user: PublicUser | null;
  isLoading: boolean;
  mockSourceEnabled: boolean;
  login: (username: string, password: string) => Promise<void>;
  signup: (input: {
    inviteCode: string;
    username: string;
    displayName: string;
    password: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  clearSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StoredSession | null>(() => apiClient.getSession());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [mockSourceEnabled, setMockSourceEnabled] = useState<boolean>(
    import.meta.env.VITE_ENABLE_MOCK_HEALTH === 'true',
  );

  useEffect(() => {
    return apiClient.onSessionChange((next) => {
      setSession(next);
    });
  }, []);

  useEffect(() => {
    let active = true;

    async function hydrate() {
      try {
        const health = await api.getHealth();
        if (active) {
          setMockSourceEnabled(
            health.mockSourceEnabled || import.meta.env.VITE_ENABLE_MOCK_HEALTH === 'true',
          );
        }
      } catch {
        // Ignore offline health probe errors during initial boot
      }

      const existing = apiClient.getSession();
      if (existing) {
        try {
          const { user } = await api.getMe();
          if (active) {
            const latest = apiClient.getSession();
            if (latest) {
              apiClient.setSession({ ...latest, user });
            }
          }
        } catch {
          // If session is no longer valid and refresh failed, ApiClient clears it
        }
      }

      if (active) {
        setIsLoading(false);
      }
    }

    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api.login({ username, password });
    apiClient.setSession({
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
      const res = await api.signup(input);
      apiClient.setSession({
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        user: res.user,
      });
    },
    [],
  );

  const logout = useCallback(async () => {
    const current = apiClient.getSession();
    apiClient.clearSession();
    if (current?.refreshToken) {
      await api.logout(current.refreshToken).catch(() => undefined);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const current = apiClient.getSession();
    if (!current) return;
    const { user } = await api.getMe();
    apiClient.setSession({ ...current, user });
  }, []);

  const clearSession = useCallback(() => {
    apiClient.clearSession();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      isLoading,
      mockSourceEnabled,
      login,
      signup,
      logout,
      refreshUser,
      clearSession,
    }),
    [session, isLoading, mockSourceEnabled, login, signup, logout, refreshUser, clearSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
