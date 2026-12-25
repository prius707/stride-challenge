import { afterEach, describe, expect, it } from 'vitest';
import {
  extractGarminDailyTotals,
  extractGoogleHealthDailyTotals,
  extractOuraDailyTotals,
  extractPolarDailyTotals,
  extractWithingsDailyTotals,
  type CloudProviderRegistry,
} from '../src/services/cloud-providers.js';
import { createTestApp, type TestAppContext } from './helpers/test-app.js';

describe('Zero-PII Cloud Provider Daily Extractors', () => {
  const opts = { serverTodayUtc: '2026-12-25', retentionDays: 180 };

  it('extracts Google Health API v4 dailyRollUp steps and converts millimeters -> meters', () => {
    const entries = extractGoogleHealthDailyTotals(
      [
        {
          civilStartTime: { date: { year: 2026, month: 12, day: 24 } },
          steps: { countSum: '10432' },
        },
      ],
      [
        {
          civilStartTime: { date: { year: 2026, month: 12, day: 24 } },
          distance: { millimetersSum: '7850400' },
        },
      ],
      opts,
    );

    expect(entries).toEqual([{ date: '2026-12-24', steps: 10_432, distance_meters: 7_850 }]);
    expect(Object.keys(entries[0]!).sort()).toEqual(['date', 'distance_meters', 'steps']);
  });

  it('extracts Garmin, Withings, Oura, and Polar daily totals while dropping all extra health fields', () => {
    expect(
      extractGarminDailyTotals(
        [
          {
            calendarDate: '2026-12-24',
            totalSteps: 11_200,
            totalDistance: 8_420.6,
            ...({ stepGoal: 10_000, stressLevel: 35 } as Record<string, unknown>),
          },
        ],
        opts,
      ),
    ).toEqual([{ date: '2026-12-24', steps: 11_200, distance_meters: 8_421 }]);

    expect(
      extractWithingsDailyTotals(
        [
          {
            date: '2026-12-24',
            steps: 7_650,
            distance: 5_812.3,
            ...({ hr_average: 68, calories: 2100 } as Record<string, unknown>),
          },
        ],
        opts,
      ),
    ).toEqual([{ date: '2026-12-24', steps: 7_650, distance_meters: 5_812 }]);

    expect(
      extractOuraDailyTotals(
        [
          {
            day: '2026-12-24',
            steps: 9_120,
            equivalent_walking_distance: 7_150,
            ...({ active_calories: 510, score: 88 } as Record<string, unknown>),
          },
        ],
        opts,
      ),
    ).toEqual([{ date: '2026-12-24', steps: 9_120, distance_meters: 7_150 }]);

    expect(
      extractPolarDailyTotals(
        [
          {
            start_time: '2026-12-24T00:00:00',
            steps: 14_308,
            distance_from_steps: 10_955.4,
            ...({ calories: 2376, active_calories: 1013 } as Record<string, unknown>),
          },
        ],
        opts,
      ),
    ).toEqual([{ date: '2026-12-24', steps: 14_308, distance_meters: 10_955 }]);
  });
});

