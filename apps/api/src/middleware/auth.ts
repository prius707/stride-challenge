import type { UserRole } from '@stride/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../config/env.js';
import type { AppStore } from '../db/store-types.js';
import { verifyAccessToken } from '../services/crypto.js';

export interface AuthContext {
  userId: string;
  username: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

export function createRequireAuth(
  config: Pick<ApiConfig, 'jwtSecret'>,
  store: Pick<AppStore, 'findUserById'>,
) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: 'Missing or malformed Bearer access token',
      });
    }

    const claims = await verifyAccessToken(token, config.jwtSecret);
    if (!claims) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: 'Access token is invalid or expired',
      });
    }

    const user = await store.findUserById(claims.userId);
    if (!user || user.tokenVersion !== claims.tokenVersion) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        message: 'Access token is invalid or expired',
      });
    }

    request.auth = {
      userId: user.id,
      username: user.username,
      role: user.role,
    };
  };
}

export function createRequireAdmin(
  config: Pick<ApiConfig, 'jwtSecret'>,
  store: Pick<AppStore, 'findUserById'>,
) {
  const requireAuth = createRequireAuth(config, store);
  return async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    await requireAuth(request, reply);
    if (reply.sent) return;

    if (request.auth?.role !== 'admin') {
      return reply.code(403).send({
        error: 'FORBIDDEN',
        message: 'Admin privileges are required for this action',
      });
    }
  };
}
