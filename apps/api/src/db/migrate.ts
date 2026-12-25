import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface MigrationQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
}

export interface MigrationClientLike {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<MigrationQueryResult<Row>>;
}

export interface MigrationFile {
  version: string;
  name: string;
  filePath: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigrationRow {
  version: string;
  name: string;
  checksum: string;
  applied_at: string | Date;
}

export interface ChecksumMismatch {
  version: string;
  name: string;
  expectedChecksum: string;
  actualChecksum: string;
}

export interface MigrationStatus {
  applied: AppliedMigrationRow[];
  pending: MigrationFile[];
  checksumMismatches: ChecksumMismatch[];
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
  appRolePassword?: string;
}

export interface RunMigrationsResult {
  appliedNow: string[];
  alreadyApplied: string[];
  totalApplied: number;
  appRolePasswordSynced: boolean;
}

export class MigrationChecksumError extends Error {
  public readonly mismatches: ChecksumMismatch[];

  constructor(mismatches: ChecksumMismatch[]) {
    const details = mismatches
      .map(
        (m) =>
          `${m.version} (${m.name}): recorded ${m.expectedChecksum.slice(0, 12)}, disk ${m.actualChecksum.slice(0, 12)}`,
      )
      .join('; ');
    super(`Applied migration checksum mismatch detected: ${details}`);
    this.name = 'MigrationChecksumError';
    this.mismatches = mismatches;
  }
}

const MIGRATION_FILENAME_REGEX = /^(\d{4,})_([a-z0-9_]+)\.sql$/;

export function getDefaultMigrationsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, 'migrations');
}

export function computeChecksum(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export async function loadMigrationFiles(
  migrationsDir: string = getDefaultMigrationsDir(),
): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const seenVersions = new Set<string>();
  const migrations: MigrationFile[] = [];

  for (const filename of sqlFiles) {
    const match = MIGRATION_FILENAME_REGEX.exec(filename);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${filename}". Expected format: NNNN_snake_case.sql (e.g. 0001_initial.sql).`,
      );
    }

    const version = match[1]!;
    const name = match[2]!;
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version "${version}" in ${migrationsDir}`);
    }
    seenVersions.add(version);

    const filePath = path.join(migrationsDir, filename);
    const sql = await readFile(filePath, 'utf8');
    migrations.push({
      version,
      name,
      filePath,
      sql,
      checksum: computeChecksum(sql),
    });
  }

  return migrations;
}

export async function ensureMigrationsTable(client: MigrationClientLike): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text        PRIMARY KEY,
      name       text        NOT NULL,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function getMigrationStatus(
  client: MigrationClientLike,
  migrationsDir: string = getDefaultMigrationsDir(),
): Promise<MigrationStatus> {
  await ensureMigrationsTable(client);

  const [diskMigrations, appliedResult] = await Promise.all([
    loadMigrationFiles(migrationsDir),
    client.query<AppliedMigrationRow>(
      'SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC',
    ),
  ]);

  const appliedByVersion = new Map(appliedResult.rows.map((row) => [row.version, row]));
  const pending: MigrationFile[] = [];
  const checksumMismatches: ChecksumMismatch[] = [];

  for (const migration of diskMigrations) {
    const existing = appliedByVersion.get(migration.version);
    if (!existing) {
      pending.push(migration);
      continue;
    }

    if (existing.checksum !== migration.checksum) {
      checksumMismatches.push({
        version: migration.version,
        name: migration.name,
        expectedChecksum: existing.checksum,
        actualChecksum: migration.checksum,
      });
    }
  }

  return {
    applied: appliedResult.rows,
    pending,
    checksumMismatches,
  };
}

/**
 * Updates the `stride_app` runtime role's login password safely without ever
 * interpolating the secret into a SQL string literal.
 */
export async function syncAppRolePassword(
  client: MigrationClientLike,
  appRolePassword: string,
): Promise<void> {
  if (!appRolePassword || appRolePassword.trim().length === 0) {
    throw new Error('appRolePassword must be a non-empty string');
  }

  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.stride_app_password', $1, true)", [
      appRolePassword,
    ]);
    await client.query(`
      DO $$
      BEGIN
        EXECUTE format(
          'ALTER ROLE stride_app WITH LOGIN PASSWORD %L',
          current_setting('app.stride_app_password', true)
        );
      END
      $$;
    `);
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve original error
    }
    throw error;
  }
}

export async function runMigrations(
  client: MigrationClientLike,
  options: RunMigrationsOptions = {},
): Promise<RunMigrationsResult> {
  const migrationsDir = options.migrationsDir ?? getDefaultMigrationsDir();
  const status = await getMigrationStatus(client, migrationsDir);

  if (status.checksumMismatches.length > 0) {
    throw new MigrationChecksumError(status.checksumMismatches);
  }

  const appliedNow: string[] = [];

  for (const migration of status.pending) {
    await client.query('BEGIN');
    try {
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, migration.checksum],
      );
      await client.query('COMMIT');
      appliedNow.push(`${migration.version}_${migration.name}`);
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve original migration failure
      }
      throw error;
    }
  }

  let appRolePasswordSynced = false;
  if (options.appRolePassword) {
    await syncAppRolePassword(client, options.appRolePassword);
    appRolePasswordSynced = true;
  }

  const alreadyApplied = status.applied.map((row) => `${row.version}_${row.name}`);
  return {
    appliedNow,
    alreadyApplied,
    totalApplied: alreadyApplied.length + appliedNow.length,
    appRolePasswordSynced,
  };
}
