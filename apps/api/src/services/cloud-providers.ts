import {
  MAX_DAILY_DISTANCE_METERS,
  MAX_DAILY_STEPS,
  SYNC_BACKFILL_DAYS,
  addCalendarDays,
  formatUtcCalendarDate,
  isValidCalendarDate,
  validateActivityDateWindow,
  type CloudIntegrationProvider,
  type CloudOAuthProvider,
  type DailyActivityEntry,
} from '@stride/shared';

export class ProviderUpstreamError extends Error {
  public readonly provider: CloudIntegrationProvider;
  public readonly statusCode: number;

  constructor(provider: CloudIntegrationProvider, statusCode: number, context: string) {
    // Never include upstream response bodies in error messages so personal health data
    // or tokens never leak into logs.
    super(`Upstream ${provider} request failed during ${context} (HTTP ${statusCode})`);
    this.name = 'ProviderUpstreamError';
    this.provider = provider;
    this.statusCode = statusCode;
  }
}

export interface ProviderOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface ProviderTokenBundle {
  externalUserId: string | null;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scope: string;
}

export interface ExtractWindowOptions {
  serverTodayUtc?: string;
  retentionDays?: number;
  maxEntries?: number;
}

function clampSteps(raw: unknown): number {
  const num = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : 0;
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_DAILY_STEPS, Math.round(num));
}

function clampDistanceMeters(raw: unknown): number {
  const num = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : 0;
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_DAILY_DISTANCE_METERS, Math.round(num));
}

function finalizeDailyEntries(
  byDate: Map<string, { steps: number; distanceMeters: number }>,
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const serverTodayUtc = options.serverTodayUtc ?? formatUtcCalendarDate(new Date());
  const retentionDays = options.retentionDays ?? 180;
  const maxEntries = options.maxEntries ?? SYNC_BACKFILL_DAYS;

  const valid: DailyActivityEntry[] = [];
  for (const [date, totals] of byDate.entries()) {
    if (!isValidCalendarDate(date)) continue;
    const check = validateActivityDateWindow(date, serverTodayUtc, retentionDays);
    if (!check.valid) continue;
    if (totals.steps === 0 && totals.distanceMeters === 0) continue;

    valid.push({
      date,
      steps: Math.min(MAX_DAILY_STEPS, Math.max(0, Math.round(totals.steps))),
      distance_meters: Math.min(
        MAX_DAILY_DISTANCE_METERS,
        Math.max(0, Math.round(totals.distanceMeters)),
      ),
    });
  }

  return valid.sort((a, b) => b.date.localeCompare(a.date)).slice(0, maxEntries);
}

// ============================================================================
// 1. Google Health API v4 (covers Google Health, Fitbit & Pixel Watch)
// ============================================================================

export interface GoogleHealthRollupPoint {
  readonly civilStartTime?: {
    readonly date?: { readonly year?: number; readonly month?: number; readonly day?: number };
  };
  readonly steps?: { readonly countSum?: string | number };
  readonly distance?: { readonly millimetersSum?: string | number };
}

function formatGoogleCivilDate(
  d?: { readonly year?: number; readonly month?: number; readonly day?: number },
): string | null {
  if (!d || !d.year || !d.month || !d.day) return null;
  const y = String(d.year).padStart(4, '0');
  const m = String(d.month).padStart(2, '0');
  const day = String(d.day).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function extractGoogleHealthDailyTotals(
  stepRollups: readonly GoogleHealthRollupPoint[],
  distanceRollups: readonly GoogleHealthRollupPoint[],
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const byDate = new Map<string, { steps: number; distanceMeters: number }>();

  for (const point of stepRollups) {
    const date = formatGoogleCivilDate(point.civilStartTime?.date);
    if (!date) continue;
    const existing = byDate.get(date) ?? { steps: 0, distanceMeters: 0 };
    existing.steps = clampSteps(point.steps?.countSum);
    byDate.set(date, existing);
  }

  for (const point of distanceRollups) {
    const date = formatGoogleCivilDate(point.civilStartTime?.date);
    if (!date) continue;
    const existing = byDate.get(date) ?? { steps: 0, distanceMeters: 0 };
    const mm = Number(point.distance?.millimetersSum ?? 0);
    existing.distanceMeters = clampDistanceMeters(Number.isFinite(mm) ? mm / 1000 : 0);
    byDate.set(date, existing);
  }

  return finalizeDailyEntries(byDate, options);
}

function toGoogleCivilDateParts(dateStr: string) {
  const [year, month, day] = dateStr.split('-').map((n) => Number.parseInt(n, 10)) as [
    number,
    number,
    number,
  ];
  return {
    date: { year, month, day },
    time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 },
  };
}

