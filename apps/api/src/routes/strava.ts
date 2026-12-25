import { SYNC_BACKFILL_DAYS, formatUtcCalendarDate } from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';
import { createRequireAuth, extractBearerToken } from '../middleware/auth.js';
import {
  decryptSecret,
  encryptSecret,
  hashOpaqueToken,
  signOAuthStateToken,
  verifyOAuthStateToken,
} from '../services/crypto.js';
import { StravaUpstreamError, type StravaHttpClient } from '../services/strava-client.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const ConnectUrlBodySchema = z.strictObject({
  platform: z.enum(['web', 'mobile']).default('web'),
});

const StravaSettingsSchema = z.strictObject({
  allowDistanceFallback: z.boolean(),
});

const StravaCallbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().optional(),
});

const REFRESH_BUFFER_MS = 5 * 60_000; // Refresh tokens expiring within 5 minutes
const MS_PER_DAY = 86_400_000;

function appendQueryParam(baseUrl: string, key: string, value: string): string {
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

export function registerStravaRoutes(
  app: FastifyInstance,
  deps: {
    store: AppStore;
    config: ApiConfig;
    stravaClient: StravaHttpClient | null;
    now?: () => Date;
  },
): void {
  const getNow = deps.now ?? (() => new Date());
  const requireAuth = createRequireAuth(deps.config, deps.store);

  const stravaSyncRateLimit = {
    max: deps.config.rateLimits.stravaSync.max,
    timeWindow: deps.config.rateLimits.stravaSync.timeWindow,
    keyGenerator: (request: { headers: { authorization?: string }; ip: string }) => {
      const token = extractBearerToken(request.headers.authorization);
      return token ? `strava:tok:${hashOpaqueToken(token)}` : `strava:ip:${request.ip}`;
    },
  };

  app.get('/api/v1/strava/status', { preHandler: [requireAuth] }, async (request) => {
    const enabled = deps.stravaClient !== null && deps.config.strava !== null;
    const conn = await deps.store.getStravaConnection(request.auth!.userId);
    return {
      enabled,
      connected: conn !== null,
      lastSyncedAt: conn?.lastSyncedAt ?? null,
      allowDistanceFallback: conn?.allowDistanceFallback ?? false,
    };
  });

  app.post('/api/v1/strava/connect-url', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!deps.stravaClient || !deps.config.strava) {
      return reply.code(503).send({
        error: 'STRAVA_NOT_CONFIGURED',
        message: 'Optional Strava integration is not configured on this server',
      });
    }

    const parsed = ConnectUrlBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    const state = await signOAuthStateToken(
      { userId: request.auth!.userId, platform: parsed.data.platform },
      deps.config.jwtSecret,
    );

    return {
      authorizeUrl: deps.stravaClient.buildAuthorizeUrl(state),
    };
  });

  app.get('/api/v1/strava/callback', async (request, reply) => {
    if (!deps.stravaClient || !deps.config.strava) {
      return reply.code(503).send({
        error: 'STRAVA_NOT_CONFIGURED',
        message: 'Optional Strava integration is not configured on this server',
      });
    }

    const parsed = StravaCallbackQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success || !parsed.data.state) {
      return reply.code(400).send({
        error: 'INVALID_OAUTH_CALLBACK',
        message: 'Missing OAuth state parameter',
      });
    }

    const stateClaims = await verifyOAuthStateToken(parsed.data.state, deps.config.jwtSecret);
    if (!stateClaims) {
      return reply.code(400).send({
        error: 'INVALID_OAUTH_STATE',
        message: 'OAuth state is invalid or expired. Please restart Strava connection.',
      });
    }

    const redirectBase =
      stateClaims.platform === 'mobile'
        ? 'stridechallenge://settings'
        : deps.config.strava.postConnectUrl;

    if (parsed.data.error || !parsed.data.code) {
      return reply.redirect(appendQueryParam(redirectBase, 'strava', 'denied'));
    }

    try {
      const exchanged = await deps.stravaClient.exchangeAuthorizationCode(parsed.data.code);
      await deps.store.upsertStravaConnection({
        userId: stateClaims.userId,
        stravaAthleteId: exchanged.athleteId,
        accessTokenEnc: encryptSecret(exchanged.accessToken, deps.config.tokenEncryptionKey),
        refreshTokenEnc: encryptSecret(exchanged.refreshToken, deps.config.tokenEncryptionKey),
        expiresAt: exchanged.expiresAt,
        scope: exchanged.scope,
      });

      return reply.redirect(appendQueryParam(redirectBase, 'strava', 'connected'));
    } catch (error) {
      if (error instanceof StravaUpstreamError) {
        return reply.redirect(appendQueryParam(redirectBase, 'strava', 'upstream_error'));
      }
      return handleStoreError(reply, error);
    }
  });

  app.post(
    '/api/v1/strava/sync',
    {
      preHandler: [requireAuth],
      config: { rateLimit: stravaSyncRateLimit },
    },
    async (request, reply) => {
      if (!deps.stravaClient || !deps.config.strava) {
        return reply.code(503).send({
          error: 'STRAVA_NOT_CONFIGURED',
          message: 'Optional Strava integration is not configured on this server',
        });
      }

      const userId = request.auth!.userId;
      const conn = await deps.store.getStravaConnection(userId);
      if (!conn) {
        return reply.code(404).send({
          error: 'STRAVA_NOT_CONNECTED',
          message: 'Connect your Strava account before syncing',
        });
      }

      const now = getNow();
      let accessToken = decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey);
      const refreshToken = decryptSecret(conn.refreshTokenEnc, deps.config.tokenEncryptionKey);

      try {
        // Refresh Strava access token transparently if expiring within 5 minutes
        if (new Date(conn.expiresAt).getTime() <= now.getTime() + REFRESH_BUFFER_MS) {
          const refreshed = await deps.stravaClient.refreshAccessToken(refreshToken);
          accessToken = refreshed.accessToken;
          await deps.store.updateStravaTokens({
            userId,
            accessTokenEnc: encryptSecret(refreshed.accessToken, deps.config.tokenEncryptionKey),
            refreshTokenEnc: encryptSecret(refreshed.refreshToken, deps.config.tokenEncryptionKey),
            expiresAt: refreshed.expiresAt,
          });
        }

        const afterEpochSeconds = Math.floor(
          (now.getTime() - SYNC_BACKFILL_DAYS * MS_PER_DAY) / 1000,
        );
        const serverTodayUtc = formatUtcCalendarDate(now);
        const extractedEntries = await deps.stravaClient.fetchRecentDailyDistances(
          accessToken,
          afterEpochSeconds,
          {
            serverTodayUtc,
            retentionDays: deps.config.retentionDays,
          },
        );

        const upsertRes =
          extractedEntries.length > 0
            ? await deps.store.upsertDailyActivity(userId, 'strava', extractedEntries, {
                allowDistanceFallback: conn.allowDistanceFallback,
              })
            : { syncedCount: 0, syncedAt: now.toISOString(), acceptedDates: [] };

        await deps.store.touchStravaLastSynced(userId, now);

        const acceptedSet = new Set(upsertRes.acceptedDates);
        const skippedDates = extractedEntries
          .map((e) => e.date)
          .filter((date) => !acceptedSet.has(date));

        return reply.code(200).send({
          syncedCount: upsertRes.syncedCount,
          totalExtractedDays: extractedEntries.length,
          acceptedDates: upsertRes.acceptedDates,
          skippedDates,
          syncedAt: now.toISOString(),
        });
      } catch (error) {
        if (error instanceof StravaUpstreamError) {
          return reply.code(502).send({
            error: 'STRAVA_UPSTREAM_ERROR',
            message: error.message,
          });
        }
        return handleStoreError(reply, error);
      }
    },
  );

  app.patch('/api/v1/strava/settings', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = StravaSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    const updated = await deps.store.updateStravaSettings(request.auth!.userId, parsed.data);
    if (!updated) {
      return reply.code(404).send({
        error: 'STRAVA_NOT_CONNECTED',
        message: 'Strava is not connected for this account',
      });
    }

    return {
      connected: true,
      allowDistanceFallback: updated.allowDistanceFallback,
      lastSyncedAt: updated.lastSyncedAt,
    };
  });

  app.delete('/api/v1/strava/disconnect', { preHandler: [requireAuth] }, async (request, reply) => {
    const userId = request.auth!.userId;
    const conn = await deps.store.getStravaConnection(userId);
    if (conn && deps.stravaClient) {
      try {
        const accessToken = decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey);
        await deps.stravaClient.deauthorize(accessToken);
      } catch {
        // Best-effort deauthorize; always remove local credentials
      }
    }

    await deps.store.deleteStravaConnection(userId);
    return reply.code(200).send({
      status: 'disconnected',
      message: 'Strava credentials permanently deleted.',
    });
  });
}
