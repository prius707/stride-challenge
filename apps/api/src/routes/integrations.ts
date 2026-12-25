import {
  CLOUD_INTEGRATION_PROVIDERS,
  CLOUD_OAUTH_PROVIDERS,
  CalendarDateSchema,
  SYNC_BACKFILL_DAYS,
  addCalendarDays,
  formatUtcCalendarDate,
  validateActivityDateWindow,
  type CloudIntegrationProvider,
  type CloudOAuthProvider,
} from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';
import { createRequireAuth, extractBearerToken } from '../middleware/auth.js';
import {
  ProviderUpstreamError,
  type CloudProviderRegistry,
} from '../services/cloud-providers.js';
import {
  decryptSecret,
  encryptSecret,
  hashOpaqueToken,
  signProviderOAuthStateToken,
  verifyProviderOAuthStateToken,
} from '../services/crypto.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const OAuthProviderParamSchema = z.enum(CLOUD_OAUTH_PROVIDERS);
const CloudProviderParamSchema = z.enum(CLOUD_INTEGRATION_PROVIDERS);

const ConnectUrlBodySchema = z.strictObject({
  platform: z.enum(['web', 'mobile']).default('web'),
});

const GarminConnectKeyBodySchema = z.strictObject({
  apiKey: z.string().trim().min(16, 'Garmin Personal API key looks too short').max(512),
});

const OAuthCallbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().optional(),
});

const CloudSyncBodySchema = z.strictObject({
  localDate: CalendarDateSchema.optional(),
});

const CloudSyncQuerySchema = z.object({
  localDate: CalendarDateSchema.optional(),
});

const REFRESH_BUFFER_MS = 5 * 60_000;

