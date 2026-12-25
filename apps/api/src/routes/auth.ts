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
import type { AppStore, PublicUser } from '../db/store-types.js';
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
const REFRESH_REUSE_GRACE_MS = 10_000;
const MAX_RECENT_ROTATIONS = 10_000;

interface RecentRotationEntry {
  newRefreshToken: string;
  newTokenHash: string;
  rotatedAtMs: number;
}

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

  // Bounded short-lived grace cache for recently rotated refresh tokens so
  // concurrent multi-tab refreshes or lost-response retries receive the already-issued
  // successor instead of revoking the family. Replays after the grace window, or of
  // an older token whose successor has already been rotated/revoked, still revoke
  // the entire token family.
  const recentRotations = new Map<string, RecentRotationEntry>();
  const inFlightRotations = new Map<string, Promise<RecentRotationEntry | null>>();

  function pruneRecentRotations(nowMs: number): void {
    for (const [key, entry] of recentRotations) {
      if (nowMs - entry.rotatedAtMs > REFRESH_REUSE_GRACE_MS) {
        recentRotations.delete(key);
      } else if (recentRotations.size <= MAX_RECENT_ROTATIONS) {
        break;
      }
    }
    while (recentRotations.size > MAX_RECENT_ROTATIONS) {
      const oldestKey = recentRotations.keys().next().value;
      if (oldestKey === undefined) break;
      recentRotations.delete(oldestKey);
    }
  }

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

  async function issueSession(user: {
    id: string;
    username: string;
    role: 'member' | 'admin';
    tokenVersion: number;
  }) {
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
      { userId: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion },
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

      // If an identical refresh token is currently rotating in-flight, wait for
      // that rotation to settle so concurrent tabs observe the same successor.
      const pending = inFlightRotations.get(tokenHash);
      if (pending) {
        await pending.catch(() => null);
      }

      const existing = await deps.store.findRefreshTokenByHash(tokenHash);
      if (!existing) {
        return reply.code(401).send({
          error: 'INVALID_REFRESH_TOKEN',
          message: 'Refresh token is invalid',
        });
      }

      const now = getNow();

      const tryServeGraceSuccessor = async (): Promise<{
        accessToken: string;
        refreshToken: string;
        expiresIn: number;
        user: PublicUser;
      } | null> => {
        const recent = recentRotations.get(tokenHash);
        if (!recent) return null;

        if (now.getTime() - recent.rotatedAtMs > REFRESH_REUSE_GRACE_MS) {
          recentRotations.delete(tokenHash);
          return null;
        }

        // Only serve the successor if it is still the active, unrevoked, unexpired tip
        // of the token family. If the successor was already rotated or revoked, this
        // is a replay of an older token and must trigger family revocation.
        const successor = await deps.store.findRefreshTokenByHash(recent.newTokenHash);
        if (
          !successor ||
          successor.revokedAt !== null ||
          new Date(successor.expiresAt).getTime() <= now.getTime()
        ) {
          recentRotations.delete(tokenHash);
          return null;
        }

        const successorUser = await deps.store.findUserById(successor.userId);
        if (!successorUser) {
          recentRotations.delete(tokenHash);
          return null;
        }

        const accessToken = await signAccessToken(
          {
            userId: successorUser.id,
            username: successorUser.username,
            role: successorUser.role,
            tokenVersion: successorUser.tokenVersion,
          },
          deps.config.jwtSecret,
          deps.config.accessTokenTtlSeconds,
        );

        return {
          accessToken,
          refreshToken: recent.newRefreshToken,
          expiresIn: deps.config.accessTokenTtlSeconds,
          user: toPublicUser(successorUser),
        };
      };

      if (existing.revokedAt !== null) {
        const graceResponse = await tryServeGraceSuccessor();
        if (graceResponse) {
          return reply.code(200).send(graceResponse);
        }

        // Reuse of a rotated/revoked refresh token indicates theft; revoke the entire family.
        await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
        return reply.code(401).send({
          error: 'TOKEN_REUSE_DETECTED',
          message: 'Refresh token reuse detected; session family revoked. Please sign in again.',
        });
      }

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

      // Re-check inFlightRotations in case a sibling request began rotating while
      // we were awaiting the store lookups above.
      const racedPending = inFlightRotations.get(tokenHash);
      if (racedPending) {
        await racedPending.catch(() => null);
        const graceResponse = await tryServeGraceSuccessor();
        if (graceResponse) {
          return reply.code(200).send(graceResponse);
        }
        await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
        return reply.code(401).send({
          error: 'TOKEN_REUSE_DETECTED',
          message: 'Refresh token reuse detected; session family revoked. Please sign in again.',
        });
      }

      const newRefreshToken = generateOpaqueToken(32);
      const newTokenHash = hashOpaqueToken(newRefreshToken);
      const newExpiresAt = new Date(now.getTime() + deps.config.refreshTokenTtlDays * MS_PER_DAY);

      const rotationPromise = (async (): Promise<RecentRotationEntry | null> => {
        const rotated = await deps.store.rotateRefreshToken({
          oldTokenId: existing.id,
          userId: user.id,
          newTokenHash,
          tokenFamily: existing.tokenFamily,
          expiresAt: newExpiresAt,
        });
        if (!rotated) return null;

        const entry: RecentRotationEntry = {
          newRefreshToken,
          newTokenHash,
          rotatedAtMs: now.getTime(),
        };
        pruneRecentRotations(now.getTime());
        recentRotations.set(tokenHash, entry);
        return entry;
      })();

      inFlightRotations.set(tokenHash, rotationPromise);
      let rotatedEntry: RecentRotationEntry | null;
      try {
        rotatedEntry = await rotationPromise;
      } finally {
        if (inFlightRotations.get(tokenHash) === rotationPromise) {
          inFlightRotations.delete(tokenHash);
        }
      }

      if (!rotatedEntry) {
        const graceResponse = await tryServeGraceSuccessor();
        if (graceResponse) {
          return reply.code(200).send(graceResponse);
        }
        // Another request already rotated this token; treat as reuse.
        await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
        return reply.code(401).send({
          error: 'TOKEN_REUSE_DETECTED',
          message: 'Refresh token reuse detected; session family revoked. Please sign in again.',
        });
      }

      const accessToken = await signAccessToken(
        { userId: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion },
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

    const tokenHash = hashOpaqueToken(parsed.data.refreshToken);
    const existing = await deps.store.findRefreshTokenByHash(tokenHash);
    if (existing) {
      // Revoke the whole session family so a stale rotated token cannot leave the
      // current successor alive after the user asked to sign out.
      await deps.store.revokeRefreshTokenFamily(existing.tokenFamily);
    }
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

      const tokenHash = hashOpaqueToken(parsed.data.resetCode);
      const resetToken = await deps.store.findValidPasswordResetToken(
        user.id,
        tokenHash,
        getNow(),
      );
      if (!resetToken) {
        return reply.code(400).send({
          error: 'INVALID_RESET_CODE',
          message: 'Password reset code is invalid or expired',
        });
      }

      const newPasswordHash = await hashPassword(parsed.data.newPassword, hashOpts);
      const consumed = await deps.store.consumePasswordResetTokenAndUpdatePassword({
        userId: user.id,
        tokenHash,
        newPasswordHash,
        now: getNow(),
      });
      if (!consumed) {
        return reply.code(400).send({
          error: 'INVALID_RESET_CODE',
          message: 'Password reset code is invalid or expired',
        });
      }

      return reply.code(200).send({
        status: 'password_updated',
        message: 'Password updated and all prior sessions revoked. Please sign in again.',
      });
    },
  );
}
