import { RETENTION_DAYS } from '@stride/shared';
import type { FastifyServerOptions } from 'fastify';
import { z } from 'zod';

const BooleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((value, ctx) => {
    if (typeof value === 'boolean') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '') {
      return false;
    }
    ctx.addIssue({
      code: 'custom',
      message: `Expected boolean string ("true" | "false"), received "${value}"`,
    });
    return z.NEVER;
  });

const ApiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  TRUST_PROXY: BooleanStringSchema.default(true),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'TOKEN_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  BOOTSTRAP_ADMIN_USERNAME: z.string().trim().optional().default(''),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional().default(''),
  BOOTSTRAP_ADMIN_DISPLAY_NAME: z.string().trim().optional().default('Admin'),

  RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(RETENTION_DAYS),
  RETENTION_CRON_UTC: z.string().trim().min(5).default('15 3 * * *'),
  ALLOW_MOCK_SOURCE: BooleanStringSchema.default(false),

  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_AUTH_WINDOW_MS: z.coerce.number().int().min(1_000).default(900_000),
  RATE_LIMIT_SYNC_MAX: z.coerce.number().int().min(1).default(20),
  RATE_LIMIT_SYNC_WINDOW_MS: z.coerce.number().int().min(1_000).default(900_000),
  RATE_LIMIT_STRAVA_SYNC_MAX: z.coerce.number().int().min(1).default(4),
  RATE_LIMIT_STRAVA_SYNC_WINDOW_MS: z.coerce.number().int().min(1_000).default(900_000),
  RATE_LIMIT_GENERAL_MAX: z.coerce.number().int().min(1).default(120),
  RATE_LIMIT_GENERAL_WINDOW_MS: z.coerce.number().int().min(1_000).default(60_000),

  STRAVA_CLIENT_ID: z.string().trim().optional().default(''),
  STRAVA_CLIENT_SECRET: z.string().trim().optional().default(''),
  STRAVA_REDIRECT_URI: z.string().trim().optional().default(''),
  STRAVA_POST_CONNECT_URL: z.string().trim().optional().default(''),

  // Public HTTPS origin of this API server (used to derive OAuth callback URLs cleanly)
  API_PUBLIC_URL: z.string().trim().optional().default(''),
  WEB_POST_CONNECT_URL: z.string().trim().optional().default(''),

  GOOGLE_HEALTH_CLIENT_ID: z.string().trim().optional().default(''),
  GOOGLE_HEALTH_CLIENT_SECRET: z.string().trim().optional().default(''),
  GOOGLE_HEALTH_REDIRECT_URI: z.string().trim().optional().default(''),

  WITHINGS_CLIENT_ID: z.string().trim().optional().default(''),
  WITHINGS_CLIENT_SECRET: z.string().trim().optional().default(''),
  WITHINGS_REDIRECT_URI: z.string().trim().optional().default(''),

  OURA_CLIENT_ID: z.string().trim().optional().default(''),
  OURA_CLIENT_SECRET: z.string().trim().optional().default(''),
  OURA_REDIRECT_URI: z.string().trim().optional().default(''),

  POLAR_CLIENT_ID: z.string().trim().optional().default(''),
  POLAR_CLIENT_SECRET: z.string().trim().optional().default(''),
  POLAR_REDIRECT_URI: z.string().trim().optional().default(''),
});

export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  trustProxy: boolean;
  corsOrigins: string[];
  jwtSecret: string;
  tokenEncryptionKey: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  bootstrapAdmin: {
    username: string;
    password: string;
    displayName: string;
  } | null;
  retentionDays: number;
  retentionCronUtc: string;
  allowMockSource: boolean;
  rateLimits: {
    auth: { max: number; timeWindow: number };
    sync: { max: number; timeWindow: number };
    stravaSync: { max: number; timeWindow: number };
    general: { max: number; timeWindow: number };
  };
  strava: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    postConnectUrl: string;
  } | null;
  integrations: {
    postConnectUrl: string;
    googleHealth: { clientId: string; clientSecret: string; redirectUri: string } | null;
    withings: { clientId: string; clientSecret: string; redirectUri: string } | null;
    oura: { clientId: string; clientSecret: string; redirectUri: string } | null;
    polar: { clientId: string; clientSecret: string; redirectUri: string } | null;
  };
}