function appendQueryParam(baseUrl: string, key: string, value: string): string {
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

export function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: {
    store: AppStore;
    config: ApiConfig;
    providers: CloudProviderRegistry;
    now?: () => Date;
  },
): void {
  const getNow = deps.now ?? (() => new Date());
  const requireAuth = createRequireAuth(deps.config, deps.store);

  const cloudSyncRateLimit = {
    max: deps.config.rateLimits.sync.max,
    timeWindow: deps.config.rateLimits.sync.timeWindow,
    keyGenerator: (request: { headers: { authorization?: string }; ip: string }) => {
      const token = extractBearerToken(request.headers.authorization);
      return token ? `cloudsync:tok:${hashOpaqueToken(token)}` : `cloudsync:ip:${request.ip}`;
    },
  };

  /**
   * Lists every health platform Stride Challenge supports (on-device mobile + cloud OAuth +
   * Garmin Personal API Key + Strava), with live enabled/connected/lastSyncedAt status.
   */
  app.get('/api/v1/integrations', { preHandler: [requireAuth] }, async (request) => {
    const userId = request.auth!.userId;
    const [connections, stravaConn] = await Promise.all([
      deps.store.listProviderConnections(userId),
      deps.store.getStravaConnection(userId),
    ]);

    const byProvider = new Map(connections.map((c) => [c.provider, c]));

    const buildCloudItem = (
      id: CloudIntegrationProvider,
      name: string,
      devices: string,
      authMode: 'oauth2' | 'personal_api_key',
      enabled: boolean,
    ) => {
      const conn = byProvider.get(id);
      return {
        id,
        name,
        devices,
        kind: 'cloud' as const,
        authMode,
        enabled,
        connected: Boolean(conn),
        lastSyncedAt: conn?.lastSyncedAt ?? null,
      };
    };

    return {
      integrations: [
        {
          id: 'healthkit' as const,
          name: 'Apple Health (HealthKit)',
          devices: 'iPhone, Apple Watch, & any iOS app syncing to Apple Health',
          kind: 'mobile_on_device' as const,
          authMode: 'native_os' as const,
          enabled: true,
          connected: false,
          lastSyncedAt: null,
        },
        {
          id: 'health_connect' as const,
          name: 'Google Health Connect',
          devices: 'Android phones, Samsung Galaxy Watch / Samsung Health, Pixel Watch, Xiaomi / Mi Fitness, WHOOP',
          kind: 'mobile_on_device' as const,
          authMode: 'native_os' as const,
          enabled: true,
          connected: false,
          lastSyncedAt: null,
        },
        buildCloudItem(
          'google_health',
          'Google Health / Fitbit',
          'Fitbit (Charge, Versa, Sense, Inspire, Luxe), Google Pixel Watch & Google Health Cloud',
          'oauth2',
          Boolean(deps.providers.oauth.google_health),
        ),
        buildCloudItem(
          'garmin',
          'Garmin Connect',
          'Garmin Forerunner, Fenix, Venu, Instinct, vívoactive, vívosmart & Lily (Personal API Key)',
          'personal_api_key',
          true,
        ),
        buildCloudItem(
          'withings',
          'Withings (Nokia)',
          'Withings ScanWatch, Steel HR, Activité & Pulse',
          'oauth2',
          Boolean(deps.providers.oauth.withings),
        ),
        buildCloudItem(
          'oura',
          'Oura Ring',
          'Oura Ring Gen 3 & Oura Ring 4 (steps & walking distance)',
          'oauth2',
          Boolean(deps.providers.oauth.oura),
        ),
        buildCloudItem(
          'polar',
          'Polar Flow (AccessLink)',
          'Polar Vantage, Pacer, Ignite, Grit X & Loop',
          'oauth2',
          Boolean(deps.providers.oauth.polar),
        ),
        {
          id: 'strava' as const,
          name: 'Strava',
          devices: 'Logged walks, runs, trail runs & hikes (distance only; no GPS or heart rate stored)',
          kind: 'cloud' as const,
          authMode: 'oauth2' as const,
          enabled: deps.config.strava !== null,
          connected: stravaConn !== null,
          lastSyncedAt: stravaConn?.lastSyncedAt ?? null,
          allowDistanceFallback: stravaConn?.allowDistanceFallback ?? false,
        },
      ],
    };
  });

  app.post<{ Params: { provider: string } }>(
    '/api/v1/integrations/:provider/connect-url',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const providerParsed = OAuthProviderParamSchema.safeParse(request.params.provider);
      if (!providerParsed.success) {
        return reply.code(400).send({
          error: 'UNSUPPORTED_PROVIDER',
          message: `Unsupported OAuth provider "${request.params.provider}"`,
        });
      }

      const provider: CloudOAuthProvider = providerParsed.data;
      const client = deps.providers.oauth[provider];
      if (!client) {
        return reply.code(503).send({
          error: 'PROVIDER_NOT_CONFIGURED',
          message: `${provider} OAuth credentials are not configured on this server`,
        });
      }

      const bodyParsed = ConnectUrlBodySchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendValidationError(reply, bodyParsed.error);
      }

      const state = await signProviderOAuthStateToken(
        {
          userId: request.auth!.userId,
          provider,
          platform: bodyParsed.data.platform,
        },
        deps.config.jwtSecret,
      );

      return { authorizeUrl: client.buildAuthorizeUrl(state) };
    },
  );

  app.get<{ Params: { provider: string } }>(
    '/api/v1/integrations/:provider/callback',
    async (request, reply) => {
      const providerParsed = OAuthProviderParamSchema.safeParse(request.params.provider);
      if (!providerParsed.success) {
        return reply.code(400).send({
          error: 'UNSUPPORTED_PROVIDER',
          message: `Unsupported OAuth provider "${request.params.provider}"`,
        });
      }

      const provider: CloudOAuthProvider = providerParsed.data;
      const client = deps.providers.oauth[provider];
      if (!client) {
        return reply.code(503).send({
          error: 'PROVIDER_NOT_CONFIGURED',
          message: `${provider} OAuth credentials are not configured on this server`,
        });
      }

      const queryParsed = OAuthCallbackQuerySchema.safeParse(request.query ?? {});
      if (!queryParsed.success || !queryParsed.data.state) {
        return reply.code(400).send({
          error: 'INVALID_OAUTH_CALLBACK',
          message: 'Missing OAuth state parameter',
        });
      }

      const claims = await verifyProviderOAuthStateToken(
        queryParsed.data.state,
        provider,
        deps.config.jwtSecret,
      );
      if (!claims) {
        return reply.code(400).send({
          error: 'INVALID_OAUTH_STATE',
          message: 'OAuth state is invalid or expired. Please restart connection.',
        });
      }

      const redirectBase =
        claims.platform === 'mobile'
          ? 'stridechallenge://settings'
          : deps.config.integrations.postConnectUrl;

      if (queryParsed.data.error || !queryParsed.data.code) {
        return reply.redirect(appendQueryParam(redirectBase, 'integration_error', `${provider}:denied`));
      }

      try {
        const bundle = await client.exchangeCode(queryParsed.data.code, claims.userId);
        await deps.store.upsertProviderConnection({
          userId: claims.userId,
          provider,
          externalUserId: bundle.externalUserId,
          accessTokenEnc: encryptSecret(bundle.accessToken, deps.config.tokenEncryptionKey),
          refreshTokenEnc: bundle.refreshToken
            ? encryptSecret(bundle.refreshToken, deps.config.tokenEncryptionKey)
            : null,
          expiresAt: bundle.expiresAt,
          scope: bundle.scope,
        });

        return reply.redirect(appendQueryParam(redirectBase, 'connected', provider));
      } catch (error) {
        if (error instanceof ProviderUpstreamError) {
          return reply.redirect(
            appendQueryParam(redirectBase, 'integration_error', `${provider}:upstream`),
          );
        }
        return handleStoreError(reply, error);
      }
    },
  );

  /**
   * Garmin Connect Personal API Key connection (works out-of-the-box with zero
   * server OAuth client registration!). Validates the key immediately against Garmin's
   * token exchange endpoint and stores both key & 24h bearer token AES-256-GCM encrypted.
   */
  app.post(
    '/api/v1/integrations/garmin/connect-key',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const parsed = GarminConnectKeyBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      try {
        const token = await deps.providers.garmin.exchangePersonalApiKey(parsed.data.apiKey);
        await deps.store.upsertProviderConnection({
          userId: request.auth!.userId,
          provider: 'garmin',
          apiKeyEnc: encryptSecret(parsed.data.apiKey, deps.config.tokenEncryptionKey),
          accessTokenEnc: encryptSecret(token.accessToken, deps.config.tokenEncryptionKey),
          expiresAt: token.expiresAt,
          scope: 'personal_api:steps',
        });

        return reply.code(200).send({
          connected: true,
          provider: 'garmin',
          message: 'Garmin Personal API key verified and stored encrypted.',
        });
      } catch (error) {
        if (error instanceof ProviderUpstreamError) {
          return reply.code(400).send({
            error: 'INVALID_GARMIN_KEY',
            message:
              'Garmin rejected this Personal API key. Double-check that it is active in Garmin Connect Web.',
          });
        }
        return handleStoreError(reply, error);
      }
    },
  );

  app.post<{ Params: { provider: string } }>(
    '/api/v1/integrations/:provider/sync',
    {
      preHandler: [requireAuth],
      config: { rateLimit: cloudSyncRateLimit },
    },
    async (request, reply) => {
      const providerParsed = CloudProviderParamSchema.safeParse(request.params.provider);
      if (!providerParsed.success) {
        return reply.code(400).send({
          error: 'UNSUPPORTED_PROVIDER',
          message: `Unsupported cloud sync provider "${request.params.provider}"`,
        });
      }

      const bodyParsed = CloudSyncBodySchema.safeParse(request.body ?? {});
      if (!bodyParsed.success) {
        return sendValidationError(reply, bodyParsed.error);
      }

      const queryParsed = CloudSyncQuerySchema.safeParse(request.query ?? {});
      if (!queryParsed.success) {
        return sendValidationError(reply, queryParsed.error);
      }

      const provider: CloudIntegrationProvider = providerParsed.data;
      const userId = request.auth!.userId;
      const conn = await deps.store.getProviderConnection(userId, provider);
      if (!conn) {
        return reply.code(404).send({
          error: 'PROVIDER_NOT_CONNECTED',
          message: `Connect ${provider} before syncing`,
        });
      }

      const now = getNow();
      const serverTodayUtc = formatUtcCalendarDate(now);
      const requestedLocalDate = bodyParsed.data.localDate ?? queryParsed.data.localDate;
      if (requestedLocalDate) {
        const windowCheck = validateActivityDateWindow(
          requestedLocalDate,
          serverTodayUtc,
          deps.config.retentionDays,
        );
        if (!windowCheck.valid) {
          return reply.code(400).send({
            error: 'INVALID_LOCAL_DATE',
            message: windowCheck.message,
          });
        }
      }

      const endDate = requestedLocalDate ?? serverTodayUtc;
      const startDate = addCalendarDays(endDate, -(SYNC_BACKFILL_DAYS - 1));
      const range = {
        startDate,
        endDate,
        serverTodayUtc,
        retentionDays: deps.config.retentionDays,
      };

      try {
        let entries;

        if (provider === 'garmin') {
          let accessToken = conn.accessTokenEnc
            ? decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey)
            : null;
          const isExpired =
            !accessToken ||
            !conn.expiresAt ||
            new Date(conn.expiresAt).getTime() <= now.getTime() + REFRESH_BUFFER_MS;

          if (isExpired) {
            if (!conn.apiKeyEnc) {
              return reply.code(401).send({
                error: 'GARMIN_KEY_MISSING',
                message: 'Reconnect your Garmin Personal API key in Settings',
              });
            }
            const apiKey = decryptSecret(conn.apiKeyEnc, deps.config.tokenEncryptionKey);
            const refreshed = await deps.providers.garmin.exchangePersonalApiKey(apiKey);
            accessToken = refreshed.accessToken;
            await deps.store.upsertProviderConnection({
              userId,
              provider: 'garmin',
              accessTokenEnc: encryptSecret(refreshed.accessToken, deps.config.tokenEncryptionKey),
              expiresAt: refreshed.expiresAt,
            });
          }

          entries = await deps.providers.garmin.fetchDailyTotals(accessToken!, range);
        } else {
          const client = deps.providers.oauth[provider];
          if (!client) {
            return reply.code(503).send({
              error: 'PROVIDER_NOT_CONFIGURED',
              message: `${provider} OAuth credentials are not configured on this server`,
            });
          }
          if (!conn.accessTokenEnc) {
            return reply.code(401).send({
              error: 'PROVIDER_REAUTH_REQUIRED',
              message: `Please reconnect ${provider} in Settings`,
            });
          }

          let accessToken = decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey);
          const needsRefresh =
            conn.expiresAt !== null &&
            new Date(conn.expiresAt).getTime() <= now.getTime() + REFRESH_BUFFER_MS;

          if (needsRefresh && conn.refreshTokenEnc && client.refreshTokens) {
            const refreshToken = decryptSecret(conn.refreshTokenEnc, deps.config.tokenEncryptionKey);
            const refreshed = await client.refreshTokens(refreshToken);
            accessToken = refreshed.accessToken;
            await deps.store.upsertProviderConnection({
              userId,
              provider,
              accessTokenEnc: encryptSecret(refreshed.accessToken, deps.config.tokenEncryptionKey),
              refreshTokenEnc: refreshed.refreshToken
                ? encryptSecret(refreshed.refreshToken, deps.config.tokenEncryptionKey)
                : conn.refreshTokenEnc,
              expiresAt: refreshed.expiresAt,
            });
          }

          entries = await client.fetchDailyTotals(accessToken, range);
        }

        const upsertRes =
          entries.length > 0
            ? await deps.store.upsertDailyActivity(userId, provider, entries)
            : { syncedCount: 0, syncedAt: now.toISOString(), acceptedDates: [] };

        await deps.store.touchProviderLastSynced(userId, provider, now);

        return reply.code(200).send({
          provider,
          syncedCount: upsertRes.syncedCount,
          acceptedDates: upsertRes.acceptedDates,
          syncedAt: now.toISOString(),
        });
      } catch (error) {
        if (error instanceof ProviderUpstreamError) {
          return reply.code(502).send({
            error: 'PROVIDER_UPSTREAM_ERROR',
            message: error.message,
          });
        }
        return handleStoreError(reply, error);
      }
    },
  );

  app.delete<{ Params: { provider: string } }>(
    '/api/v1/integrations/:provider/disconnect',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const providerParsed = CloudProviderParamSchema.safeParse(request.params.provider);
      if (!providerParsed.success) {
        return reply.code(400).send({
          error: 'UNSUPPORTED_PROVIDER',
          message: `Unsupported cloud provider "${request.params.provider}"`,
        });
      }

      const provider: CloudIntegrationProvider = providerParsed.data;
      const userId = request.auth!.userId;
      const conn = await deps.store.getProviderConnection(userId, provider);

      if (conn && provider !== 'garmin') {
        const client = deps.providers.oauth[provider];
        if (client?.revoke && conn.accessTokenEnc) {
          try {
            const token = decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey);
            await client.revoke(token, conn.externalUserId);
          } catch {
            // Best-effort upstream revocation
          }
        }
      }

      await deps.store.deleteProviderConnection(userId, provider);
      return reply.code(200).send({
        status: 'disconnected',
        provider,
        message: `${provider} credentials permanently deleted.`,
      });
    },
  );
}
