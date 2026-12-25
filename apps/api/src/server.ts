import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { parseApiConfig } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { createAppPool, createOwnerPool } from './db/pool.js';
import { PostgresAppStore } from './db/postgres-store.js';
import { scheduleFinalizerJob } from './jobs/finalize.js';
import { scheduleRetentionJob } from './jobs/retention.js';
import { hashPassword } from './services/crypto.js';

function loadRootEnvIfPresent(): void {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRootEnv = path.resolve(currentDir, '../../../.env');
  if (existsSync(repoRootEnv) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(repoRootEnv);
  }
}

async function start(): Promise<void> {
  loadRootEnvIfPresent();

  const config = parseApiConfig(process.env);
  const ownerPool = createOwnerPool(process.env);
  const appPool = createAppPool(process.env);

  // 1. Run pending SQL migrations and ensure `stride_app` login password matches env.
  const migrationClient = await ownerPool.connect();
  try {
    const migrationResult = await runMigrations(migrationClient, {
      appRolePassword: process.env.POSTGRES_APP_PASSWORD,
    });
    console.log(
      `Migrations ready: ${migrationResult.appliedNow.length} applied now, ${migrationResult.totalApplied} total.`,
    );
  } finally {
    migrationClient.release();
  }

  const store = new PostgresAppStore(appPool, ownerPool);

  // 2. Optional first-boot admin bootstrap (runs ONLY if zero admins exist).
  if (config.bootstrapAdmin) {
    const existingAdmins = await store.countAdmins();
    if (existingAdmins === 0) {
      const passwordHash = await hashPassword(config.bootstrapAdmin.password);
      await store.createBootstrapAdmin({
        username: config.bootstrapAdmin.username,
        displayName: config.bootstrapAdmin.displayName,
        passwordHash,
      });
      console.log(`Seeded initial admin account "${config.bootstrapAdmin.username}".`);
    }
  }

  const app = await buildApp({ config, store });

  // 3. Start scheduled background jobs (180-day VACUUM FULL retention + grace-period finalizer).
  const retentionJob = scheduleRetentionJob(ownerPool, config, app.log);
  const finalizerJob = scheduleFinalizerJob(store, config, app.log);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down Stride Challenge API');

    retentionJob.stop();
    finalizerJob.stop();

    try {
      await app.close();
      await Promise.all([appPool.end(), ownerPool.end()]);
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
}

start().catch((error: unknown) => {
  console.error('Fatal startup error:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
