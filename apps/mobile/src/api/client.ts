import { getMobileConfig } from '../config.js';
import {
  createSecureStoreSessionStorage,
  type AsyncSessionStorage,
  type MobileStoredSession,
} from '../storage/auth-storage.js';
import type { AuthResponse } from './types.js';

export class MobileApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MobileApiError';
    this.status = status;
    this.code = code;
  }
}

export interface MobileRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  rawBody?: string;
  auth?: boolean;
}

export class MobileApiClient {
  private readonly baseUrl: string;
  private readonly storage: AsyncSessionStorage;
  private readonly fetchImpl: typeof fetch;
  private cachedSession: MobileStoredSession | null = null;
  private hydrated = false;
  private refreshInFlight: Promise<MobileStoredSession | null> | null = null;
  private listeners = new Set<(session: MobileStoredSession | null) => void>();

  constructor(options: {
    baseUrl: string;
    storage: AsyncSessionStorage;
    fetchImpl?: typeof fetch;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.storage = options.storage;
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  async hydrate(): Promise<MobileStoredSession | null> {
    if (!this.hydrated) {
      this.cachedSession = await this.storage.get();
      this.hydrated = true;
    }
    return this.cachedSession;
  }

  getCachedSession(): MobileStoredSession | null {
    return this.cachedSession;
  }

  async setSession(session: MobileStoredSession): Promise<void> {
    this.cachedSession = session;
    this.hydrated = true;
    await this.storage.set(session);
    this.emit(session);
  }

  async clearSession(): Promise<void> {
    this.cachedSession = null;
    this.hydrated = true;
    await this.storage.clear();
    this.emit(null);
  }

  onSessionChange(listener: (session: MobileStoredSession | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(session: MobileStoredSession | null): void {
    for (const listener of this.listeners) {
      listener(session);
    }
  }

  async request<T>(path: string, options: MobileRequestOptions = {}): Promise<T> {
    const auth = options.auth ?? true;
    if (auth && !this.hydrated) {
      await this.hydrate();
    }

    const res = await this.performFetch(path, options, auth);
    if (res.status === 401 && auth && this.cachedSession?.refreshToken) {
      const refreshed = await this.refreshSingleFlight(this.cachedSession.refreshToken);
      if (refreshed) {
        const retry = await this.performFetch(path, options, true);
        return this.parseResponse<T>(retry);
      }
    }

    return this.parseResponse<T>(res);
  }

  private async performFetch(
    path: string,
    options: MobileRequestOptions,
    attachAuth: boolean,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    const bodyString =
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined;

    if (bodyString !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (attachAuth && this.cachedSession?.accessToken) {
      headers.Authorization = `Bearer ${this.cachedSession.accessToken}`;
    }

    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: bodyString,
    });
  }

  private async refreshSingleFlight(refreshToken: string): Promise<MobileStoredSession | null> {
    if (this.refreshInFlight) return this.refreshInFlight;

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
          await this.clearSession();
          return null;
        }

        const data = (await res.json()) as AuthResponse;
        const next: MobileStoredSession = {
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          user: data.user,
        };
        await this.setSession(next);
        return next;
      } catch {
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;

    const ct = response.headers.get('content-type') ?? '';
    const payload = ct.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text();

    if (!response.ok) {
      const obj =
        typeof payload === 'object' && payload !== null
          ? (payload as { error?: string; message?: string })
          : null;
      throw new MobileApiError(
        response.status,
        obj?.error ?? 'REQUEST_FAILED',
        obj?.message ?? `Request failed with status ${response.status}`,
      );
    }

    return payload as T;
  }
}

export const mobileApiClient = new MobileApiClient({
  baseUrl: getMobileConfig().apiUrl,
  storage: createSecureStoreSessionStorage(),
});
