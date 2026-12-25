import { afterEach, describe, expect, it } from 'vitest';
import {
  StravaApiClient,
  extractStravaDailyDistances,
  type StravaHttpClient,
} from '../src/services/strava-client.js';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Strava zero-PII in-memory distance extractor', () => {
  it('extracts ONLY start_date_local + distance for non-manual foot activities and discards all GPS/HR/title metadata', () => {
    const rawPayload = [
      {
        id: 1,
        name: 'Secret Home Neighborhood Loop',
        sport_type: 'Run',
        manual: false,
        start_date_local: '2026-12-24T07:30:00Z',
        distance: 5234.6,
        average_heartrate: 154,
        start_latlng: [37.7749, -122.4194],
        map: { summary_polyline: 'encoded_gps_route_must_never_be_stored' },
      },
      {
        id: 2,
        name: 'Evening Dog Walk',
        sport_type: 'Walk',
        manual: false,
        start_date_local: '2026-12-24T19:15:00Z',
        distance: 2100.2,
        average_heartrate: 108,
      },
      {
        id: 3,
        name: 'Road Bike Commute (MUST BE IGNORED)',
        sport_type: 'Ride',
        manual: false,
        start_date_local: '2026-12-24T12:00:00Z',
        distance: 28000,
      },
      {
        id: 4,
        name: 'Manual Cheat Run (MUST BE IGNORED)',
        sport_type: 'Run',
        manual: true,
        start_date_local: '2026-12-25T08:00:00Z',
        distance: 42000,
      },
      {
        id: 5,
        name: 'Mountain Trail Hike',
        sport_type: 'Hike',
        manual: false,
        start_date_local: '2026-12-23T09:00:00Z',
        distance: 8400,
      },
      {
        id: 6,
        name: 'Ancient Run (> 180 days ago — MUST BE IGNORED)',
        sport_type: 'Run',
        manual: false,
        start_date_local: '2025-01-01T08:00:00Z',
        distance: 10000,
      },
    ];

    const entries = extractStravaDailyDistances(rawPayload, {
      serverTodayUtc: '2026-12-25',
      retentionDays: 180,
    });

    expect(entries).toEqual([
      { date: '2026-12-24', steps: 0, distance_meters: 7335 }, // 5235 + 2100
      { date: '2026-12-23', steps: 0, distance_meters: 8400 },
    ]);

    // Verify zero extra keys leaked onto extracted objects
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['date', 'distance_meters', 'steps']);
    }
  });

  it('never leaks upstream Strava error response bodies in thrown error messages', async () => {
    const client = new StravaApiClient(
      {
        clientId: '123',
        clientSecret: 'sec',
        redirectUri: 'https://api.example.com/api/v1/strava/callback',
      },
      async () =>
        new Response(JSON.stringify({ message: 'Sensitive upstream payload', gps: [1, 2] }), {
          status: 500,
        }),
    );

    await expect(client.fetchRecentDailyDistances('tok', 1700000000)).rejects.toThrow(
      'Strava API request failed during athlete_activities_fetch (HTTP 500)',
    );
    await expect(client.fetchRecentDailyDistances('tok', 1700000000)).rejects.not.toThrow(
      'Sensitive upstream payload',
    );
  });
});

