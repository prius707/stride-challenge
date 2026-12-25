import type { Pool, PoolClient } from 'pg';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RlsPoolLike {
  connect(): Promise<RlsClientLike>;
}

export interface RlsClientLike {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
  release(): void;
}

/**
 * Executes `fn` inside a PostgreSQL transaction on a checked-out client with
 * transaction-local `app.current_user_id` configured for Row Level Security.
 *
 * Because `set_config(..., true)` is transaction-local (`is_local = true`),
 * the user context is guaranteed never to leak across pooled connections.
 */
export async function withUserContext<T>(
  pool: Pick<Pool, 'connect'> | RlsPoolLike,
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!UUID_REGEX.test(userId)) {
    throw new Error('withUserContext requires a valid UUID userId');
  }

  const client = (await pool.connect()) as PoolClient;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original failure if ROLLBACK also errors (e.g. broken connection).
    }
    throw error;
  } finally {
    client.release();
  }
}