export function parseApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = ApiEnvSchema.parse(env);

  const corsOrigins = parsed.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);

  const bootstrapAdmin =
    parsed.BOOTSTRAP_ADMIN_USERNAME.length > 0 && parsed.BOOTSTRAP_ADMIN_PASSWORD.length > 0
      ? {
          username: parsed.BOOTSTRAP_ADMIN_USERNAME,
          password: parsed.BOOTSTRAP_ADMIN_PASSWORD,
          displayName: parsed.BOOTSTRAP_ADMIN_DISPLAY_NAME || 'Admin',
        }
      : null;

  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    trustProxy: parsed.TRUST_PROXY,
    corsOrigins,
    jwtSecret: parsed.JWT_SECRET,
    tokenEncryptionKey: parsed.TOKEN_ENCRYPTION_KEY,
    accessTokenTtlSeconds: parsed.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: parsed.REFRESH_TOKEN_TTL_DAYS,
    bootstrapAdmin,
    retentionDays: parsed.RETENTION_DAYS,
    retentionCronUtc: parsed.RETENTION_CRON_UTC,
    allowMockSource: parsed.ALLOW_MOCK_SOURCE,
    rateLimits: {
      auth: {
        max: parsed.RATE_LIMIT_AUTH_MAX,
        timeWindow: parsed.RATE_LIMIT_AUTH_WINDOW_MS,
      },
      sync: {
        max: parsed.RATE_LIMIT_SYNC_MAX,
        timeWindow: parsed.RATE_LIMIT_SYNC_WINDOW_MS,
      },
      stravaSync: {
        max: parsed.RATE_LIMIT_STRAVA_SYNC_MAX,
        timeWindow: parsed.RATE_LIMIT_STRAVA_SYNC_WINDOW_MS,
      },
      general: {
        max: parsed.RATE_LIMIT_GENERAL_MAX,
        timeWindow: parsed.RATE_LIMIT_GENERAL_WINDOW_MS,
      },
    },
    strava:
      parsed.STRAVA_CLIENT_ID.length > 0 &&
      parsed.STRAVA_CLIENT_SECRET.length > 0 &&
      parsed.STRAVA_REDIRECT_URI.length > 0
        ? {
            clientId: parsed.STRAVA_CLIENT_ID,
            clientSecret: parsed.STRAVA_CLIENT_SECRET,
            redirectUri: parsed.STRAVA_REDIRECT_URI,
            postConnectUrl:
              parsed.STRAVA_POST_CONNECT_URL ||
              parsed.WEB_POST_CONNECT_URL ||
              `${corsOrigins[0] ?? 'http://localhost:5173'}/#/settings`,
          }
        : null,
    integrations: (() => {
      const apiBase = parsed.API_PUBLIC_URL.replace(/\/+$/, '');
      const postConnectUrl =
        parsed.WEB_POST_CONNECT_URL ||
        parsed.STRAVA_POST_CONNECT_URL ||
        `${corsOrigins[0] ?? 'http://localhost:5173'}/#/settings`;

      const buildOAuth = (
        clientId: string,
        clientSecret: string,
        explicitRedirect: string,
        providerSlug: string,
      ) => {
        const redirectUri =
          explicitRedirect ||
          (apiBase ? `${apiBase}/api/v1/integrations/${providerSlug}/callback` : '');
        if (!clientId || !clientSecret || !redirectUri) return null;
        return { clientId, clientSecret, redirectUri };
      };

      return {
        postConnectUrl,
        googleHealth: buildOAuth(
          parsed.GOOGLE_HEALTH_CLIENT_ID,
          parsed.GOOGLE_HEALTH_CLIENT_SECRET,
          parsed.GOOGLE_HEALTH_REDIRECT_URI,
          'google_health',
        ),
        withings: buildOAuth(
          parsed.WITHINGS_CLIENT_ID,
          parsed.WITHINGS_CLIENT_SECRET,
          parsed.WITHINGS_REDIRECT_URI,
          'withings',
        ),
        oura: buildOAuth(
          parsed.OURA_CLIENT_ID,
          parsed.OURA_CLIENT_SECRET,
          parsed.OURA_REDIRECT_URI,
          'oura',
        ),
        polar: buildOAuth(
          parsed.POLAR_CLIENT_ID,
          parsed.POLAR_CLIENT_SECRET,
          parsed.POLAR_REDIRECT_URI,
          'polar',
        ),
      };
    })(),
  };
}

/**
 * Zero-PII Pino logger configuration: redacts auth credentials, tokens,
 * passwords, reset codes, and raw activity sync entries so sensitive data
 * never lands in container stdout/logs.
 */
export function buildLoggerOptions(
  config: Pick<ApiConfig, 'logLevel' | 'nodeEnv'>,
): FastifyServerOptions['logger'] {
  if (config.nodeEnv === 'test' && config.logLevel === 'silent') {
    return false;
  }

  return {
    level: config.logLevel,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.newPassword',
        '*.token',
        '*.refreshToken',
        '*.accessToken',
        '*.resetCode',
        '*.apiKey',
        '*.entries',
      ],
      censor: '[REDACTED]',
    },
  };
}
