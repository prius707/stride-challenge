import { CreateInviteCodeSchema } from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';
import { createRequireAdmin } from '../middleware/auth.js';
import { generateHumanCode, hashOpaqueToken } from '../services/crypto.js';
import { sendValidationError } from './http-errors.js';

const MS_PER_DAY = 86_400_000;
const RESET_CODE_TTL_MS = 24 * 3_600_000; // 24 hours
const UuidParamSchema = z.uuid();

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: { store: AppStore; config: ApiConfig; now?: () => Date },
): void {
  const getNow = deps.now ?? (() => new Date());
  const requireAdmin = createRequireAdmin(deps.config, deps.store);

  app.get('/api/v1/admin/invites', { preHandler: [requireAdmin] }, async () => {
    const invites = await deps.store.listInviteCodes();
    return { invites };
  });

  app.post('/api/v1/admin/invites', { preHandler: [requireAdmin] }, async (request, reply) => {
    const parsed = CreateInviteCodeSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    const now = getNow();
    const expiresAt =
      parsed.data.expiresInDays !== undefined
        ? new Date(now.getTime() + parsed.data.expiresInDays * MS_PER_DAY)
        : null;

    const invite = await deps.store.createInviteCode({
      code: generateHumanCode(8, 'STRIDE'),
      label: parsed.data.label ?? null,
      createdBy: request.auth!.userId,
      maxUses: parsed.data.maxUses,
      expiresAt,
    });

    return reply.code(201).send({ invite });
  });

  app.post<{ Params: { inviteId: string } }>(
    '/api/v1/admin/invites/:inviteId/revoke',
    { preHandler: [requireAdmin] },
    async (request, reply) => {
      if (!UuidParamSchema.safeParse(request.params.inviteId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid inviteId UUID' });
      }

      const invite = await deps.store.revokeInviteCode(request.params.inviteId);
      if (!invite) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: 'Invite code not found' });
      }
      return { invite };
    },
  );

  // Returns pseudonymous user directory ONLY — strictly zero health/activity metrics.
  app.get('/api/v1/admin/users', { preHandler: [requireAdmin] }, async () => {
    const users = await deps.store.listUsersDirectory();
    return { users };
  });

  // Issues a one-time out-of-band password reset code (zero email required).
  app.post<{ Params: { userId: string } }>(
    '/api/v1/admin/users/:userId/reset-code',
    { preHandler: [requireAdmin] },
    async (request, reply) => {
      if (!UuidParamSchema.safeParse(request.params.userId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid userId UUID' });
      }

      const targetUser = await deps.store.findUserById(request.params.userId);
      if (!targetUser) {
        return reply.code(404).send({ error: 'NOT_FOUND', message: 'User not found' });
      }

      const rawResetCode = generateHumanCode(10, 'RST');
      const expiresAt = new Date(getNow().getTime() + RESET_CODE_TTL_MS);

      await deps.store.createPasswordResetToken({
        userId: targetUser.id,
        tokenHash: hashOpaqueToken(rawResetCode),
        issuedBy: request.auth!.userId,
        expiresAt,
      });

      return reply.code(201).send({
        userId: targetUser.id,
        username: targetUser.username,
        resetCode: rawResetCode,
        expiresAt: expiresAt.toISOString(),
      });
    },
  );
}
