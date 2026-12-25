import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeChecksum,
  getDefaultMigrationsDir,
  getMigrationStatus,
  loadMigrationFiles,
  MigrationChecksumError,
  runMigrations,
  syncAppRolePassword,
  type AppliedMigrationRow,
  type MigrationClientLike,
  type MigrationQueryResult,
} from '../src/db/migrate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

class FakePgMigrationClient implements MigrationClientLike {
  public readonly queries: Array<{ text: string; values?: readonly unknown[] }> = [];
  public appliedRows: AppliedMigrationRow[] = [];
  public failOnSqlSubstring: string | null = null;
  private txSnapshot: AppliedMigrationRow[] | null = null;

  async query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<MigrationQueryResult<Row>> {
    this.queries.push({ text, values });
    const trimmed = text.trim();

    if (trimmed === 'BEGIN') {
      this.txSnapshot = [...this.appliedRows];
      return { rows: [] };
    }
    if (trimmed === 'COMMIT') {
      this.txSnapshot = null;
      return { rows: [] };
    }
    if (trimmed === 'ROLLBACK') {
      if (this.txSnapshot !== null) {
        this.appliedRows = this.txSnapshot;
        this.txSnapshot = null;
      }
      return { rows: [] };
    }
    if (this.failOnSqlSubstring && trimmed.includes(this.failOnSqlSubstring)) {
      throw new Error(`Simulated failure on ${this.failOnSqlSubstring}`);
    }
    if (trimmed.startsWith('SELECT version, name, checksum, applied_at FROM schema_migrations')) {
      return { rows: [...this.appliedRows] as Row[] };
    }
    if (trimmed.startsWith('INSERT INTO schema_migrations')) {
      const [version, name, checksum] = values as [string, string, string];
      this.appliedRows.push({
        version,
        name,
        checksum,
        applied_at: new Date().toISOString(),
      });
      return { rows: [] };
    }

    return { rows: [] };
  }
}

