import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildLoggerOptions, type ApiConfig } from './config/env.js';
import type { AppStore } from './db/store-types.js';
import { registerActivityRoutes } from './routes/activity.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerChallengeRoutes } from './routes/challenges.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerIntegrationRoutes } from './routes/integrations.js';
import { registerAdminRoutes } from './routes/invites.js';
import { registerMeRoutes } from './routes/me.js';
import { registerStravaRoutes } from './routes/strava.js';
import {
  buildCloudProviderRegistry,
  type CloudProviderRegistry,
} from './services/cloud-providers.js';
import type { PasswordHashOptions } from './services/crypto.js';
import { StravaApiClient, type StravaHttpClient } from './services/strava-client.js';

export interface BuildAppOptions {
  config: ApiConfig;
  store: AppStore;
  now?: () => Date;
  passwordHashOptions?: PasswordHashOptions;
  stravaClient?: StravaHttpClient | null;
  cloudProviders?: CloudProviderRegistry;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, store, now, passwordHashOptions } = options;
  const stravaClient: StravaHttpClient | null =
    options.stravaClient !== undefined
      ? options.stravaClient
      : config.strava
        ? new StravaApiClient({
            clientId: config.strava.clientId,
            clientSecret: config.strava.clientSecret,
            redirectUri: config.strava.redirectUri,
          })
        : null;
  const cloudProviders: CloudProviderRegistry =
    options.cloudProviders ?? buildCloudProviderRegistry(config.integrations);

  const app = Fastify({
    logger: buildLoggerOptions(config),
    trustProxy: config.trustProxy,
    bodyLimit: 65_536, // Strict 64 KB JSON body ceiling
  });

  app.decorateRequest('auth', null);

  await app.register(helmet, {
    contentSecurityPolicy: false, // API-only JSON server
  });

  const allowedOrigins = new Set(config.corsOrigins);
  await app.register(cors, {
    origin: (origin, callback) => {
      // Allow non-browser / native mobile clients (no Origin header)
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.replace(/\/+$/, '');
      if (allowedOrigins.has(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
    maxAge: 600,
  });

  await app.register(rateLimit, {
    global: true,
    max: config.rateLimits.general.max,
    timeWindow: config.rateLimits.general.timeWindow,
    errorResponseBuilder: (_request, context) => ({
      statusCode: context.statusCode,
      error: 'RATE_LIMIT_EXCEEDED',
      message: `Too many requests. Retry after ${context.after}.`,
    }),
  });

  registerHealthRoutes(app, { store, config, now });
  registerAuthRoutes(app, { store, config, now, passwordHashOptions });
  registerAdminRoutes(app, { store, config, now });
  registerMeRoutes(app, { store, config, stravaClient, cloudProviders });
  registerActivityRoutes(app, { store, config, now });
  registerChallengeRoutes(app, { store, config, now });
  registerStravaRoutes(app, { store, config, stravaClient, now });
  registerIntegrationRoutes(app, { store, config, providers: cloudProviders, now });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({
      error: 'ROUTE_NOT_FOUND',
      message: 'The requested API endpoint does not exist',
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (statusCode >= 500) {
      app.log.error({ err: error }, 'Unhandled API error');
      return reply.code(500).send({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      });
    }

    const errorCode =
      typeof (error as { error?: unknown }).error === 'string'
        ? (error as { error: string }).error
        : typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : 'REQUEST_ERROR';

    return reply.code(statusCode).send({
      error: errorCode,
      message: error instanceof Error ? error.message : 'Request failed',
    });
  });

  return app;
}
