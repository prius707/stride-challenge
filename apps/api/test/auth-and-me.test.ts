import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Auth, Invite Codes, Admin Reset & One-Tap Data Control', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('enforces invite-only pseudonymous signup (rejects email, revoked/exhausted invites, duplicate usernames)', async () => {
    ctx = await createTestApp();

    // Non-admin cannot create invite codes
    const unauthInvite = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/invites',
      payload: { maxUses: 1 },
    });
    expect(unauthInvite.statusCode).toBe(401);

    // Admin mints a single-use invite code
    const inviteRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/invites',
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
      payload: { label: 'Friends Batch', maxUses: 1, expiresInDays: 7 },
    });
    expect(inviteRes.statusCode).toBe(201);
    const { invite } = inviteRes.json() as { invite: { id: string; code: string } };

    // Rejects signup carrying an unexpected `email` field (zero-PII enforcement)
    const emailAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite.code,
        username: 'walker_one',
        displayName: 'Walker One',
        password: 'strong-passphrase-1',
        email: 'no-pii@example.com',
      },
    });
    expect(emailAttempt.statusCode).toBe(400);

    // Valid pseudonymous signup succeeds
    const signupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite.code,
        username: 'Walker_One',
        displayName: 'Walker One',
        password: 'strong-passphrase-1',
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const signedUp = signupRes.json() as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; username: string; role: string };
    };
    expect(signedUp.user.role).toBe('member');

    // Member gets 403 on admin routes
    const memberAdminAttempt = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/invites',
      headers: { authorization: `Bearer ${signedUp.accessToken}` },
    });
    expect(memberAdminAttempt.statusCode).toBe(403);

    // Exhausted invite code is rejected
    const exhaustedAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite.code,
        username: 'walker_two',
        displayName: 'Walker Two',
        password: 'strong-passphrase-2',
      },
    });
    expect(exhaustedAttempt.statusCode).toBe(400);
    expect(exhaustedAttempt.json().error).toBe('INVALID_INVITE');

    // Multi-use invite rejects case-insensitive duplicate username (`walker_one`)
    const invite2Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/invites',
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
      payload: { maxUses: 5 },
    });
    const invite2 = invite2Res.json().invite as { id: string; code: string };

    const dupUser = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite2.code,
        username: 'walker_one',
        displayName: 'Duplicate',
        password: 'strong-passphrase-2',
      },
    });
    expect(dupUser.statusCode).toBe(409);
    expect(dupUser.json().error).toBe('USERNAME_TAKEN');

    // Revoking an invite immediately blocks further signups
    const revokeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/admin/invites/${invite2.id}/revoke`,
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
    });
    expect(revokeRes.statusCode).toBe(200);

    const revokedAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite2.code,
        username: 'walker_three',
        displayName: 'Walker Three',
        password: 'strong-passphrase-3',
      },
    });
    expect(revokedAttempt.statusCode).toBe(400);
  });

  it('rotates refresh tokens and revokes entire token family on reuse detection', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'rotator',
      displayName: 'Token Rotator',
    });

    // Legitimate rotation: RT1 -> RT2
    const refresh1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(refresh1.statusCode).toBe(200);
    const { refreshToken: rt2 } = refresh1.json() as { refreshToken: string };
    expect(rt2).not.toBe(user.refreshToken);

    // Replay of already-rotated RT1 after the grace window triggers TOKEN_REUSE_DETECTED
    // and revokes RT2 too!
    ctx.setNow(new Date('2026-12-25T12:00:15Z'));
    const replayAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(replayAttempt.statusCode).toBe(401);
    expect(replayAttempt.json().error).toBe('TOKEN_REUSE_DETECTED');

    // RT2 from the compromised family must now also fail
    const compromisedFollowup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rt2 },
    });
    expect(compromisedFollowup.statusCode).toBe(401);
  });

  it('returns the same successor across concurrent HTTP refreshes and lost-response retries within the grace window', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'multi_tab_user',
      displayName: 'Multi Tab User',
    });

    // 20 concurrent HTTP refreshes (e.g. multiple browser tabs refreshing simultaneously)
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        ctx.app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          payload: { refreshToken: user.refreshToken },
        }),
      ),
    );

    expect(responses.every((res) => res.statusCode === 200)).toBe(true);
    const issuedTokens = new Set(
      responses.map((res) => (res.json() as { refreshToken: string }).refreshToken),
    );
    expect(issuedTokens.size).toBe(1);
    const [rt2] = [...issuedTokens];
    expect(rt2).toBeDefined();
    expect(rt2).not.toBe(user.refreshToken);

    // Exactly one active refresh token remains in the store (family was NOT revoked)
    const activeAfterBurst = [...ctx.store.refreshTokens.values()].filter(
      (token) => token.userId === user.userId && token.revokedAt === null,
    );
    expect(activeAfterBurst).toHaveLength(1);

    // Lost-response retry 3 seconds later (within the 10s grace window) gets the same RT2
    ctx.setNow(new Date('2026-12-25T12:00:03Z'));
    const retryRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(retryRes.statusCode).toBe(200);
    expect((retryRes.json() as { refreshToken: string }).refreshToken).toBe(rt2);

    // RT2 remains valid and can rotate forward to RT3
    const nextRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rt2 },
    });
    expect(nextRes.statusCode).toBe(200);
    expect((nextRes.json() as { refreshToken: string }).refreshToken).not.toBe(rt2);
  });

  it('revokes the family on replay of an older token even within the grace window, and on replay after logout', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'older_replay_user',
      displayName: 'Older Replay User',
    });

    // RT1 -> RT2 at t = 0s
    const r1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(r1.statusCode).toBe(200);
    const rt2 = (r1.json() as { refreshToken: string }).refreshToken;

    // RT2 -> RT3 at t = 2s
    ctx.setNow(new Date('2026-12-25T12:00:02Z'));
    const r2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rt2 },
    });
    expect(r2.statusCode).toBe(200);
    const rt3 = (r2.json() as { refreshToken: string }).refreshToken;

    // Replay of older RT1 at t = 3s (still within 10s of RT1 rotation, but RT2 is no longer active!)
    ctx.setNow(new Date('2026-12-25T12:00:03Z'));
    const olderReplay = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(olderReplay.statusCode).toBe(401);
    expect(olderReplay.json().error).toBe('TOKEN_REUSE_DETECTED');

    // RT3 must now be revoked too
    const rt3Attempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rt3 },
    });
    expect(rt3Attempt.statusCode).toBe(401);

    // Separate session: logout revokes RT without creating a grace successor
    const loginRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'older_replay_user', password: 'runner-password-123' },
    });
    expect(loginRes.statusCode).toBe(200);
    const loggedOutRt = (loginRes.json() as { refreshToken: string }).refreshToken;

    const logoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: loggedOutRt },
    });
    expect(logoutRes.statusCode).toBe(204);

    const replayAfterLogout = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: loggedOutRt },
    });
    expect(replayAfterLogout.statusCode).toBe(401);
    expect(replayAfterLogout.json().error).toBe('TOKEN_REUSE_DETECTED');
  });

  it('does not issue two active refresh tokens when the same token is rotated concurrently', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'concurrent_rotator',
      displayName: 'Concurrent Rotator',
    });
    const existing = [...ctx.store.refreshTokens.values()].find((token) => token.userId === user.userId)!;

    const [first, second] = await Promise.all([
      ctx.store.rotateRefreshToken({
        oldTokenId: existing.id,
        userId: user.userId,
        newTokenHash: 'hash-a',
        tokenFamily: existing.tokenFamily,
        expiresAt: new Date('2027-01-25T00:00:00Z'),
      }),
      ctx.store.rotateRefreshToken({
        oldTokenId: existing.id,
        userId: user.userId,
        newTokenHash: 'hash-b',
        tokenFamily: existing.tokenFamily,
        expiresAt: new Date('2027-01-25T00:00:00Z'),
      }),
    ]);

    const successes = [first, second].filter((token) => token !== null);
    const active = [...ctx.store.refreshTokens.values()].filter(
      (token) => token.userId === user.userId && token.revokedAt === null,
    );
    expect(successes).toHaveLength(1);
    expect(active).toHaveLength(1);
  });

  it('supports email-free admin password reset codes and revokes all prior refresh tokens', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'forgetful',
      displayName: 'Forgetful Friend',
      password: 'old-password-123',
    });

    const resetCodeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${user.userId}/reset-code`,
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
    });
    expect(resetCodeRes.statusCode).toBe(201);
    const { resetCode } = resetCodeRes.json() as { resetCode: string };

    // Reset password using one-time code
    const applyReset = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        username: 'forgetful',
        resetCode,
        newPassword: 'brand-new-password-456',
      },
    });
    expect(applyReset.statusCode).toBe(200);

    // Replaying same one-time code fails
    const replayReset = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        username: 'forgetful',
        resetCode,
        newPassword: 'another-password-789',
      },
    });
    expect(replayReset.statusCode).toBe(400);

    // Prior refresh token was revoked
    const oldSession = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(oldSession.statusCode).toBe(401);

    // Prior access token is also rejected after password reset
    const staleAccess = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(staleAccess.statusCode).toBe(401);

    // Login works with new password only
    const loginNew = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'forgetful', password: 'brand-new-password-456' },
    });
    expect(loginNew.statusCode).toBe(200);
  });

  it('consumes a password reset token atomically so concurrent resets cannot both succeed', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'racy_reset',
      displayName: 'Racy Reset',
      password: 'initial-password-123',
    });

    const resetCodeRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${user.userId}/reset-code`,
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
    });
    expect(resetCodeRes.statusCode).toBe(201);
    const { resetCode } = resetCodeRes.json() as { resetCode: string };

    const [resA, resB] = await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/reset-password',
        payload: {
          username: 'racy_reset',
          resetCode,
          newPassword: 'winner-password-AAA',
        },
      }),
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/reset-password',
        payload: {
          username: 'racy_reset',
          resetCode,
          newPassword: 'loser-password-BBB',
        },
      }),
    ]);

    const statuses = [resA.statusCode, resB.statusCode].sort();
    expect(statuses).toEqual([200, 400]);

    const loser = resA.statusCode === 400 ? resA : resB;
    expect(loser.json().error).toBe('INVALID_RESET_CODE');

    const winningPassword = resA.statusCode === 200 ? 'winner-password-AAA' : 'loser-password-BBB';
    const losingPassword = resA.statusCode === 200 ? 'loser-password-BBB' : 'winner-password-AAA';

    const loginWin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'racy_reset', password: winningPassword },
    });
    expect(loginWin.statusCode).toBe(200);

    const loginLose = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'racy_reset', password: losingPassword },
    });
    expect(loginLose.statusCode).toBe(401);
  });

  it('provides One-Tap JSON Export and immediate hard cascade Delete Account', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'privacy_fan',
      displayName: 'Privacy Fan',
      password: 'delete-me-secret-1',
    });

    // Sync two days of activity and create a challenge
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [
          { date: '2026-12-24', steps: 9_100, distance_meters: 6_800 },
          { date: '2026-12-25', steps: 10_500, distance_meters: 7_900 },
        ],
      },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        title: 'Holiday Steps',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-20',
        endDate: '2026-12-30',
      },
    });

    // Export My Data (JSON)
    const exportRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me/export',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-disposition']).toContain(
      'attachment; filename="stride-export-privacy_fan.json"',
    );
    const exported = exportRes.json() as {
      account: Record<string, unknown>;
      memberships: unknown[];
      dailyActivity: Array<Record<string, unknown>>;
    };
    expect(exported.account.username).toBe('privacy_fan');
    expect(exported.account.passwordHash).toBeUndefined();
    expect(exported.memberships).toHaveLength(1);
    expect(exported.dailyActivity).toHaveLength(2);
    // Strict 7-column verification on exported activity rows
    expect(Object.keys(exported.dailyActivity[0]!).sort()).toEqual([
      'activity_date',
      'distance_meters',
      'id',
      'source',
      'steps',
      'synced_at',
      'user_id',
    ]);

    // Wrong password refuses deletion
    const badDelete = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { password: 'wrong-password' },
    });
    expect(badDelete.statusCode).toBe(401);

    // Correct password immediately cascade-deletes everything (zero soft deletes)
    const goodDelete = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { password: 'delete-me-secret-1' },
    });
    expect(goodDelete.statusCode).toBe(200);

    expect(ctx.store.users.has(user.userId)).toBe(false);
    expect([...ctx.store.activities.values()].filter((a) => a.user_id === user.userId)).toEqual([]);
    expect([...ctx.store.memberships.values()].filter((m) => m.userId === user.userId)).toEqual([]);
    expect(
      [...ctx.store.refreshTokens.values()].filter((r) => r.userId === user.userId),
    ).toEqual([]);

    // Admin directory never leaks health metrics and no longer includes deleted user
    const dirRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
    });
    expect(dirRes.statusCode).toBe(200);
    const dirUsers = dirRes.json().users as Array<Record<string, unknown>>;
    expect(dirUsers.some((u) => u.username === 'privacy_fan')).toBe(false);
    expect(dirUsers[0]!.steps).toBeUndefined();
  });
});
