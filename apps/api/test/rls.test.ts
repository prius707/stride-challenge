import { describe, expect, it } from 'vitest';
import { withUserContext, type RlsClientLike, type RlsPoolLike } from '../src/db/rls.js';

class FakeRlsClient implements RlsClientLike {
  public readonly queries: Array<{ text: string; values?: readonly unknown[] }> = [];
  public released = false;

  async query(text: string, values?: readonly unknown[]): Promise<unknown> {
    this.queries.push({ text, values });
    return { rows: [] };
  }

  release(): void {
    this.released = true;
  }
}

describe('withUserContext (RLS session helper)', () => {
  it('sets transaction-local app.current_user_id, commits, and releases client', async () => {
    const client = new FakeRlsClient();
    const pool: RlsPoolLike = { connect: async () => client };
    const userId = '11111111-2222-3333-4444-555555555555';

    const value = await withUserContext(pool, userId, async (tx) => {
      await tx.query('SELECT * FROM daily_activity');
      return 42;
    });

    expect(value).toBe(42);
    expect(client.released).toBe(true);
    expect(client.queries).toEqual([
      { text: 'BEGIN', values: undefined },
      { text: "SELECT set_config('app.current_user_id', $1, true)", values: [userId] },
      { text: 'SELECT * FROM daily_activity', values: undefined },
      { text: 'COMMIT', values: undefined },
    ]);
  });

  it('rolls back and still releases client when callback throws', async () => {
    const client = new FakeRlsClient();
    const pool: RlsPoolLike = { connect: async () => client };
    const userId = '11111111-2222-3333-4444-555555555555';

    await expect(
      withUserContext(pool, userId, async () => {
        throw new Error('query exploded');
      }),
    ).rejects.toThrow('query exploded');

    expect(client.released).toBe(true);
    expect(client.queries.map((q) => q.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_user_id', $1, true)",
      'ROLLBACK',
    ]);
  });

  it('rejects invalid non-UUID userId before acquiring a DB connection', async () => {
    let connectCalled = false;
    const pool: RlsPoolLike = {
      connect: async () => {
        connectCalled = true;
        return new FakeRlsClient();
      },
    };

    await expect(
      withUserContext(pool, 'not-a-uuid', async () => 'unreachable'),
    ).rejects.toThrow('valid UUID');
    expect(connectCalled).toBe(false);
  });
});
