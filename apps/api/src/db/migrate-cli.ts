import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMigrationStatus, runMigrations } from './migrate.js';
import { createOwnerPool } from './pool.js';

function loadRootEnvIfPresent(): void {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRootEnv = path.resolve(currentDir, '../../../../.env');
  if (existsSync(repoRootEnv) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(repoRootEnv);
  }
}

async function main(): Promise<void> {
  loadRootEnvIfPresent();

  const command = process.argv[2] ?? 'up';
  if (command !== 'up' && command !== 'status') {
    console.error(`Unknown migration command "${command}". Use "up" or "status".`);
    process.exitCode = 1;
    return;
  }

  const pool = createOwnerPool(process.env);
  const client = await pool.connect();

  try {
    if (command === 'status') {
      const status = await getMigrationStatus(client);
      console.log(`Applied migrations (${status.applied.length}):`);
      for (const row of status.applied) {
        console.log(`  [x] ${row.version}_${row.name}`);
      }
      console.log(`Pending migrations (${status.pending.length}):`);
      for (const item of status.pending) {
        console.log(`  [ ] ${item.version}_${item.name}`);
      }
      if (status.checksumMismatches.length > 0) {
        console.error('Checksum mismatches detected:');
        for (const mismatch of status.checksumMismatches) {
          console.error(`  [!] ${mismatch.version}_${mismatch.name}`);
        }
        process.exitCode = 1;
      }
      return;
    }

    const result = await runMigrations(client, {
      appRolePassword: process.env.POSTGRES_APP_PASSWORD,
    });

    if (result.appliedNow.length === 0) {
      console.log(`Database is up to date (${result.totalApplied} migrations applied).`);
    } else {
      console.log(`Applied ${result.appliedNow.length} migration(s):`);
      for (const name of result.appliedNow) {
        console.log(`  [+] ${name}`);
      }
    }

    if (result.appRolePasswordSynced) {
      console.log('Synchronized runtime role password for "stride_app".');
    } else {
      console.log(
        'Skipped "stride_app" password sync (POSTGRES_APP_PASSWORD not set in environment).',
      );
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Migration failed: ${message}`);
  process.exitCode = 1;
});
