import type { AuthResponse, PublicUser } from './types.js';

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

export interface SessionStorageAdapter {
  get(): StoredSession | null;
  set(session: StoredSession): void;
  clear(): void;
}

export interface ApiErrorIssue {
  path?: string;
  date?: string;
  reason?: string;
  message: string;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly issues?: ApiErrorIssue[];

  constructor(status: number, code: string, message: string, issues?: ApiErrorIssue[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

const STORAGE_KEY = 'stride_challenge_session_v1';

export function createBrowserSessionStorage(): SessionStorageAdapter {
  return {
    get() {
      if (typeof window === 'undefined') return null;
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredSession>;
        if (
          typeof parsed.accessToken === 'string' &&
          typeof parsed.refreshToken === 'string' &&
          parsed.user &&
          typeof parsed.user.id === 'string'
        ) {
          return parsed as StoredSession;
        }
        return null;
      } catch {
        return null;
      }
    },
    set(session) {
      if (typeof window === 'undefined') return;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    },
    clear() {
      if (typeof window === 'undefined') return;
      window.localStorage.removeItem(STORAGE_KEY);
    },
  };
}

export interface ApiClientOptions {
  baseUrl: string;
  storage: SessionStorageAdapter;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly storage: SessionStorageAdapter;
  private readonly fetchImpl: typeof fetch;
  private refreshInFlight: Promise<StoredSession | null> | null = null;
  private listeners = new Set<(session: StoredSession | null) => void>();

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.storage = options.storage;
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getSession(): StoredSession | null {
    return this.storage.get();
  }

  public setSession(session: StoredSession): void {
    this.storage.set(session);
    this.emitSession(session);
  }

  public clearSession(): void {
    this.storage.clear();
    this.emitSession(null);
  }

  public onSessionChange(listener: (session: StoredSession | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitSession(session: StoredSession | null): void {
    for (const listener of this.listeners) {
      listener(session);
    }
  }

  public async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const auth = options.auth ?? true;
    const response = await this.performFetch(path, options, auth);

    // On 401 with an active refresh token, perform a single-flight rotation and retry once.
    if (response.status === 401 && auth) {
      const currentSession = this.storage.get();
      if (currentSession?.refreshToken) {
        const refreshed = await this.refreshSessionSingleFlight(currentSession.refreshToken);
        if (refreshed) {
          const retryResponse = await this.performFetch(path, options, true);
          return this.parseResponse<T>(retryResponse);
        }
      }
    }

    return this.parseResponse<T>(response);
  }

  private async performFetch(
    path: string,
    options: RequestOptions,
    attachAuth: boolean,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (attachAuth) {
      const session = this.storage.get();
      if (session?.accessToken) {
        headers.Authorization = `Bearer ${session.accessToken}`;
      }
    }

    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  }

  private async refreshSessionSingleFlight(refreshToken: string): Promise<StoredSession | null> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = (async () => {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/api/v1/auth/refresh`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refreshToken }),
        });

        if (!res.ok) {
          this.clearSession();
          return null;
        }

        const data = (await res.json()) as AuthResponse;
        const nextSession: StoredSession = {
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          user: data.user,
        };
        this.setSession(nextSession);
        return nextSession;
      } catch {
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const payload = isJson ? await response.json().catch(() => null) : await response.text();

    if (!response.ok) {
      const obj =
        typeof payload === 'object' && payload !== null
          ? (payload as { error?: string; message?: string; issues?: ApiErrorIssue[] })
          : null;
      throw new ApiError(
        response.status,
        obj?.error ?? 'REQUEST_FAILED',
        obj?.message ?? `Request failed with status ${response.status}`,
        obj?.issues,
      );
    }

    return payload as T;
  }
}

export function resolveApiBaseUrl(): string {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL
      ? import.meta.env.VITE_API_URL
      : 'http://localhost:3001';
  return configured.replace(/\/+$/, '');
}

export const apiClient = new ApiClient({
  baseUrl: resolveApiBaseUrl(),
  storage: createBrowserSessionStorage(),
});
