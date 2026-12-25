import {
  DeleteAccountRequestSchema,
  DisplayNameSchema,
  PRIMARY_HEALTH_SOURCES,
} from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import { toPublicUser } from '../db/postgres-store.js';
import type { AppStore } from '../db/store-types.js';
import { createRequireAuth } from '../middleware/auth.js';
import type { CloudProviderRegistry } from '../services/cloud-providers.js';
import { decryptSecret, verifyPassword } from '../services/crypto.js';
import type { StravaHttpClient } from '../services/strava-client.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const UpdateProfileSchema = z
  .strictObject({
    displayName: DisplayNameSchema.optional(),
    primaryHealthSource: z.enum(PRIMARY_HEALTH_SOURCES).optional(),
  })
  .refine(
    (data) => data.displayName !== undefined || data.primaryHealthSource !== undefined,
    'At least one field (displayName or primaryHealthSource) must be provided',
  );

export function registerMeRoutes(
  app: FastifyInstance,
  deps: {
    store: AppStore;
    config: ApiConfig;
    stravaClient?: StravaHttpClient | null;
    cloudProviders?: CloudProviderRegistry;
  },
): void {
  const requireAuth = createRequireAuth(deps.config, deps.store);

  app.get('/api/v1/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = await deps.store.findUserById(request.auth!.userId);
    if (!user) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Account not found' });
    }
    return { user: toPublicUser(user) };
  });

  app.patch('/api/v1/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = UpdateProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    try {
      const user = await deps.store.updateUserProfile(request.auth!.userId, parsed.data);
      return { user };
    } catch (error) {
      return handleStoreError(reply, error);
    }
  });

  // One-Tap "Export My Data (JSON)"
  app.get('/api/v1/me/export', { preHandler: [requireAuth] }, async (request, reply) => {
    const exported = await deps.store.exportUserData(request.auth!.userId);
    if (!exported) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Account not found' });
    }

    const safeFilename = exported.account.username.replace(/[^a-zA-Z0-9_.-]/g, '_');
    reply.header(
      'Content-Disposition',
      `attachment; filename="stride-export-${safeFilename}.json"`,
    );
    return exported;
  });

  // One-Tap "Permanently Delete Account & Data" — immediate hard cascade delete (no soft deletes).
  app.delete('/api/v1/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = DeleteAccountRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    const user = await deps.store.findUserById(request.auth!.userId);
    if (!user) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: 'Account not found' });
    }

    const passwordOk = await verifyPassword(user.passwordHash, parsed.data.password);
    if (!passwordOk) {
      return reply.code(401).send({
        error: 'INVALID_PASSWORD',
        message: 'Password confirmation failed; account was not deleted',
      });
    }

    if (deps.stravaClient) {
      const stravaConn = await deps.store.getStravaConnection(user.id);
      if (stravaConn) {
        try {
          const accessToken = decryptSecret(
            stravaConn.accessTokenEnc,
            deps.config.tokenEncryptionKey,
          );
          await deps.stravaClient.deauthorize(accessToken);
        } catch {
          // Best-effort upstream revocation; account deletion always proceeds
        }
      }
    }

    if (deps.cloudProviders) {
      const connections = await deps.store.listProviderConnections(user.id);
      for (const conn of connections) {
        if (conn.provider === 'garmin' || !conn.accessTokenEnc) continue;
        const client = deps.cloudProviders.oauth[conn.provider];
        if (!client?.revoke) continue;
        try {
          const token = decryptSecret(conn.accessTokenEnc, deps.config.tokenEncryptionKey);
          await client.revoke(token, conn.externalUserId);
        } catch {
          // Best-effort upstream revocation; cascade delete always proceeds
        }
      }
    }

    await deps.store.deleteUserCascade(user.id);
    return reply.code(200).send({
      status: 'deleted',
      message: 'Account and all associated activity, memberships, and tokens permanently deleted.',
    });
  });
}
