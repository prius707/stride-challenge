import {
  ActivitySyncPayloadSchema,
  CalendarDateSchema,
  formatUtcCalendarDate,
  validateActivityDateWindow,
} from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';
import { createRequireAuth, extractBearerToken } from '../middleware/auth.js';
import { hashOpaqueToken } from '../services/crypto.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const ActivityRangeQuerySchema = z.strictObject({
  from: CalendarDateSchema.optional(),
  to: CalendarDateSchema.optional(),
});

export function registerActivityRoutes(
  app: FastifyInstance,
  deps: { store: AppStore; config: ApiConfig; now?: () => Date },
): void {
  const getNow = deps.now ?? (() => new Date());
  const requireAuth = createRequireAuth(deps.config, deps.store);

  const syncRateLimit = {
    max: deps.config.rateLimits.sync.max,
    timeWindow: deps.config.rateLimits.sync.timeWindow,
    // Key by bearer token hash when present so coworkers behind a shared office NAT IP
    // each get their own per-user sync quota.
    keyGenerator: (request: { headers: { authorization?: string }; ip: string }) => {
      const token = extractBearerToken(request.headers.authorization);
      return token ? `sync:tok:${hashOpaqueToken(token)}` : `sync:ip:${request.ip}`;
    },
  };

  app.post(
    '/api/v1/activity/sync',
    {
      preHandler: [requireAuth],
      config: { rateLimit: syncRateLimit },
    },
    async (request, reply) => {
      const parsed = ActivitySyncPayloadSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      const { source, entries } = parsed.data;

      if (source === 'mock' && !deps.config.allowMockSource) {
        return reply.code(403).send({
          error: 'MOCK_SOURCE_DISABLED',
          message: 'Mock health source is disabled in this environment',
        });
      }

      if (source !== 'healthkit' && source !== 'health_connect' && source !== 'mock') {
        return reply.code(400).send({
          error: 'INVALID_CLIENT_SOURCE',
          message: `Source "${source}" is synced server-side via its cloud integration endpoint`,
        });
      }

      const serverTodayUtc = formatUtcCalendarDate(getNow());
      const dateIssues: Array<{ date: string; reason: string; message: string }> = [];

      for (const entry of entries) {
        const dateCheck = validateActivityDateWindow(
          entry.date,
          serverTodayUtc,
          deps.config.retentionDays,
        );
        if (!dateCheck.valid) {
          dateIssues.push({
            date: entry.date,
            reason: dateCheck.reason,
            message: dateCheck.message,
          });
        }
      }

      if (dateIssues.length > 0) {
        return reply.code(400).send({
          error: 'INVALID_ACTIVITY_DATE',
          message: 'One or more activity dates fall outside the allowed sync window',
          issues: dateIssues,
        });
      }

      try {
        const result = await deps.store.upsertDailyActivity(
          request.auth!.userId,
          source,
          entries,
        );
        return reply.code(200).send(result);
      } catch (error) {
        return handleStoreError(reply, error);
      }
    },
  );

  app.get('/api/v1/activity/mine', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = ActivityRangeQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    if (parsed.data.from && parsed.data.to && parsed.data.to < parsed.data.from) {
      return reply.code(400).send({
        error: 'INVALID_DATE_RANGE',
        message: '"to" date cannot be earlier than "from" date',
      });
    }

    const entries = await deps.store.listUserActivity(request.auth!.userId, parsed.data);
    return { entries };
  });
}
