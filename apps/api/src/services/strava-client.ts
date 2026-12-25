import {
  MAX_DAILY_DISTANCE_METERS,
  STRAVA_ALLOWED_SPORT_TYPES,
  SYNC_BACKFILL_DAYS,
  formatUtcCalendarDate,
  validateActivityDateWindow,
  type DailyActivityEntry,
} from '@stride/shared';

const ALLOWED_SPORTS = new Set<string>(STRAVA_ALLOWED_SPORT_TYPES);

/**
 * Minimal subset of a Strava v3 activity payload inspected strictly in memory.
 * All other fields (GPS polylines, coordinates, heart rate, elevation, cadence,
 * gear, activity title, description) are NEVER accessed, logged, or stored.
 */
export interface StravaRawActivityLike {
  readonly manual?: boolean;
  readonly sport_type?: string;
  readonly type?: string;
  readonly start_date_local?: string;
  readonly distance?: number;
}

export interface StravaTokenExchangeResult {
  athleteId: number;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scope: string;
}

export class StravaUpstreamError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, context: string) {
    // Intentionally omits raw upstream response bodies so Strava payloads never leak into logs.
    super(`Strava API request failed during ${context} (HTTP ${statusCode})`);
    this.name = 'StravaUpstreamError';
    this.statusCode = statusCode;
  }
}

/**
 * Pure, zero-PII in-memory extractor for Strava v3 activities:
 * - Filters strictly to non-manual foot-powered activities (`Walk`, `Run`, `TrailRun`, `Hike`, `VirtualRun`).
 * - Extracts ONLY `start_date_local` (local `YYYY-MM-DD`) and `distance` (meters).
 * - Sums daily distances per calendar date, clamps to `[0, MAX_DAILY_DISTANCE_METERS]`,
 *   and validates dates against the allowed server window.
 * - Immediately drops all raw activity objects so GPS polylines, heart rate, and titles
 *   never leave transient function scope.
 */
export function extractStravaDailyDistances(
  rawActivities: readonly StravaRawActivityLike[],
  options: {
    serverTodayUtc?: string;
    retentionDays?: number;
    maxEntries?: number;
  } = {},
): DailyActivityEntry[] {
  const serverTodayUtc = options.serverTodayUtc ?? formatUtcCalendarDate(new Date());
  const retentionDays = options.retentionDays ?? 180;
  const maxEntries = options.maxEntries ?? SYNC_BACKFILL_DAYS;

  const metersByDate = new Map<string, number>();

  for (const activity of rawActivities) {
    if (!activity || activity.manual === true) continue;

    const sport = activity.sport_type ?? activity.type ?? '';
    if (!ALLOWED_SPORTS.has(sport)) continue;

    if (typeof activity.start_date_local !== 'string' || activity.start_date_local.length < 10) {
      continue;
    }
    const localDate = activity.start_date_local.slice(0, 10);
    const dateCheck = validateActivityDateWindow(localDate, serverTodayUtc, retentionDays);
    if (!dateCheck.valid) continue;

    const rawMeters = typeof activity.distance === 'number' && Number.isFinite(activity.distance)
      ? Math.max(0, Math.round(activity.distance))
      : 0;
    if (rawMeters <= 0) continue;

    const current = metersByDate.get(localDate) ?? 0;
    metersByDate.set(localDate, Math.min(MAX_DAILY_DISTANCE_METERS, current + rawMeters));
  }

  // Return newest dates first, capped at maxEntries (14 days)
  return [...metersByDate.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, maxEntries)
    .map(([date, distanceMeters]) => ({
      date,
      steps: 0, // Strava does not expose daily step counts
      distance_meters: distanceMeters,
    }));
}

export interface StravaClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface StravaHttpClient {
  buildAuthorizeUrl(state: string): string;
  exchangeAuthorizationCode(code: string): Promise<StravaTokenExchangeResult>;
  refreshAccessToken(refreshToken: string): Promise<Omit<StravaTokenExchangeResult, 'athleteId' | 'scope'>>;
  fetchRecentDailyDistances(
    accessToken: string,
    afterEpochSeconds: number,
    options?: { serverTodayUtc?: string; retentionDays?: number },
  ): Promise<DailyActivityEntry[]>;
  deauthorize(accessToken: string): Promise<void>;
}

/**
 * Dedicated zero-logging Strava OAuth v3 client.
 * Response bodies are parsed strictly in memory and never emitted to logs or error strings.
 */
export class StravaApiClient implements StravaHttpClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: StravaClientConfig,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  buildAuthorizeUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'activity:read',
      state,
    });
    return `https://www.strava.com/oauth/authorize?${params.toString()}`;
  }

  async exchangeAuthorizationCode(code: string): Promise<StravaTokenExchangeResult> {
    const res = await this.fetchImpl('https://www.strava.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code,
        grant_type: 'authorization_code',
      }),
    });

    if (!res.ok) {
      throw new StravaUpstreamError(res.status, 'oauth_token_exchange');
    }

    // Extract ONLY athlete.id + OAuth token fields; discard all athlete profile metadata immediately.
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: number;
      athlete?: { id?: number };
    };

    if (
      typeof data.access_token !== 'string' ||
      typeof data.refresh_token !== 'string' ||
      typeof data.expires_at !== 'number' ||
      typeof data.athlete?.id !== 'number'
    ) {
      throw new StravaUpstreamError(502, 'oauth_token_parse');
    }

    return {
      athleteId: data.athlete.id,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: new Date(data.expires_at * 1000),
      scope: 'activity:read',
    };
  }

  async refreshAccessToken(
    refreshToken: string,
  ): Promise<Omit<StravaTokenExchangeResult, 'athleteId' | 'scope'>> {
    const res = await this.fetchImpl('https://www.strava.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    if (!res.ok) {
      throw new StravaUpstreamError(res.status, 'oauth_token_refresh');
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: number;
    };

    if (
      typeof data.access_token !== 'string' ||
      typeof data.refresh_token !== 'string' ||
      typeof data.expires_at !== 'number'
    ) {
      throw new StravaUpstreamError(502, 'oauth_refresh_parse');
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: new Date(data.expires_at * 1000),
    };
  }

  async fetchRecentDailyDistances(
    accessToken: string,
    afterEpochSeconds: number,
    options: { serverTodayUtc?: string; retentionDays?: number } = {},
  ): Promise<DailyActivityEntry[]> {
    const url = new URL('https://www.strava.com/api/v3/athlete/activities');
    url.searchParams.set('after', String(Math.floor(afterEpochSeconds)));
    url.searchParams.set('per_page', '200');

    const res = await this.fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new StravaUpstreamError(res.status, 'athlete_activities_fetch');
    }

    const rawList = (await res.json()) as unknown;
    if (!Array.isArray(rawList)) {
      return [];
    }

    // Extract ONLY `{ date, steps: 0, distance_meters }` and let `rawList` be GC'd immediately.
    return extractStravaDailyDistances(rawList as StravaRawActivityLike[], options);
  }

  async deauthorize(accessToken: string): Promise<void> {
    try {
      await this.fetchImpl('https://www.strava.com/oauth/deauthorize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });
    } catch {
      // Best-effort revocation; local deletion always proceeds.
    }
  }
}