// ============================================================================
// 2. Garmin Connect Personal API (all Garmin watches, per-user Personal API Key)
// ============================================================================

export interface GarminDailyStepsRow {
  readonly calendarDate?: string;
  readonly totalSteps?: number | null;
  readonly totalDistance?: number | null;
}

export function extractGarminDailyTotals(
  rows: readonly GarminDailyStepsRow[],
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const byDate = new Map<string, { steps: number; distanceMeters: number }>();

  for (const row of rows) {
    if (typeof row?.calendarDate !== 'string') continue;
    const date = row.calendarDate.slice(0, 10);
    byDate.set(date, {
      steps: clampSteps(row.totalSteps),
      distanceMeters: clampDistanceMeters(row.totalDistance),
    });
  }

  return finalizeDailyEntries(byDate, options);
}

// ============================================================================
// 3. Withings Public Health Data API v2 (ScanWatch, Steel HR, Pulse)
// ============================================================================

export interface WithingsActivityRow {
  readonly date?: string;
  readonly steps?: number;
  readonly distance?: number;
}

export function extractWithingsDailyTotals(
  rows: readonly WithingsActivityRow[],
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const byDate = new Map<string, { steps: number; distanceMeters: number }>();

  for (const row of rows) {
    if (typeof row?.date !== 'string') continue;
    const date = row.date.slice(0, 10);
    byDate.set(date, {
      steps: clampSteps(row.steps),
      distanceMeters: clampDistanceMeters(row.distance),
    });
  }

  return finalizeDailyEntries(byDate, options);
}

// ============================================================================
// 4. Oura Cloud API v2 (Oura Ring)
// ============================================================================

export interface OuraDailyActivityRow {
  readonly day?: string;
  readonly steps?: number;
  readonly equivalent_walking_distance?: number;
}

export function extractOuraDailyTotals(
  rows: readonly OuraDailyActivityRow[],
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const byDate = new Map<string, { steps: number; distanceMeters: number }>();

  for (const row of rows) {
    if (typeof row?.day !== 'string') continue;
    const date = row.day.slice(0, 10);
    byDate.set(date, {
      steps: clampSteps(row.steps),
      distanceMeters: clampDistanceMeters(row.equivalent_walking_distance),
    });
  }

  return finalizeDailyEntries(byDate, options);
}

// ============================================================================
// 5. Polar AccessLink v3 (Polar watches & trackers)
// ============================================================================

export interface PolarActivityRow {
  readonly start_time?: string;
  readonly steps?: number;
  readonly distance_from_steps?: number;
}

export function extractPolarDailyTotals(
  rows: readonly PolarActivityRow[],
  options: ExtractWindowOptions = {},
): DailyActivityEntry[] {
  const byDate = new Map<string, { steps: number; distanceMeters: number }>();

  for (const row of rows) {
    if (typeof row?.start_time !== 'string' || row.start_time.length < 10) continue;
    const date = row.start_time.slice(0, 10);
    byDate.set(date, {
      steps: clampSteps(row.steps),
      distanceMeters: clampDistanceMeters(row.distance_from_steps),
    });
  }

  return finalizeDailyEntries(byDate, options);
}

// ============================================================================
// Unified Zero-Logging Cloud Provider Registry Interface
// ============================================================================

