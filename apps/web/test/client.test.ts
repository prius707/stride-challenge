import { describe, expect, it } from 'vitest';
import { ApiClient, ApiError, type SessionStorageAdapter, type StoredSession } from '../src/api/client.js';
import type { PublicUser } from '../src/api/types.js';

function createMemoryStorage(initial: StoredSession | null): SessionStorageAdapter {
  let state = initial;
  return {
    get: () => state,
    set: (next) => {
      state = next;
    },
    clear: () => {
      state = null;
    },
  };
}

const SAMPLE_USER: PublicUser = {
  id: '11111111-2222-3333-4444-555555555555',
  username: 'alice',
  displayName: 'Alice',
  role: 'member',
  primaryHealthSource: 'healthkit',
  lastSyncedAt: '2026-12-25T00:00:00Z',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-25T00:00:00Z',
};

describe('ApiClient single-flight token refresh', () => {
  it('deduplicates concurrent 401 refreshes into a single /auth/refresh request and retries all callers', async () => {
    const storage = createMemoryStorage({
      accessToken: 'expired-access-token',
      refreshToken: 'refresh-token-1',
      user: SAMPLE_USER,
    });

    let refreshCallCount = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url.endsWith('/api/v1/auth/refresh')) {
        refreshCallCount += 1;
        // Brief async tick so parallel callers hit the same in-flight promise
        await new Promise((resolve) => setTimeout(resolve, 10));
        return new Response(
          JSON.stringify({
            accessToken: 'fresh-access-token',
            refreshToken: 'refresh-token-2',
            expiresIn: 900,
            user: SAMPLE_USER,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (headers.Authorization === 'Bearer expired-access-token') {
        return new Response(
          JSON.stringify({ error: 'UNAUTHORIZED', message: 'Token expired' }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }

      if (headers.Authorization === 'Bearer fresh-access-token') {
        return new Response(JSON.stringify({ ok: true, path: url }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response(null, { status: 500 });
    };

    const client = new ApiClient({
      baseUrl: 'https://api.example.com',
      storage,
      fetchImpl: fakeFetch,
    });

    const results = await Promise.all([
      client.request<{ ok: boolean; path: string }>('/api/v1/me'),
      client.request<{ ok: boolean; path: string }>('/api/v1/challenges'),
      client.request<{ ok: boolean; path: string }>('/api/v1/activity/mine'),
    ]);

    expect(refreshCallCount).toBe(1);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(storage.get()?.accessToken).toBe('fresh-access-token');
    expect(storage.get()?.refreshToken).toBe('refresh-token-2');
  });

  it('clears stored session and throws ApiError when refresh token is rejected', async () => {
    const storage = createMemoryStorage({
      accessToken: 'expired-access-token',
      refreshToken: 'revoked-refresh-token',
      user: SAMPLE_USER,
    });

    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'UNAUTHORIZED', message: 'Revoked' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });

    const client = new ApiClient({
      baseUrl: 'https://api.example.com',
      storage,
      fetchImpl: fakeFetch,
    });

    await expect(client.request('/api/v1/me')).rejects.toThrow(ApiError);
    expect(storage.get()).toBeNull();
  });
});
