import pg, { type PoolConfig } from 'pg';

const { Pool } = pg;

export interface PostgresEnv {
  POSTGRES_HOST?: string;
  POSTGRES_PORT?: string;
  POSTGRES_DB?: string;
  POSTGRES_OWNER_USER?: string;
  POSTGRES_OWNER_PASSWORD?: string;
  POSTGRES_APP_USER?: string;
  POSTGRES_APP_PASSWORD?: string;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid POSTGRES_PORT value: "${raw}"`);
  }
  return parsed;
}

/**
 * Builds connection config for the privileged maintenance/owner role (`stride_owner`).
 * Used strictly for schema migrations, challenge finalization, and the daily
 * 180-day DELETE + VACUUM (FULL, ANALYZE) retention job.
 */
export function buildOwnerDbConfig(env: PostgresEnv = process.env): PoolConfig {
  const password = env.POSTGRES_OWNER_PASSWORD;
  if (!password) {
    throw new Error('POSTGRES_OWNER_PASSWORD is required for maintenance/migration connections');
  }

  return {
    host: env.POSTGRES_HOST ?? '127.0.0.1',
    port: parsePort(env.POSTGRES_PORT, 5432),
    database: env.POSTGRES_DB ?? 'stride',
    user: env.POSTGRES_OWNER_USER ?? 'stride_owner',
    password,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };
}

/**
 * Builds connection config for the least-privilege runtime API role (`stride_app`).
 * This role has NOBYPASSRLS so PostgreSQL enforces Row Level Security on every query.
 */
export function buildAppDbConfig(env: PostgresEnv = process.env): PoolConfig {
  const password = env.POSTGRES_APP_PASSWORD;
  if (!password) {
    throw new Error('POSTGRES_APP_PASSWORD is required for runtime API connections');
  }

  return {
    host: env.POSTGRES_HOST ?? '127.0.0.1',
    port: parsePort(env.POSTGRES_PORT, 5432),
    database: env.POSTGRES_DB ?? 'stride',
    user: env.POSTGRES_APP_USER ?? 'stride_app',
    password,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };
}

export function createOwnerPool(env: PostgresEnv = process.env): pg.Pool {
  return new Pool(buildOwnerDbConfig(env));
}

export function createAppPool(env: PostgresEnv = process.env): pg.Pool {
  return new Pool(buildAppDbConfig(env));
}