export interface CloudOAuthClient {
  readonly provider: CloudOAuthProvider;
  buildAuthorizeUrl(state: string): string;
  exchangeCode(code: string, pseudonymousMemberId: string): Promise<ProviderTokenBundle>;
  refreshTokens?(refreshToken: string): Promise<Omit<ProviderTokenBundle, 'externalUserId' | 'scope'>>;
  fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]>;
  revoke?(accessToken: string, externalUserId?: string | null): Promise<void>;
}

export interface GarminPersonalClient {
  exchangePersonalApiKey(apiKey: string): Promise<{ accessToken: string; expiresAt: Date }>;
  fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]>;
}

export interface CloudProviderRegistry {
  oauth: Partial<Record<CloudOAuthProvider, CloudOAuthClient>>;
  garmin: GarminPersonalClient;
}

export class GoogleHealthApiClient implements CloudOAuthClient {
  public readonly provider = 'google_health' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: ProviderOAuthConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCode(code: string): Promise<ProviderTokenBundle> {
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri,
    });
    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('google_health', res.status, 'oauth_exchange');

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!data.access_token) {
      throw new ProviderUpstreamError('google_health', 502, 'oauth_parse');
    }

    return {
      externalUserId: null,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
      scope:
        data.scope ?? 'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
    };
  }

  async refreshTokens(refreshToken: string) {
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('google_health', res.status, 'oauth_refresh');

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) {
      throw new ProviderUpstreamError('google_health', 502, 'oauth_refresh_parse');
    }
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
    };
  }

  async fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]> {
    // Google Health dailyRollUp uses closed-open civil interval [start, end + 1 day)
    const exclusiveEnd = addCalendarDays(range.endDate, 1);
    const payload = JSON.stringify({
      range: {
        start: toGoogleCivilDateParts(range.startDate),
        end: toGoogleCivilDateParts(exclusiveEnd),
      },
      windowSizeDays: 1,
      pageSize: 30,
    });

    const headers = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    const [stepsRes, distRes] = await Promise.all([
      this.fetchImpl(
        'https://health.googleapis.com/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp',
        { method: 'POST', headers, body: payload },
      ),
      this.fetchImpl(
        'https://health.googleapis.com/v4/users/me/dataTypes/distance/dataPoints:dailyRollUp',
        { method: 'POST', headers, body: payload },
      ),
    ]);

    if (!stepsRes.ok) {
      throw new ProviderUpstreamError('google_health', stepsRes.status, 'steps_daily_rollup');
    }
    if (!distRes.ok) {
      throw new ProviderUpstreamError('google_health', distRes.status, 'distance_daily_rollup');
    }

    const [stepsBody, distBody] = (await Promise.all([stepsRes.json(), distRes.json()])) as [
      { rollupDataPoints?: GoogleHealthRollupPoint[] },
      { rollupDataPoints?: GoogleHealthRollupPoint[] },
    ];

    return extractGoogleHealthDailyTotals(
      stepsBody.rollupDataPoints ?? [],
      distBody.rollupDataPoints ?? [],
      { serverTodayUtc: range.serverTodayUtc, retentionDays: range.retentionDays },
    );
  }

  async revoke(accessToken: string): Promise<void> {
    try {
      await this.fetchImpl(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(accessToken)}`,
        { method: 'POST' },
      );
    } catch {
      // Best-effort revocation
    }
  }
}

export class GarminPersonalApiClient implements GarminPersonalClient {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  async exchangePersonalApiKey(apiKey: string): Promise<{ accessToken: string; expiresAt: Date }> {
    const res = await this.fetchImpl(
      'https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token',
      {
        method: 'POST',
        headers: {
          Authorization: `ApiKey ${apiKey}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) {
      throw new ProviderUpstreamError('garmin', res.status, 'personal_api_key_exchange');
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new ProviderUpstreamError('garmin', 502, 'personal_api_token_parse');
    }
    // Garmin Personal API bearer tokens are valid up to 24 hours
    const ttlSeconds = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 82_800;
    return {
      accessToken: data.access_token,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    };
  }

  async fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]> {
    const res = await this.fetchImpl(
      `https://connectapi.garmin.com/usersummary-service/stats/steps/daily/${range.startDate}/${range.endDate}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) {
      throw new ProviderUpstreamError('garmin', res.status, 'daily_steps_fetch');
    }

    const raw = (await res.json()) as unknown;
    return extractGarminDailyTotals(Array.isArray(raw) ? (raw as GarminDailyStepsRow[]) : [], {
      serverTodayUtc: range.serverTodayUtc,
      retentionDays: range.retentionDays,
    });
  }
}

export class WithingsApiClient implements CloudOAuthClient {
  public readonly provider = 'withings' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: ProviderOAuthConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      scope: 'user.activity',
      redirect_uri: this.config.redirectUri,
      state,
    });
    return `https://account.withings.com/oauth2_user/authorize2?${params.toString()}`;
  }

  async exchangeCode(code: string): Promise<ProviderTokenBundle> {
    const body = new URLSearchParams({
      action: 'requesttoken',
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
    });
    const res = await this.fetchImpl('https://wbsapi.withings.net/v2/oauth2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('withings', res.status, 'oauth_exchange');

    const data = (await res.json()) as {
      status?: number;
      body?: {
        userid?: string | number;
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };
    };
    if (data.status !== 0 || !data.body?.access_token) {
      throw new ProviderUpstreamError('withings', 502, 'oauth_status');
    }

    return {
      externalUserId: data.body.userid !== undefined ? String(data.body.userid) : null,
      accessToken: data.body.access_token,
      refreshToken: data.body.refresh_token ?? null,
      expiresAt: data.body.expires_in ? new Date(Date.now() + data.body.expires_in * 1000) : null,
      scope: data.body.scope ?? 'user.activity',
    };
  }

  async refreshTokens(refreshToken: string) {
    const body = new URLSearchParams({
      action: 'requesttoken',
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    const res = await this.fetchImpl('https://wbsapi.withings.net/v2/oauth2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('withings', res.status, 'oauth_refresh');

    const data = (await res.json()) as {
      status?: number;
      body?: { access_token?: string; refresh_token?: string; expires_in?: number };
    };
    if (data.status !== 0 || !data.body?.access_token) {
      throw new ProviderUpstreamError('withings', 502, 'oauth_refresh_status');
    }
    return {
      accessToken: data.body.access_token,
      refreshToken: data.body.refresh_token ?? refreshToken,
      expiresAt: data.body.expires_in ? new Date(Date.now() + data.body.expires_in * 1000) : null,
    };
  }

  async fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]> {
    const body = new URLSearchParams({
      action: 'getactivity',
      startdateymd: range.startDate,
      enddateymd: range.endDate,
      data_fields: 'steps,distance',
    });
    const res = await this.fetchImpl('https://wbsapi.withings.net/v2/measure', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('withings', res.status, 'getactivity');

    const data = (await res.json()) as {
      status?: number;
      body?: { activities?: WithingsActivityRow[] };
    };
    if (data.status !== 0) {
      throw new ProviderUpstreamError('withings', 502, 'getactivity_status');
    }

    return extractWithingsDailyTotals(data.body?.activities ?? [], {
      serverTodayUtc: range.serverTodayUtc,
      retentionDays: range.retentionDays,
    });
  }
}

export class OuraApiClient implements CloudOAuthClient {
  public readonly provider = 'oura' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: ProviderOAuthConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: 'daily',
      state,
    });
    return `https://cloud.ouraring.com/oauth/authorize?${params.toString()}`;
  }

  async exchangeCode(code: string): Promise<ProviderTokenBundle> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectUri,
    });
    const res = await this.fetchImpl('https://api.ouraring.com/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'StrideChallenge/1.0',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('oura', res.status, 'oauth_exchange');

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) throw new ProviderUpstreamError('oura', 502, 'oauth_parse');

    return {
      externalUserId: null,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
      scope: 'daily',
    };
  }

  async refreshTokens(refreshToken: string) {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
    });
    const res = await this.fetchImpl('https://api.ouraring.com/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'StrideChallenge/1.0',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('oura', res.status, 'oauth_refresh');

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) throw new ProviderUpstreamError('oura', 502, 'oauth_refresh_parse');

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
    };
  }

  async fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]> {
    const url = new URL('https://api.ouraring.com/v2/usercollection/daily_activity');
    url.searchParams.set('start_date', range.startDate);
    url.searchParams.set('end_date', range.endDate);
    url.searchParams.set('fields', 'day,steps,equivalent_walking_distance');

    const res = await this.fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': 'StrideChallenge/1.0',
      },
    });
    if (!res.ok) throw new ProviderUpstreamError('oura', res.status, 'daily_activity');

    const body = (await res.json()) as { data?: OuraDailyActivityRow[] };
    return extractOuraDailyTotals(body.data ?? [], {
      serverTodayUtc: range.serverTodayUtc,
      retentionDays: range.retentionDays,
    });
  }
}

