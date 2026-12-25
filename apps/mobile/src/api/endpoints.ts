import { formatLocalCalendarDate } from '@stride/shared';
import { mobileApiClient } from './client.js';
import type {
  AuthResponse,
  Challenge,
  ChallengeLeaderboardResponse,
  CloudIntegrationProvider,
  CloudOAuthProvider,
  DailyActivityRow,
  IntegrationItem,
  PublicUser,
  StravaStatusResponse,
  StravaSyncResponse,
  SyncActivityResponse,
  UserChallengeItem,
} from './types.js';

export const mobileApi = {
  login: (payload: { username: string; password: string }) =>
    mobileApiClient.request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  signup: (payload: {
    inviteCode: string;
    username: string;
    displayName: string;
    password: string;
  }) =>
    mobileApiClient.request<AuthResponse>('/api/v1/auth/signup', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  logout: (refreshToken: string) =>
    mobileApiClient.request<void>('/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      auth: false,
    }),

  getMe: () => mobileApiClient.request<{ user: PublicUser }>('/api/v1/me'),

  exportMyData: () => mobileApiClient.request<Record<string, unknown>>('/api/v1/me/export'),

  deleteMyAccount: (password: string) =>
    mobileApiClient.request<{ status: string; message: string }>('/api/v1/me', {
      method: 'DELETE',
      body: { password },
    }),

  syncActivityRawJson: (rawPayloadJson: string) =>
    mobileApiClient.request<SyncActivityResponse>('/api/v1/activity/sync', {
      method: 'POST',
      rawBody: rawPayloadJson,
    }),

  getMyActivity: () => mobileApiClient.request<{ entries: DailyActivityRow[] }>('/api/v1/activity/mine'),

  listChallenges: () =>
    mobileApiClient.request<{ challenges: UserChallengeItem[] }>('/api/v1/challenges'),

  joinChallenge: (joinCode: string) =>
    mobileApiClient.request<{ challenge: Challenge }>('/api/v1/challenges/join', {
      method: 'POST',
      body: { joinCode },
    }),

  getLeaderboard: (
    challengeId: string,
    params: { page?: number; pageSize?: number; localDate?: string } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.localDate) qs.set('localDate', params.localDate);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return mobileApiClient.request<ChallengeLeaderboardResponse>(
      `/api/v1/challenges/${challengeId}/leaderboard${suffix}`,
    );
  },

  // Optional Strava OAuth v3
  getStravaStatus: () => mobileApiClient.request<StravaStatusResponse>('/api/v1/strava/status'),

  getStravaConnectUrl: () =>
    mobileApiClient.request<{ authorizeUrl: string }>('/api/v1/strava/connect-url', {
      method: 'POST',
      body: { platform: 'mobile' },
    }),

  syncStrava: () =>
    mobileApiClient.request<StravaSyncResponse>('/api/v1/strava/sync', {
      method: 'POST',
    }),

  updateStravaSettings: (allowDistanceFallback: boolean) =>
    mobileApiClient.request<{
      connected: boolean;
      allowDistanceFallback: boolean;
      lastSyncedAt: string | null;
    }>('/api/v1/strava/settings', {
      method: 'PATCH',
      body: { allowDistanceFallback },
    }),

  disconnectStrava: () =>
    mobileApiClient.request<{ status: string; message: string }>('/api/v1/strava/disconnect', {
      method: 'DELETE',
    }),

  // Unified Cloud Health Integrations
  listIntegrations: () =>
    mobileApiClient.request<{ integrations: IntegrationItem[] }>('/api/v1/integrations'),

  getProviderConnectUrl: (provider: CloudOAuthProvider) =>
    mobileApiClient.request<{ authorizeUrl: string }>(
      `/api/v1/integrations/${provider}/connect-url`,
      { method: 'POST', body: { platform: 'mobile' } },
    ),

  connectGarminKey: (apiKey: string) =>
    mobileApiClient.request<{ connected: boolean; provider: 'garmin'; message: string }>(
      '/api/v1/integrations/garmin/connect-key',
      { method: 'POST', body: { apiKey } },
    ),

  syncProvider: (
    provider: CloudIntegrationProvider,
    localDate: string = formatLocalCalendarDate(new Date()),
  ) =>
    mobileApiClient.request<{ provider: string; syncedCount: number; syncedAt: string }>(
      `/api/v1/integrations/${provider}/sync`,
      { method: 'POST', body: { localDate } },
    ),

  disconnectProvider: (provider: CloudIntegrationProvider) =>
    mobileApiClient.request<{ status: string }>(`/api/v1/integrations/${provider}/disconnect`, {
      method: 'DELETE',
    }),
};
