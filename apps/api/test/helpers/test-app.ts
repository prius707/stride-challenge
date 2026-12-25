import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { parseApiConfig, type ApiConfig } from '../../src/config/env.js';
import type { CloudProviderRegistry } from '../../src/services/cloud-providers.js';
import { hashPassword, type PasswordHashOptions } from '../../src/services/crypto.js';
import type { StravaHttpClient } from '../../src/services/strava-client.js';
import { InMemoryAppStore } from './in-memory-db.js';

export const FAST_TEST_ARGON2: PasswordHashOptions = {
  memoryCost: 1024,
  timeCost: 1,
  parallelism: 1,
};

export interface TestAppContext {
  app: FastifyInstance;
  store: InMemoryAppStore;
  config: ApiConfig;
  setNow: (next: Date) => void;
  adminAccessToken: string;
  adminUserId: string;
  createInviteAndSignup: (input: {
    username: string;
    displayName: string;
    password?: string;
    ip?: string;
  }) => Promise<{ accessToken: string; refreshToken: string; userId: string }>;
}

export async function createTestApp(
  overrides: Partial<NodeJS.ProcessEnv> = {},
  initialNow: Date = new Date('2026-12-25T12:00:00Z'),
  stravaClient?: StravaHttpClient | null,
  cloudProviders?: CloudProviderRegistry,
): Promise<TestAppContext> {
  let currentNow = initialNow;
  const getNow = () => currentNow;

  const config = parseApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    TRUST_PROXY: 'true',
    CORS_ORIGINS: 'https://prius707.github.io,http://localhost:5173',
    JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-characters-long',
    TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ALLOW_MOCK_SOURCE: 'false',
    RATE_LIMIT_AUTH_MAX: '50',
    RATE_LIMIT_SYNC_MAX: '50',
    RATE_LIMIT_GENERAL_MAX: '500',
    ...overrides,
  });

  const store = new InMemoryAppStore(getNow);
  const adminPasswordHash = await hashPassword('admin-super-secret', FAST_TEST_ARGON2);
  const admin = await store.createBootstrapAdmin({
    username: 'admin_dj',
    displayName: 'DJ Admin',
    passwordHash: adminPasswordHash,
  });

  const app = await buildApp({
    config,
    store,
    now: getNow,
    passwordHashOptions: FAST_TEST_ARGON2,
    stravaClient,
    cloudProviders,
  });

  const loginRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'x-forwarded-for': '10.0.0.1' },
    payload: { username: 'admin_dj', password: 'admin-super-secret' },
  });
  const loginBody = loginRes.json() as { accessToken: string };

  let ipCounter = 20;
  async function createInviteAndSignup(input: {
    username: string;
    displayName: string;
    password?: string;
    ip?: string;
  }) {
    const inviteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/invites',
      headers: { authorization: `Bearer ${loginBody.accessToken}` },
      payload: { label: `Invite for ${input.username}`, maxUses: 1 },
    });
    const inviteBody = inviteRes.json() as { invite: { code: string } };

    ipCounter += 1;
    const signupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: { 'x-forwarded-for': input.ip ?? `10.0.1.${ipCounter}` },
      payload: {
        inviteCode: inviteBody.invite.code,
        username: input.username,
        displayName: input.displayName,
        password: input.password ?? 'runner-password-123',
      },
    });
    const signupBody = signupRes.json() as {
      accessToken: string;
      refreshToken: string;
      user: { id: string };
    };
    return {
      accessToken: signupBody.accessToken,
      refreshToken: signupBody.refreshToken,
      userId: signupBody.user.id,
    };
  }

  return {
    app,
    store,
    config,
    setNow: (next: Date) => {
      currentNow = next;
    },
    adminAccessToken: loginBody.accessToken,
    adminUserId: admin.id,
    createInviteAndSignup,
  };
}