export class PolarApiClient implements CloudOAuthClient {
  public readonly provider = 'polar' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: ProviderOAuthConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      scope: 'accesslink.read_all',
      redirect_uri: this.config.redirectUri,
      state,
    });
    return `https://flow.polar.com/oauth2/authorization?${params.toString()}`;
  }

  async exchangeCode(code: string, pseudonymousMemberId: string): Promise<ProviderTokenBundle> {
    const basicAuth = Buffer.from(
      `${this.config.clientId}:${this.config.clientSecret}`,
      'utf8',
    ).toString('base64');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
    });

    const res = await this.fetchImpl('https://polarremote.com/v2/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new ProviderUpstreamError('polar', res.status, 'oauth_exchange');

    const data = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      x_user_id?: number | string;
    };
    if (!data.access_token) throw new ProviderUpstreamError('polar', 502, 'oauth_parse');

    // Polar AccessLink requires one-time user registration (409 Conflict means already registered)
    const regRes = await this.fetchImpl('https://www.polaraccesslink.com/v3/users', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${data.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ 'member-id': pseudonymousMemberId }),
    });
    if (!regRes.ok && regRes.status !== 409) {
      throw new ProviderUpstreamError('polar', regRes.status, 'register_user');
    }

    return {
      externalUserId: data.x_user_id !== undefined ? String(data.x_user_id) : null,
      accessToken: data.access_token,
      refreshToken: null,
      expiresAt: data.expires_in ? new Date(Date.now() + data.expires_in * 1000) : null,
      scope: 'accesslink.read_all',
    };
  }

  async fetchDailyTotals(
    accessToken: string,
    range: { startDate: string; endDate: string; serverTodayUtc: string; retentionDays: number },
  ): Promise<DailyActivityEntry[]> {
    const url = new URL('https://www.polaraccesslink.com/v3/users/activities');
    url.searchParams.set('from', range.startDate);
    url.searchParams.set('to', range.endDate);

    const res = await this.fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new ProviderUpstreamError('polar', res.status, 'list_activities');

    const raw = (await res.json()) as unknown;
    return extractPolarDailyTotals(Array.isArray(raw) ? (raw as PolarActivityRow[]) : [], {
      serverTodayUtc: range.serverTodayUtc,
      retentionDays: range.retentionDays,
    });
  }

  async revoke(accessToken: string, externalUserId?: string | null): Promise<void> {
    if (!externalUserId) return;
    try {
      await this.fetchImpl(
        `https://www.polaraccesslink.com/v3/users/${encodeURIComponent(externalUserId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
    } catch {
      // Best-effort deregistration
    }
  }
}

export function buildCloudProviderRegistry(config: {
  googleHealth: ProviderOAuthConfig | null;
  withings: ProviderOAuthConfig | null;
  oura: ProviderOAuthConfig | null;
  polar: ProviderOAuthConfig | null;
}): CloudProviderRegistry {
  const oauth: Partial<Record<CloudOAuthProvider, CloudOAuthClient>> = {};
  if (config.googleHealth) oauth.google_health = new GoogleHealthApiClient(config.googleHealth);
  if (config.withings) oauth.withings = new WithingsApiClient(config.withings);
  if (config.oura) oauth.oura = new OuraApiClient(config.oura);
  if (config.polar) oauth.polar = new PolarApiClient(config.polar);

  return {
    oauth,
    garmin: new GarminPersonalApiClient(),
  };
}
