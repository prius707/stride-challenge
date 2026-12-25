import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { CloudOAuthProvider, UserRole } from '@stride/shared';
import argon2 from 'argon2';
import { SignJWT, jwtVerify } from 'jose';

export interface AccessTokenClaims {
  userId: string;
  username: string;
  role: UserRole;
  tokenVersion: number;
}

export interface PasswordHashOptions {
  memoryCost?: number;
  timeCost?: number;
  parallelism?: number;
}

const DEFAULT_ARGON2_OPTIONS: Required<PasswordHashOptions> = {
  memoryCost: 65_536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

const JWT_ISSUER = 'stride-challenge';
const JWT_AUDIENCE = 'stride-challenge-api';
const HUMAN_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export async function hashPassword(
  plaintext: string,
  options: PasswordHashOptions = {},
): Promise<string> {
  return argon2.hash(plaintext, {
    type: argon2.argon2id,
    memoryCost: options.memoryCost ?? DEFAULT_ARGON2_OPTIONS.memoryCost,
    timeCost: options.timeCost ?? DEFAULT_ARGON2_OPTIONS.timeCost,
    parallelism: options.parallelism ?? DEFAULT_ARGON2_OPTIONS.parallelism,
  });
}

export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Generates an unambiguous human-shareable alphanumeric code (omits 0/O/1/I)
 * for private invite codes, challenge join codes, and admin reset codes.
 */
export function generateHumanCode(length = 8, prefix?: string): string {
  const bytes = randomBytes(length);
  let body = '';
  for (let i = 0; i < length; i += 1) {
    body += HUMAN_CODE_ALPHABET[bytes[i]! % HUMAN_CODE_ALPHABET.length]!;
  }
  return prefix ? `${prefix}-${body}` : body;
}

export async function signAccessToken(
  claims: AccessTokenClaims,
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    username: claims.username,
    role: claims.role,
    tv: claims.tokenVersion,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenClaims | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    });

    if (
      typeof payload.sub !== 'string' ||
      typeof payload.username !== 'string' ||
      (payload.role !== 'member' && payload.role !== 'admin') ||
      typeof payload.tv !== 'number' ||
      !Number.isInteger(payload.tv) ||
      payload.tv < 0
    ) {
      return null;
    }

    return {
      userId: payload.sub,
      username: payload.username,
      role: payload.role,
      tokenVersion: payload.tv,
    };
  } catch {
    return null;
  }
}

export interface OAuthStateClaims {
  userId: string;
  platform: 'web' | 'mobile';
}

export async function signOAuthStateToken(
  claims: OAuthStateClaims,
  secret: string,
  ttlSeconds = 600,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    purpose: 'strava_oauth',
    platform: claims.platform,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyOAuthStateToken(
  token: string,
  secret: string,
): Promise<OAuthStateClaims | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    if (
      payload.purpose !== 'strava_oauth' ||
      typeof payload.sub !== 'string' ||
      (payload.platform !== 'web' && payload.platform !== 'mobile')
    ) {
      return null;
    }
    return {
      userId: payload.sub,
      platform: payload.platform,
    };
  } catch {
    return null;
  }
}

export interface ProviderOAuthStateClaims {
  userId: string;
  provider: CloudOAuthProvider;
  platform: 'web' | 'mobile';
}

const VALID_OAUTH_PROVIDERS = new Set<string>(['google_health', 'withings', 'oura', 'polar']);

export async function signProviderOAuthStateToken(
  claims: ProviderOAuthStateClaims,
  secret: string,
  ttlSeconds = 600,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    purpose: 'provider_oauth',
    provider: claims.provider,
    platform: claims.platform,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyProviderOAuthStateToken(
  token: string,
  expectedProvider: CloudOAuthProvider,
  secret: string,
): Promise<ProviderOAuthStateClaims | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    if (
      payload.purpose !== 'provider_oauth' ||
      typeof payload.sub !== 'string' ||
      typeof payload.provider !== 'string' ||
      !VALID_OAUTH_PROVIDERS.has(payload.provider) ||
      payload.provider !== expectedProvider ||
      (payload.platform !== 'web' && payload.platform !== 'mobile')
    ) {
      return null;
    }
    return {
      userId: payload.sub,
      provider: payload.provider as CloudOAuthProvider,
      platform: payload.platform,
    };
  } catch {
    return null;
  }
}

/**
 * Encrypts a secret at rest using AES-256-GCM (used for optional Strava tokens).
 * Output format: `v1:<ivHex>:<authTagHex>:<ciphertextHex>`.
 */
export function encryptSecret(plaintext: string, hexKey: string): string {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('AES-256-GCM encryption key must be exactly 32 bytes (64 hex chars)');
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(encoded: string, hexKey: string): string {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('AES-256-GCM decryption key must be exactly 32 bytes (64 hex chars)');
  }

  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted payload format');
  }

  const iv = Buffer.from(parts[1]!, 'hex');
  const authTag = Buffer.from(parts[2]!, 'hex');
  const ciphertext = Buffer.from(parts[3]!, 'hex');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
