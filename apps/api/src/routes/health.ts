import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { store: AppStore; config: ApiConfig; now?: () => Date },
): void {
  const getNow = deps.now ?? (() => new Date());

  app.get(
    '/health',
    {
      config: { rateLimit: false },
    },
    async () => ({
      status: 'ok',
      timestamp: getNow().toISOString(),
    }),
  );

  app.get('/api/v1/health', async (_request, reply) => {
    const dbOk = await deps.store.checkHealth();
    return reply.code(dbOk ? 200 : 503).send({
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'unreachable',
      mockSourceEnabled: deps.config.allowMockSource,
      stravaEnabled: deps.config.strava !== null,
      timestamp: getNow().toISOString(),
    });
  });
}