describe('Strava OAuth v3 routes, encrypted tokens, double-count prevention & deauthorization', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('encrypts tokens at rest, prevents double-counting with HealthKit, refreshes expired tokens, rate-limits sync, and deauthorizes on account deletion', async () => {
    const deauthorizedTokens: string[] = [];
    let refreshCount = 0;

    const fakeStrava: StravaHttpClient = {
      buildAuthorizeUrl: (state) =>
        `https://www.strava.com/oauth/authorize?client_id=999&scope=activity:read&state=${encodeURIComponent(state)}`,
      exchangeAuthorizationCode: async () => ({
        athleteId: 777001,
        accessToken: 'strava-plain-access-1',
        refreshToken: 'strava-plain-refresh-1',
        // Expires 1 minute from now so first sync triggers automatic refresh!
        expiresAt: new Date('2026-12-25T12:01:00Z'),
        scope: 'activity:read',
      }),
      refreshAccessToken: async (refreshToken) => {
        expect(refreshToken).toBe('strava-plain-refresh-1');
        refreshCount += 1;
        return {
          accessToken: 'strava-plain-access-2',
          refreshToken: 'strava-plain-refresh-2',
          expiresAt: new Date('2026-12-25T18:00:00Z'),
        };
      },
      fetchRecentDailyDistances: async (accessToken) => {
        expect(accessToken).toBe('strava-plain-access-2');
        return [
          { date: '2026-12-24', steps: 0, distance_meters: 9_500 },
          { date: '2026-12-23', steps: 0, distance_meters: 6_200 },
        ];
      },
      deauthorize: async (accessToken) => {
        deauthorizedTokens.push(accessToken);
      },
    };

    ctx = await createTestApp(
      {
        STRAVA_CLIENT_ID: '999',
        STRAVA_CLIENT_SECRET: 'strava-secret',
        STRAVA_REDIRECT_URI: 'https://api.example.com/api/v1/strava/callback',
        STRAVA_POST_CONNECT_URL: 'https://prius707.github.io/stride/#/settings',
        RATE_LIMIT_STRAVA_SYNC_MAX: '2',
      },
      new Date('2026-12-25T12:00:00Z'),
      fakeStrava,
    );

    const user = await ctx.createInviteAndSignup({
      username: 'strava_runner',
      displayName: 'Strava Runner',
      password: 'strava-password-123',
    });

    // 1. User already synced HealthKit on Dec 24 (8,000 steps, 5,800 m)
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'healthkit',
        entries: [{ date: '2026-12-24', steps: 8_000, distance_meters: 5_800 }],
      },
    });

    // 2. Get OAuth connect URL (signed state) & complete callback
    const connectRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/strava/connect-url',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { platform: 'web' },
    });
    expect(connectRes.statusCode).toBe(200);
    const authorizeUrl = new URL((connectRes.json() as { authorizeUrl: string }).authorizeUrl);
    const state = authorizeUrl.searchParams.get('state')!;
    expect(authorizeUrl.searchParams.get('scope')).toBe('activity:read');

    // Forged state is rejected
    const forgedCallback = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/strava/callback?code=abc&state=forged-state',
    });
    expect(forgedCallback.statusCode).toBe(400);

    // Valid callback encrypts tokens and redirects cleanly to web settings
    const callbackRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/strava/callback?code=oauth-code-123&state=${encodeURIComponent(state)}`,
    });
    expect(callbackRes.statusCode).toBe(302);
    expect(callbackRes.headers.location).toBe(
      'https://prius707.github.io/stride/#/settings?strava=connected',
    );

    // Stored tokens MUST be AES-256-GCM encrypted (never plaintext)
    const storedConn = await ctx.store.getStravaConnection(user.userId);
    expect(storedConn).not.toBeNull();
    expect(storedConn!.accessTokenEnc.startsWith('v1:')).toBe(true);
    expect(storedConn!.accessTokenEnc).not.toContain('strava-plain-access-1');
    expect(storedConn!.refreshTokenEnc).not.toContain('strava-plain-refresh-1');

    // Status response never leaks tokens or athlete ID
    const statusRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/strava/status',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toEqual({
      enabled: true,
      connected: true,
      lastSyncedAt: null,
      allowDistanceFallback: false,
    });

    // 3. First Strava sync (strict default: allowDistanceFallback = false):
    //    - Automatically refreshes soon-to-expire token (refreshCount -> 1)
    //    - Inserts Dec 23 (no HealthKit row yet)
    //    - Skips Dec 24 (HealthKit exists -> zero double-counting!)
    const sync1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/strava/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(sync1.statusCode).toBe(200);
    expect(refreshCount).toBe(1);
    expect(sync1.json()).toMatchObject({
      syncedCount: 1,
      totalExtractedDays: 2,
      acceptedDates: ['2026-12-23'],
      skippedDates: ['2026-12-24'],
    });

    let rows = await ctx.store.listUserActivity(user.userId);
    expect(rows.find((r) => r.activity_date === '2026-12-24')).toMatchObject({
      source: 'healthkit',
      steps: 8_000,
      distance_meters: 5_800,
    });
    expect(rows.find((r) => r.activity_date === '2026-12-23')).toMatchObject({
      source: 'strava',
      steps: 0,
      distance_meters: 6_200,
    });

    // 4. Enable optional fallback (`allowDistanceFallback = true`) and sync again:
    //    - Takes GREATEST(5800, 9500) = 9500 on Dec 24 (NEVER sums to 15300)
    //    - Keeps HealthKit steps (8,000) and source ('healthkit') intact
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/strava/settings',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { allowDistanceFallback: true },
    });
    expect(patchRes.statusCode).toBe(200);

    const sync2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/strava/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(sync2.statusCode).toBe(200);
    rows = await ctx.store.listUserActivity(user.userId);
    expect(rows.find((r) => r.activity_date === '2026-12-24')).toMatchObject({
      source: 'healthkit',
      steps: 8_000,
      distance_meters: 9_500,
    });

    // 5. Third sync immediately hits Strava rate limit (max 2)
    const sync3 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/strava/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(sync3.statusCode).toBe(429);
    expect(sync3.json().error).toBe('RATE_LIMIT_EXCEEDED');

    // 6. Account deletion triggers best-effort Strava deauthorize and cascades strava_connections
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { password: 'strava-password-123' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(deauthorizedTokens).toEqual(['strava-plain-access-2']);
    expect(await ctx.store.getStravaConnection(user.userId)).toBeNull();
  });
});