describe('Unified Cloud Integrations HTTP Routes & Multi-Device Anti-Double-Counting', () => {
  let ctx: TestAppContext;

  afterEach(async () => {
    if (ctx) await ctx.app.close();
  });

  it('connects Google Health OAuth2 + Garmin Personal API Key, prevents double-counting across devices, and revokes on delete', async () => {
    const revokedTokens: string[] = [];
    let googleRefreshed = 0;

    const fakeRegistry: CloudProviderRegistry = {
      oauth: {
        google_health: {
          provider: 'google_health',
          buildAuthorizeUrl: (state) =>
            `https://accounts.google.com/o/oauth2/v2/auth?scope=googlehealth.activity_and_fitness.readonly&state=${encodeURIComponent(state)}`,
          exchangeCode: async () => ({
            externalUserId: null,
            accessToken: 'gh-access-1',
            refreshToken: 'gh-refresh-1',
            expiresAt: new Date('2026-12-25T12:01:00Z'), // triggers auto-refresh on sync
            scope: 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
          }),
          refreshTokens: async (rt) => {
            expect(rt).toBe('gh-refresh-1');
            googleRefreshed += 1;
            return {
              accessToken: 'gh-access-2',
              refreshToken: 'gh-refresh-2',
              expiresAt: new Date('2026-12-25T15:00:00Z'),
            };
          },
          fetchDailyTotals: async (token) => {
            expect(token).toBe('gh-access-2');
            return [
              { date: '2026-12-24', steps: 8_500, distance_meters: 6_400 },
              { date: '2026-12-23', steps: 9_200, distance_meters: 7_000 },
            ];
          },
          revoke: async (token) => {
            revokedTokens.push(token);
          },
        },
      },
      garmin: {
        exchangePersonalApiKey: async (apiKey) => {
          expect(apiKey).toBe('garmin-personal-key-1234567890');
          return {
            accessToken: 'garmin-bearer-24h',
            expiresAt: new Date('2026-12-26T12:00:00Z'),
          };
        },
        fetchDailyTotals: async (token) => {
          expect(token).toBe('garmin-bearer-24h');
          return [
            // Higher than Google Health on Dec 24 (11,000 > 8,500)
            { date: '2026-12-24', steps: 11_000, distance_meters: 8_300 },
            // Lower than Google Health on Dec 23 (4,000 < 9,200) -> MUST NOT downgrade or sum!
            { date: '2026-12-23', steps: 4_000, distance_meters: 3_000 },
          ];
        },
      },
    };

    ctx = await createTestApp(
      {
        API_PUBLIC_URL: 'https://sc-api.prius.observer',
        WEB_POST_CONNECT_URL: 'https://sc.prius.observer/#/settings',
      },
      new Date('2026-12-25T12:00:00Z'),
      null,
      fakeRegistry,
    );

    const user = await ctx.createInviteAndSignup({
      username: 'multi_device',
      displayName: 'Multi Device',
      password: 'multi-device-pass-1',
    });

    // 1. Catalog lists all 8 integrations with accurate enabled flags
    const catalogRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(catalogRes.statusCode).toBe(200);
    const catalog = catalogRes.json().integrations as Array<{
      id: string;
      enabled: boolean;
      connected: boolean;
    }>;
    expect(catalog.map((i) => i.id)).toEqual([
      'healthkit',
      'health_connect',
      'google_health',
      'garmin',
      'withings',
      'oura',
      'polar',
      'strava',
    ]);
    expect(catalog.find((i) => i.id === 'garmin')?.enabled).toBe(true);
    expect(catalog.find((i) => i.id === 'google_health')?.enabled).toBe(true);
    expect(catalog.find((i) => i.id === 'oura')?.enabled).toBe(false);

    // 2. Connect Google Health via OAuth2
    const connectUrlRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/google_health/connect-url',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { platform: 'web' },
    });
    expect(connectUrlRes.statusCode).toBe(200);
    const state = new URL(connectUrlRes.json().authorizeUrl as string).searchParams.get('state')!;

    // Cross-provider state replay to another provider is rejected
    const wrongProviderCb = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/integrations/oura/callback?code=abc&state=${encodeURIComponent(state)}`,
    });
    expect(wrongProviderCb.statusCode).toBe(503); // oura not configured

    const cbRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/integrations/google_health/callback?code=gh-code&state=${encodeURIComponent(state)}`,
    });
    expect(cbRes.statusCode).toBe(302);
    expect(cbRes.headers.location).toBe(
      'https://sc.prius.observer/#/settings?connected=google_health',
    );

    // Tokens are AES-256-GCM encrypted at rest
    const storedGoogle = await ctx.store.getProviderConnection(user.userId, 'google_health');
    expect(storedGoogle?.accessTokenEnc?.startsWith('v1:')).toBe(true);
    expect(storedGoogle?.accessTokenEnc).not.toContain('gh-access-1');

    // Sync Google Health (auto-refreshes expiring token)
    const syncGoogle = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/google_health/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(syncGoogle.statusCode).toBe(200);
    expect(googleRefreshed).toBe(1);

    // 3. Connect Garmin Personal API Key & sync
    const garminConnect = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/connect-key',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { apiKey: 'garmin-personal-key-1234567890' },
    });
    expect(garminConnect.statusCode).toBe(200);

    const storedGarmin = await ctx.store.getProviderConnection(user.userId, 'garmin');
    expect(storedGarmin?.apiKeyEnc?.startsWith('v1:')).toBe(true);
    expect(storedGarmin?.apiKeyEnc).not.toContain('garmin-personal-key');

    const syncGarmin = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(syncGarmin.statusCode).toBe(200);

    // 4. Verify Stridekick-style multi-device anti-double-counting (NEVER sums!):
    //    - Dec 24: Garmin (11,000) > Google Health (8,500) -> 11,000 from garmin (NOT 19,500!)
    //    - Dec 23: Google Health (9,200) > Garmin (4,000) -> 9,200 stays google_health (NOT 13,200!)
    const rows = await ctx.store.listUserActivity(user.userId);
    expect(rows.find((r) => r.activity_date === '2026-12-24')).toMatchObject({
      source: 'garmin',
      steps: 11_000,
      distance_meters: 8_300,
    });
    expect(rows.find((r) => r.activity_date === '2026-12-23')).toMatchObject({
      source: 'google_health',
      steps: 9_200,
      distance_meters: 7_000,
    });

    // 5. Client device endpoint rejects cloud-only sources
    const spoofAttempt = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/activity/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        source: 'garmin',
        entries: [{ date: '2026-12-25', steps: 9_000, distance_meters: 6_500 }],
      },
    });
    expect(spoofAttempt.statusCode).toBe(400);
    expect(spoofAttempt.json().error).toBe('INVALID_CLIENT_SOURCE');

    // 6. Export lists connected provider names (never tokens) & account deletion revokes + cascades
    const exportRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me/export',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(exportRes.statusCode).toBe(200);
    const exported = exportRes.json() as {
      connectedProviders: Array<{ provider: string }>;
    };
    expect(exported.connectedProviders.map((p) => p.provider).sort()).toEqual([
      'garmin',
      'google_health',
    ]);

    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { password: 'multi-device-pass-1' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(revokedTokens).toEqual(['gh-access-2']);
    expect(await ctx.store.listProviderConnections(user.userId)).toEqual([]);
  });

  it('uses client localDate for cloud sync backfill window while preserving UTC fallback', async () => {
    const observedRanges: Array<{ startDate: string; endDate: string; serverTodayUtc: string }> = [];

    const fakeRegistry: CloudProviderRegistry = {
      oauth: {},
      garmin: {
        exchangePersonalApiKey: async () => ({
          accessToken: 'garmin-local-date-token',
          expiresAt: new Date('2026-12-26T12:00:00Z'),
        }),
        fetchDailyTotals: async (_token, range) => {
          observedRanges.push({
            startDate: range.startDate,
            endDate: range.endDate,
            serverTodayUtc: range.serverTodayUtc,
          });
          return [{ date: range.endDate, steps: 6_500, distance_meters: 4_800 }];
        },
      },
    };

    // Server UTC time is 2026-12-25 12:00 UTC
    ctx = await createTestApp({}, new Date('2026-12-25T12:00:00Z'), null, fakeRegistry);
    const user = await ctx.createInviteAndSignup({
      username: 'tz_syncer',
      displayName: 'Timezone Syncer',
    });

    const connectRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/connect-key',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { apiKey: 'garmin-personal-key-tz-123456' },
    });
    expect(connectRes.statusCode).toBe(200);

    // 1. Existing client omitting localDate falls back to UTC today (2026-12-25)
    const utcRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(utcRes.statusCode).toBe(200);

    // 2. UTC+14 client sends localDate 2026-12-26 in JSON body
    const plus14Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { localDate: '2026-12-26' },
    });
    expect(plus14Res.statusCode).toBe(200);

    // 3. UTC-12 client sends localDate 2026-12-24 via query string
    const minus12Res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync?localDate=2026-12-24',
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(minus12Res.statusCode).toBe(200);

    expect(observedRanges).toEqual([
      { startDate: '2026-12-12', endDate: '2026-12-25', serverTodayUtc: '2026-12-25' },
      { startDate: '2026-12-13', endDate: '2026-12-26', serverTodayUtc: '2026-12-25' },
      { startDate: '2026-12-11', endDate: '2026-12-24', serverTodayUtc: '2026-12-25' },
    ]);

    // 4. Future localDate beyond +1 day timezone buffer is rejected with 400
    const futureRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { localDate: '2026-12-28' },
    });
    expect(futureRes.statusCode).toBe(400);
    expect(futureRes.json().error).toBe('INVALID_LOCAL_DATE');

    // 5. Malformed localDate is rejected with 400
    const badFormatRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/garmin/sync',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: { localDate: 'not-a-date' },
    });
    expect(badFormatRes.statusCode).toBe(400);
  });
});
