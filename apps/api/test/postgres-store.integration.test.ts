import { randomUUID } from 'node:crypto';
import { addCalendarDays, formatUtcCalendarDate } from '@stride/shared';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { PostgresAppStore } from '../src/db/postgres-store.js';
import { withUserContext } from '../src/db/rls.js';

const enabled = process.env.STRIDE_PG_TEST === '1';

describe.skipIf(!enabled)('PostgresAppStore integration', () => {
  const ownerConfig = {
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number.parseInt(process.env.POSTGRES_PORT ?? '5432', 10),
    database: process.env.POSTGRES_DB ?? 'stride',
    user: process.env.POSTGRES_OWNER_USER ?? 'stride_owner',
    password: process.env.POSTGRES_OWNER_PASSWORD ?? '',
  };

  let ownerPool: pg.Pool;
  let appPool: pg.Pool;
  let store: PostgresAppStore;

  beforeAll(async () => {
    ownerPool = new pg.Pool({ ...ownerConfig, max: 4 });
    const client = await ownerPool.connect();
    try {
      await runMigrations(client, {
        appRolePassword: process.env.POSTGRES_APP_PASSWORD ?? 'stride-app-password',
      });
    } finally {
      client.release();
    }

    appPool = new pg.Pool({
      host: ownerConfig.host,
      port: ownerConfig.port,
      database: ownerConfig.database,
      user: process.env.POSTGRES_APP_USER ?? 'stride_app',
      password: process.env.POSTGRES_APP_PASSWORD ?? 'stride-app-password',
      max: 4,
    });
    store = new PostgresAppStore(appPool, ownerPool);
  });

  afterAll(async () => {
    await Promise.all([appPool?.end(), ownerPool?.end()]);
  });

  it('returns challenge activity only to members and hides it from outsiders', async () => {
    const suffix = randomUUID().slice(0, 8);
    const admin = await store.createBootstrapAdmin({
      username: `pg_admin_${suffix}`,
      displayName: 'PG Admin',
      passwordHash: 'hash',
    });
    const inviteA = await store.createInviteCode({
      code: `PGA-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });
    const inviteB = await store.createInviteCode({
      code: `PGB-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });
    const member = await store.signupWithInvite({
      inviteCode: inviteA.code,
      username: `pg_member_${suffix}`,
      displayName: 'PG Member',
      passwordHash: 'hash',
      now: new Date(),
    });
    const outsider = await store.signupWithInvite({
      inviteCode: inviteB.code,
      username: `pg_outsider_${suffix}`,
      displayName: 'PG Outsider',
      passwordHash: 'hash',
      now: new Date(),
    });

    const created = await store.createChallenge(member.id, {
      title: 'PG Privacy Cup',
      description: null,
      mode: 'leaderboard',
      metric: 'steps',
      startDate: '2026-12-01',
      endDate: '2026-12-25',
      gracePeriodHours: 48,
      targetValue: null,
      isTeamBased: false,
      joinCode: `CHPG${suffix}`.slice(0, 16),
    });

    await store.upsertDailyActivity(member.id, 'healthkit', [
      { date: '2026-12-20', steps: 9_000, distance_meters: 6_500 },
    ]);

    const visible = await store.getChallengeActivitiesForMember(
      member.id,
      created.challenge.id,
      '2026-12-01',
      '2026-12-25',
    );
    expect(visible).toHaveLength(1);
    expect(visible[0]?.steps).toBe(9_000);

    const hidden = await store.getChallengeActivitiesForMember(
      outsider.id,
      created.challenge.id,
      '2026-12-01',
      '2026-12-25',
    );
    expect(hidden).toEqual([]);
  });

  it('rotates a refresh token only once under concurrent reuse', async () => {
    const suffix = randomUUID().slice(0, 8);
    const admin = await store.createBootstrapAdmin({
      username: `pg_admin_rot_${suffix}`,
      displayName: 'PG Admin Rot',
      passwordHash: 'hash',
    });
    const invite = await store.createInviteCode({
      code: `PGR-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });

    const user = await store.signupWithInvite({
      inviteCode: invite.code,
      username: `pg_rotate_${suffix}`,
      displayName: 'PG Rotate',
      passwordHash: 'hash',
      now: new Date(),
    });
    const original = await store.createRefreshToken({
      userId: user.id,
      tokenHash: `orig-${suffix}`,
      tokenFamily: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const [first, second] = await Promise.all([
      store.rotateRefreshToken({
        oldTokenId: original.id,
        userId: user.id,
        newTokenHash: `next-a-${suffix}`,
        tokenFamily: original.tokenFamily,
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
      store.rotateRefreshToken({
        oldTokenId: original.id,
        userId: user.id,
        newTokenHash: `next-b-${suffix}`,
        tokenFamily: original.tokenFamily,
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
    ]);

    expect([first, second].filter((token) => token !== null)).toHaveLength(1);
  });

  it('consumes a password reset token only once under concurrent resets', async () => {
    const suffix = randomUUID().slice(0, 8);
    const admin = await store.createBootstrapAdmin({
      username: `pg_admin_rst_${suffix}`,
      displayName: 'PG Admin Rst',
      passwordHash: 'hash',
    });
    const invite = await store.createInviteCode({
      code: `PGRST-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });

    const user = await store.signupWithInvite({
      inviteCode: invite.code,
      username: `pg_reset_${suffix}`,
      displayName: 'PG Reset',
      passwordHash: 'initial-hash',
      now: new Date(),
    });
    const tokenHash = `reset-hash-${suffix}`;
    await store.createPasswordResetToken({
      userId: user.id,
      tokenHash,
      issuedBy: admin.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const now = new Date();
    const [first, second] = await Promise.all([
      store.consumePasswordResetTokenAndUpdatePassword({
        userId: user.id,
        tokenHash,
        newPasswordHash: 'hash-winner-a',
        now,
      }),
      store.consumePasswordResetTokenAndUpdatePassword({
        userId: user.id,
        tokenHash,
        newPasswordHash: 'hash-winner-b',
        now,
      }),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    const updated = await store.findUserById(user.id);
    expect(updated?.passwordHash).toBe(first ? 'hash-winner-a' : 'hash-winner-b');
    expect(updated?.tokenVersion).toBe(1);
  });

  it('enforces RLS tenant isolation for activity, membership, and provider credentials', async () => {
    const suffix = randomUUID().slice(0, 8);
    const admin = await store.createBootstrapAdmin({
      username: `pg_admin_rls_${suffix}`,
      displayName: 'PG Admin RLS',
      passwordHash: 'hash',
    });
    const inviteA = await store.createInviteCode({
      code: `RLSA-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });
    const inviteB = await store.createInviteCode({
      code: `RLSB-${suffix}`,
      label: null,
      createdBy: admin.id,
      maxUses: 1,
      expiresAt: null,
    });
    const alice = await store.signupWithInvite({
      inviteCode: inviteA.code,
      username: `pg_alice_${suffix}`,
      displayName: 'PG Alice',
      passwordHash: 'hash',
      now: new Date(),
    });
    const bob = await store.signupWithInvite({
      inviteCode: inviteB.code,
      username: `pg_bob_${suffix}`,
      displayName: 'PG Bob',
      passwordHash: 'hash',
      now: new Date(),
    });

    // Keep the challenge joinable and activity dates inside the DB trigger window
    // regardless of the calendar day CI happens to run.
    const today = formatUtcCalendarDate(new Date());
    const startDate = addCalendarDays(today, -10);
    const endDate = today;
    const beforeWindow = addCalendarDays(startDate, -2);
    const inWindow = addCalendarDays(today, -2);
    const afterWindow = addCalendarDays(today, 1);

    const created = await store.createChallenge(alice.id, {
      title: 'RLS Window Cup',
      description: null,
      mode: 'leaderboard',
      metric: 'steps',
      startDate,
      endDate,
      gracePeriodHours: 48,
      targetValue: null,
      isTeamBased: false,
      joinCode: `CHRLS${suffix}`.slice(0, 16),
    });
    await store.joinChallengeByCode(bob.id, created.challenge.joinCode, null, new Date());

    await store.upsertDailyActivity(alice.id, 'healthkit', [
      { date: beforeWindow, steps: 4_000, distance_meters: 3_000 },
      { date: inWindow, steps: 8_000, distance_meters: 6_000 },
      { date: afterWindow, steps: 5_000, distance_meters: 3_500 },
    ]);
    await store.upsertDailyActivity(bob.id, 'healthkit', [
      { date: inWindow, steps: 7_000, distance_meters: 5_000 },
    ]);

    await store.upsertProviderConnection({
      userId: alice.id,
      provider: 'garmin',
      externalUserId: 'garmin-alice',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      apiKeyEnc: 'enc-alice',
      expiresAt: null,
      scope: null,
    });

    const unscoped = await appPool.query('SELECT id FROM daily_activity');
    expect(unscoped.rows).toEqual([]);

    const bobSeesAlice = await withUserContext(appPool, bob.id, async (client) => {
      const res = await client.query<{ activity_date: string; steps: number }>(
        `SELECT activity_date::text AS activity_date, steps
         FROM daily_activity
         WHERE user_id = $1
         ORDER BY activity_date ASC`,
        [alice.id],
      );
      return res.rows;
    });
    expect(bobSeesAlice).toEqual([{ activity_date: inWindow, steps: 8_000 }]);

    await expect(
      withUserContext(appPool, bob.id, async (client) => {
        await client.query(
          `INSERT INTO daily_activity (user_id, activity_date, steps, distance_meters, source)
           VALUES ($1, $2::date, 1, 1, 'healthkit')`,
          [alice.id, inWindow],
        );
      }),
    ).rejects.toThrow();

    const widened = await store.getChallengeActivitiesForMember(
      bob.id,
      created.challenge.id,
      addCalendarDays(today, -30),
      addCalendarDays(today, 10),
    );
    expect(widened.map((row) => row.activity_date).sort()).toEqual([inWindow, inWindow]);
    expect(widened.every((row) => row.activity_date >= startDate && row.activity_date <= endDate)).toBe(
      true,
    );

    const bobProviderRows = await withUserContext(appPool, bob.id, async (client) => {
      const res = await client.query('SELECT user_id FROM provider_connections');
      return res.rows;
    });
    expect(bobProviderRows).toEqual([]);
  });
});
