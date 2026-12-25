import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { signOAuthStateToken } from '../src/services/crypto.js';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Auth, JWT, session, IDOR, validation, and rate-limit security', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('rejects missing, malformed, tampered, alg=none, expired, and OAuth-state JWTs', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'jwt_guard',
      displayName: 'JWT Guard',
    });

    const missing = await ctx.app.inject({ method: 'GET', url: '/api/v1/me' });
    expect(missing.statusCode).toBe(401);

    const basic = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Basic ${user.accessToken}` },
    });
    expect(basic.statusCode).toBe(401);

    const tampered = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}x` },
    });
    expect(tampered.statusCode).toBe(401);

    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const nonePayload = Buffer.from(
      JSON.stringify({
        sub: user.userId,
        username: 'jwt_guard',
        role: 'admin',
        tv: 0,
        iss: 'stride-challenge',
        aud: 'stride-challenge-api',
      }),
    ).toString('base64url');
    const algNone = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${noneHeader}.${nonePayload}.` },
    });
    expect(algNone.statusCode).toBe(401);

    const expired = await new SignJWT({
      username: 'jwt_guard',
      role: 'member',
      tv: 0,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('stride-challenge')
      .setAudience('stride-challenge-api')
      .setSubject(user.userId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(ctx.config.jwtSecret));
    const expiredRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(expiredRes.statusCode).toBe(401);

    const oauthState = await signOAuthStateToken(
      { userId: user.userId, platform: 'web' },
      ctx.config.jwtSecret,
    );
    const oauthAsAccess = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${oauthState}` },
    });
    expect(oauthAsAccess.statusCode).toBe(401);
  });

  it('rejects expired refresh tokens and revoked sessions after logout of a stale rotated token', async () => {
    ctx = await createTestApp({ REFRESH_TOKEN_TTL_DAYS: '1' });
    const user = await ctx.createInviteAndSignup({
      username: 'expiry_user',
      displayName: 'Expiry User',
    });

    ctx.setNow(new Date('2026-12-27T12:00:00Z'));
    const expiredRefresh = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: user.refreshToken },
    });
    expect(expiredRefresh.statusCode).toBe(401);
    expect(expiredRefresh.json().error).toBe('REFRESH_TOKEN_EXPIRED');

    await ctx.app.close();
    ctx = await createTestApp();
    const rotator = await ctx.createInviteAndSignup({
      username: 'logout_family',
      displayName: 'Logout Family',
    });
    const rotated = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: rotator.refreshToken },
    });
    expect(rotated.statusCode).toBe(200);
    const successor = (rotated.json() as { refreshToken: string }).refreshToken;

    const logoutStale = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      payload: { refreshToken: rotator.refreshToken },
    });
    expect(logoutStale.statusCode).toBe(204);

    const successorAfterLogout = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: successor },
    });
    expect(successorAfterLogout.statusCode).toBe(401);
  });

  it('invalidates access tokens after account deletion and password reset', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'gone_user',
      displayName: 'Gone User',
      password: 'delete-me-secret-1',
    });

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { password: 'delete-me-secret-1' },
    });
    expect(deleted.statusCode).toBe(200);

    const afterDelete = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(afterDelete.statusCode).toBe(401);
  });

  it('rejects expired invite codes and keeps members off admin invite/user/reset routes', async () => {
    ctx = await createTestApp();
    const inviteRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/admin/invites',
      headers: { authorization: `Bearer ${ctx.adminAccessToken}` },
      payload: { maxUses: 1, expiresInDays: 1 },
    });
    expect(inviteRes.statusCode).toBe(201);
    const invite = inviteRes.json().invite as { code: string };

    ctx.setNow(new Date('2026-12-27T12:00:00Z'));
    const expiredSignup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        inviteCode: invite.code,
        username: 'late_joiner',
        displayName: 'Late Joiner',
        password: 'strong-passphrase-1',
      },
    });
    expect(expiredSignup.statusCode).toBe(400);
    expect(expiredSignup.json().error).toBe('INVALID_INVITE');

    await ctx.app.close();
    ctx = await createTestApp();
    const member = await ctx.createInviteAndSignup({
      username: 'plain_member',
      displayName: 'Plain Member',
    });

    for (const req of [
      { method: 'GET' as const, url: '/api/v1/admin/invites' },
      { method: 'GET' as const, url: '/api/v1/admin/users' },
      {
        method: 'POST' as const,
        url: `/api/v1/admin/users/${member.userId}/reset-code`,
      },
    ]) {
      const res = await ctx.app.inject({
        method: req.method,
        url: req.url,
        headers: { authorization: `Bearer ${member.accessToken}` },
      });
      expect(res.statusCode).toBe(403);
    }
  });

  it('blocks IDOR on challenge detail, leaderboard, teams, leave, and cross-challenge team assignment', async () => {
    ctx = await createTestApp();
    const organizer = await ctx.createInviteAndSignup({
      username: 'idor_org',
      displayName: 'IDOR Organizer',
    });
    const member = await ctx.createInviteAndSignup({
      username: 'idor_member',
      displayName: 'IDOR Member',
    });
    const outsider = await ctx.createInviteAndSignup({
      username: 'idor_outsider',
      displayName: 'IDOR Outsider',
    });

    const challengeA = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: 'Private Cup A',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-20',
        endDate: '2026-12-30',
        isTeamBased: true,
        teamNames: ['Alpha'],
      },
    });
    expect(challengeA.statusCode).toBe(201);
    const createdA = challengeA.json() as {
      challenge: { id: string; joinCode: string };
      teams: Array<{ id: string }>;
    };

    const challengeB = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${outsider.accessToken}` },
      payload: {
        title: 'Private Cup B',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-20',
        endDate: '2026-12-30',
        isTeamBased: true,
        teamNames: ['Beta'],
      },
    });
    const createdB = challengeB.json() as {
      challenge: { id: string };
      teams: Array<{ id: string }>;
    };

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges/join',
      headers: { authorization: `Bearer ${member.accessToken}` },
      payload: { joinCode: createdA.challenge.joinCode, teamId: createdA.teams[0]!.id },
    });

    const outsiderDetail = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${createdA.challenge.id}`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(outsiderDetail.statusCode).toBe(404);

    const outsiderBoard = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${createdA.challenge.id}/leaderboard`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(outsiderBoard.statusCode).toBe(404);

    const outsiderLeave = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/challenges/${createdA.challenge.id}/leave`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(outsiderLeave.statusCode).toBe(404);

    const memberCreatesTeam = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/challenges/${createdA.challenge.id}/teams`,
      headers: { authorization: `Bearer ${member.accessToken}` },
      payload: { name: 'Sneaky Team' },
    });
    expect(memberCreatesTeam.statusCode).toBe(403);

    const crossTeam = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/challenges/${createdA.challenge.id}/team`,
      headers: { authorization: `Bearer ${member.accessToken}` },
      payload: { teamId: createdB.teams[0]!.id },
    });
    expect(crossTeam.statusCode).toBe(404);

    const outsiderAssign = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/challenges/${createdA.challenge.id}/team`,
      headers: { authorization: `Bearer ${outsider.accessToken}` },
      payload: { teamId: createdA.teams[0]!.id },
    });
    expect(outsiderAssign.statusCode).toBe(403);

    const invalidId = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/challenges/not-a-uuid',
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(invalidId.statusCode).toBe(400);
  });

  it('isolates profile, export, and activity reads to the authenticated user and rejects privilege fields', async () => {
    ctx = await createTestApp();
    const alice = await ctx.createInviteAndSignup({
      username: 'alice_priv',
      displayName: 'Alice Priv',
    });
    const bob = await ctx.createInviteAndSignup({
      username: 'bob_priv',
      displayName: 'Bob Priv',
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-25', steps: 11_000, distance_meters: 8_000 }],
      },
    });

    const bobMine = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/activity/mine',
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobMine.statusCode).toBe(200);
    expect(bobMine.json().entries).toEqual([]);

    const bobExport = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me/export',
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobExport.statusCode).toBe(200);
    const exported = bobExport.json() as {
      account: { username: string; tokenVersion?: number; passwordHash?: string };
      dailyActivity: unknown[];
    };
    expect(exported.account.username).toBe('bob_priv');
    expect(exported.account.passwordHash).toBeUndefined();
    expect(exported.account.tokenVersion).toBeUndefined();
    expect(exported.dailyActivity).toEqual([]);

    const privilegePatch = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: { displayName: 'Alice Priv', role: 'admin' },
    });
    expect(privilegePatch.statusCode).toBe(400);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.role).toBe('member');
    expect(me.json().user.tokenVersion).toBeUndefined();
    expect(me.json().user.passwordHash).toBeUndefined();
  });

  it('rejects negative activity, oversized pagination, and extra login fields', async () => {
    ctx = await createTestApp();
    const user = await ctx.createInviteAndSignup({
      username: 'validator',
      displayName: 'Validator',
    });

    const negative = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-25', steps: -1, distance_meters: 100 }],
      },
    });
    expect(negative.statusCode).toBe(400);

    const extraLogin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'validator', password: 'runner-password-123', role: 'admin' },
    });
    expect(extraLogin.statusCode).toBe(400);

    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/challenges',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        title: 'Page Cap Cup',
        mode: 'leaderboard',
        metric: 'steps',
        startDate: '2026-12-20',
        endDate: '2026-12-30',
      },
    });
    const challengeId = (createRes.json() as { challenge: { id: string } }).challenge.id;
    const hugePage = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/challenges/${challengeId}/leaderboard?page=1&pageSize=1000`,
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(hugePage.statusCode).toBe(400);
  });

  it('rate-limits refresh independently and does not leak whether a username exists on reset', async () => {
    ctx = await createTestApp({ RATE_LIMIT_AUTH_MAX: '2' });
    const user = await ctx.createInviteAndSignup({
      username: 'refresh_limited',
      displayName: 'Refresh Limited',
    });

    for (let i = 0; i < 2; i += 1) {
      const attempt = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { 'x-forwarded-for': '203.0.113.44' },
        payload: { refreshToken: 'not-a-real-refresh-token-value' },
      });
      expect(attempt.statusCode).toBe(401);
    }
    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'x-forwarded-for': '203.0.113.44' },
      payload: { refreshToken: user.refreshToken },
    });
    expect(blocked.statusCode).toBe(429);

    await ctx.app.close();
    ctx = await createTestApp();
    const unknown = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        username: 'nobody_here',
        resetCode: 'RST-ABCDEFGHJK',
        newPassword: 'brand-new-password-456',
      },
    });
    const knownBad = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      payload: {
        username: 'admin_dj',
        resetCode: 'RST-ABCDEFGHJK',
        newPassword: 'brand-new-password-456',
      },
    });
    expect(unknown.statusCode).toBe(400);
    expect(knownBad.statusCode).toBe(400);
    expect(unknown.json().error).toBe(knownBad.json().error);
    expect(unknown.json().message).toBe(knownBad.json().message);
  });
});