describe('PostgreSQL schema & privacy invariants (0001_initial.sql)', () => {
  it('matches canonical root schema.sql byte-for-byte', async () => {
    const [rootSchema, initialMigration] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'schema.sql'), 'utf8'),
      readFile(path.join(getDefaultMigrationsDir(), '0001_initial.sql'), 'utf8'),
    ]);

    expect(initialMigration).toBe(rootSchema);
  });

  it('enforces daily_activity contains STRICTLY the 7 allowed columns', async () => {
    const sql = await readFile(path.join(getDefaultMigrationsDir(), '0001_initial.sql'), 'utf8');
    const tableMatch = /CREATE TABLE daily_activity\s*\(([\s\S]*?)\);/m.exec(sql);
    expect(tableMatch).not.toBeNull();

    const body = tableMatch![1]!;
    const columnNames = body
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.length > 0 &&
          !line.startsWith('--') &&
          !line.startsWith('CONSTRAINT') &&
          !line.startsWith('CHECK') &&
          !line.startsWith('PRIMARY KEY') &&
          !line.startsWith('UNIQUE') &&
          !line.startsWith('FOREIGN KEY'),
      )
      .map((line) => line.split(/\s+/)[0]!);

    expect(columnNames).toEqual([
      'id',
      'user_id',
      'activity_date',
      'steps',
      'distance_meters',
      'source',
      'synced_at',
    ]);
  });

  it('keeps users table strictly pseudonymous (no email, phone, or real name columns)', async () => {
    const sql = await readFile(path.join(getDefaultMigrationsDir(), '0001_initial.sql'), 'utf8');
    const usersMatch = /CREATE TABLE users\s*\(([\s\S]*?)\);/m.exec(sql);
    expect(usersMatch).not.toBeNull();

    const body = usersMatch![1]!.toLowerCase();
    expect(body).not.toMatch(/\b(email|phone|first_name|last_name|real_name|full_name)\b/);
  });

  it('enables and forces RLS on all sensitive tables with NOBYPASSRLS stride_app role', async () => {
    const sql = await readFile(path.join(getDefaultMigrationsDir(), '0001_initial.sql'), 'utf8');

    expect(sql).toMatch(/CREATE ROLE stride_app[\s\S]*NOSUPERUSER[\s\S]*NOBYPASSRLS/);
    for (const table of [
      'daily_activity',
      'strava_connections',
      'challenge_members',
      'challenge_final_standings',
    ]) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
    }

    expect(sql).toContain('REVOKE ALL ON FUNCTION');
    expect(sql).toContain('FROM PUBLIC;');
    expect(sql).toContain('CREATE UNIQUE INDEX uq_daily_activity_user_date');
    expect(sql).toContain('ON daily_activity (user_id, activity_date)');
    expect(sql).toContain('INCLUDE (steps, distance_meters, source, synced_at)');
  });

  it('enforces self-only RLS and zero PII on 0002_cloud_integrations.sql while keeping daily_activity at 7 columns', async () => {
    const sql = await readFile(
      path.join(getDefaultMigrationsDir(), '0002_cloud_integrations.sql'),
      'utf8',
    );
    expect(sql).toContain('ALTER TABLE provider_connections ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE provider_connections FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('REFERENCES users(id) ON DELETE CASCADE');
    expect(sql).not.toMatch(/ALTER TABLE daily_activity\s+ADD COLUMN/i);
    expect(sql.toLowerCase()).not.toMatch(/\b(email|first_name|last_name|avatar)\b/);
  });

  it('adds a membership-checked SECURITY DEFINER helper for challenge activity reads', async () => {
    const sql = await readFile(
      path.join(getDefaultMigrationsDir(), '0003_challenge_activity_fetch.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE OR REPLACE FUNCTION get_challenge_activities_for_member');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('is_challenge_member(p_challenge_id, app_current_user_id())');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION get_challenge_activities_for_member');
    expect(sql).not.toMatch(/ALTER TABLE daily_activity\s+ADD COLUMN/i);
  });

  it('adds a partial index on refresh_tokens(token_family) for family revocation in 0004', async () => {
    const sql = await readFile(
      path.join(getDefaultMigrationsDir(), '0004_refresh_tokens_family_index.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_active');
    expect(sql).toContain('ON refresh_tokens (token_family)');
    expect(sql).toContain('WHERE revoked_at IS NULL');
    expect(sql).not.toMatch(/ALTER TABLE daily_activity\s+ADD COLUMN/i);
  });

  it('adds token_version and clamps challenge activity reads to the challenge window in 0005', async () => {
    const sql = await readFile(
      path.join(getDefaultMigrationsDir(), '0005_session_version_and_activity_window.sql'),
      'utf8',
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0');
    expect(sql).toContain('GREATEST(p_start_date, c.start_date)');
    expect(sql).toContain('LEAST(p_end_date, c.end_date)');
    expect(sql).toContain('is_challenge_member(p_challenge_id, app_current_user_id())');
    expect(sql).not.toMatch(/ALTER TABLE daily_activity\s+ADD COLUMN/i);
  });
});

describe('Migration runner', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function createTempMigrationsDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'stride-migrations-'));
    tempDirs.push(dir);
    return dir;
  }

  it('loads and applies migrations in lexical order and is idempotent on re-run', async () => {
    const dir = await createTempMigrationsDir();
    await writeFile(path.join(dir, '0002_second.sql'), 'SELECT 2;');
    await writeFile(path.join(dir, '0001_first.sql'), 'SELECT 1;');

    const loaded = await loadMigrationFiles(dir);
    expect(loaded.map((m) => `${m.version}_${m.name}`)).toEqual(['0001_first', '0002_second']);

    const client = new FakePgMigrationClient();
    const firstRun = await runMigrations(client, { migrationsDir: dir });
    expect(firstRun).toEqual({
      appliedNow: ['0001_first', '0002_second'],
      alreadyApplied: [],
      totalApplied: 2,
      appRolePasswordSynced: false,
    });

    const secondRun = await runMigrations(client, { migrationsDir: dir });
    expect(secondRun).toEqual({
      appliedNow: [],
      alreadyApplied: ['0001_first', '0002_second'],
      totalApplied: 2,
      appRolePasswordSynced: false,
    });
  });

  it('detects checksum drift on previously applied migrations', async () => {
    const dir = await createTempMigrationsDir();
    await writeFile(path.join(dir, '0001_first.sql'), 'SELECT 1;');

    const client = new FakePgMigrationClient();
    await runMigrations(client, { migrationsDir: dir });

    await writeFile(path.join(dir, '0001_first.sql'), 'SELECT 999;');
    const status = await getMigrationStatus(client, dir);
    expect(status.checksumMismatches).toHaveLength(1);
    expect(status.checksumMismatches[0]!.expectedChecksum).toBe(computeChecksum('SELECT 1;'));
    expect(status.checksumMismatches[0]!.actualChecksum).toBe(computeChecksum('SELECT 999;'));

    await expect(runMigrations(client, { migrationsDir: dir })).rejects.toThrow(
      MigrationChecksumError,
    );
  });

  it('rolls back cleanly when a migration fails mid-apply', async () => {
    const dir = await createTempMigrationsDir();
    await writeFile(path.join(dir, '0001_ok.sql'), 'SELECT 1;');
    await writeFile(path.join(dir, '0002_boom.sql'), 'CREATE TABLE broken_table ();');

    const client = new FakePgMigrationClient();
    client.failOnSqlSubstring = 'broken_table';

    await expect(runMigrations(client, { migrationsDir: dir })).rejects.toThrow(
      'Simulated failure on broken_table',
    );
    expect(client.appliedRows.map((r) => r.version)).toEqual(['0001']);
    expect(client.queries.some((q) => q.text.trim() === 'ROLLBACK')).toBe(true);
  });

  it('syncs stride_app password via parameterized set_config without interpolating secret into SQL', async () => {
    const client = new FakePgMigrationClient();
    const secret = "p@ss'w0rd$$;DROP TABLE users;--";

    await syncAppRolePassword(client, secret);

    const setConfigCall = client.queries.find((q) => q.text.includes('set_config'));
    expect(setConfigCall?.values).toEqual([secret]);

    // Ensure the secret never appears literally in any SQL string
    for (const q of client.queries) {
      expect(q.text).not.toContain(secret);
    }
  });
});
