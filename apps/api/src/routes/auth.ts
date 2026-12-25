import { randomUUID } from 'node:crypto';
import {
  LoginRequestSchema,
  PasswordResetRequestSchema,
  RefreshRequestSchema,
  SignupRequestSchema,
} from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config/env.js';
import { toPublicUser } from '../db/postgres-store.js';
import type { AppStore } from '../db/store-types.js';
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyPassword,
  type PasswordHashOptions,
} from '../services/crypto.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const MS_PER_DAY = 86_400_000;

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    store: AppStore;
    config: ApiConfig;
    now?: () => Date;
    passwordHashOptions?: PasswordHashOptions;
  },
): void {
  const getNow = deps.now ?? (() => new Date());
  const hashOpts = deps.passwordHashOptions;

  // Lazy constant-time dummy hash so unknown-username logins spend comparable CPU time.
  let dummyHashPromise: Promise<string> | null = null;
  const getDummyHash = (): Promise<string> => {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword('stride-dummy-constant-time-secret', hashOpts);
    }
    return dummyHashPromise;
  };

  const authRateLimit = {
    max: deps.config.rateLimits.auth.max,
    timeWindow: deps.config.rateLimits.auth.timeWindow,
  };

  async function issueSession(user: { id: string; username: string; role: 'member' | 'admin' }) {
    const now = getNow();
    const refreshToken = generateOpaqueToken(32);
    const tokenFamily = randomUUID();
    const expiresAt = new Date(now.getTime() + deps.config.refreshTokenTtlDays * MS_PER_DAY);

    await deps.store.createRefreshToken({
      userId: user.id,
      tokenHash: hashOpaqueToken(refreshToken),
      tokenFamily,
      expiresAt,
    });

    const accessToken = await signAccessToken(
      { userId: user.id, username: user.username, role: user.role },
      deps.config.jwtSecret,
      deps.config.accessTokenTtlSeconds,
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: deps.config.accessTokenTtlSeconds,
    };
  }

  app.post(
    '/api/v1/auth/signup',
    { config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const parsed = SignupRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      try {
        const passwordHash = await hashPassword(parsed.data.password, hashOpts);
        const user = await deps.store.signupWithInvite({
          inviteCode: parsed.data.inviteCode,
          username: parsed.data.username,
          displayName: parsed.data.displayName,
          passwordHash,
          now: getNow(),
        });

        const tokens = await issueSession(user);
        return reply.code(201).send({
          ...tokens,
          user: toPublicUser(user),
        });
      } catch (error) {
        return handleStoreError(reply, error);
      }
    },
  );

  app.post(
    '/api/v1/auth/login',
    { config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const parsed = LoginRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      const user = await deps.store.findUserByUsername(parsed.data.username);
      if (!user) {
        await verifyPassword(await getDummyHash(), parsed.data.password);
        return reply.code(401).send({
          error: 'INVALID_CREDENTIALS',
          message: 'Invalid username or password',
        });
      }

      const ok = await verifyPassword(user.passwordHash, parsed.data.password);
      if (!ok) {
        return reply.code(401).send({
          error: 'INVALID_CREDENTIALS',
          message: 'Invalid username or password',
        });
      }

      const tokens = await issueSession(user);
      return reply.code(200).send({
        ...tokens,
        user: toPublicUser(user),
      });
    },
  );

  app.post(
    '/api/v1/auth/refresh',
    { config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const parsed = RefreshRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      const tokenHash = hashOpaqueToken(parsed.data.refreshToken);
      const existing = await deps.store.findRefreshTokenByHash(tokenHash);
      if (!existing) {
        return reply.code(401).send({
          error: 'INVALID_REFRESH_TOKEN',
          message: 'Refresh token is invalid',
        });
      }

      if (existing.revokedAt !== null) {
        // Reuse of a rotated/revoked refresh token indicates theft; revoke the entire family.
        await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
        return reply.code(401).send({
          error: 'TOKEN_REUSE_DETECTED',
          message: 'Refresh token reuse detected; session family revoked. Please sign in again.',
        });
      }

      const now = getNow();
      if (new Date(existing.expiresAt).getTime() <= now.getTime()) {
        return reply.code(401).send({
          error: 'REFRESH_TOKEN_EXPIRED',
          message: 'Refresh token has expired. Please sign in again.',
        });
      }

      const user = await deps.store.findUserById(existing.userId);
      if (!user) {
        return reply.code(401).send({
          error: 'ACCOUNT_NOT_FOUND',
          message: 'Account no longer exists',
        });
      }

      const newRefreshToken = generateOpaqueToken(32);
      const newExpiresAt = new Date(now.getTime() + deps.config.refreshTokenTtlDays * MS_PER_DAY);

      const rotated = await deps.store.rotateRefreshToken({
        oldTokenId: existing.id,
        userId: user.id,
        newTokenHash: hashOpaqueToken(newRefreshToken),
        tokenFamily: existing.tokenFamily,
        expiresAt: newExpiresAt,
      });
      if (!rotated) {
        // Another request already rotated this token; treat as reuse.
        await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
        return reply.code(401).send({
          error: 'TOKEN_REUSE_DETECTED',
          message: 'Refresh token reuse detected; session family revoked. Please sign in again.',
        });
      }

      const accessToken = await signAccessToken(
        { userId: user.id, username: user.username, role: user.role },
        deps.config.jwtSecret,
        deps.config.accessTokenTtlSeconds,
      );

      return reply.code(200).send({
        accessToken,
        refreshToken: newRefreshToken,
        expiresIn: deps.config.accessTokenTtlSeconds,
        user: toPublicUser(user),
      });
    },
  );

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const parsed = RefreshRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    await deps.store.revokeRefreshTokenByHash(hashOpaqueToken(parsed.data.refreshToken));
    return reply.code(204).send();
  });

  app.post(
    '/api/v1/auth/reset-password',
    { config: { rateLimit: authRateLimit } },
    async (request, reply) => {
      const parsed = PasswordResetRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      const user = await deps.store.findUserByUsername(parsed.data.username);
      if (!user) {
        return reply.code(400).send({
          error: 'INVALID_RESET_CODE',
          message: 'Password reset code is invalid or expired',
        });
      }

      const resetToken = await deps.store.findValidPasswordResetToken(
        user.id,
        hashOpaqueToken(parsed.data.resetCode),
        getNow(),
      );
      if (!resetToken) {
        return reply.code(400).send({
          error: 'INVALID_RESET_CODE',
          message: 'Password reset code is invalid or expired',
        });
      }

      const newPasswordHash = await hashPassword(parsed.data.newPassword, hashOpts);
      await deps.store.updateUserPasswordAndRevokeSessions(user.id, newPasswordHash, resetToken.id);

      return reply.code(200).send({
        status: 'password_updated',
        message: 'Password updated and all prior sessions revoked. Please sign in again.',
      });
    },
  );
}
