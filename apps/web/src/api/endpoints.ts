import {
  formatLocalCalendarDate,
  type ActivitySource,
  type ChallengeMetric,
  type ChallengeMode,
  type CloudIntegrationProvider,
  type CloudOAuthProvider,
  type DailyActivityEntry,
  type DailyActivityRow,
  type PrimaryHealthSource,
} from '@stride/shared';
import { apiClient } from './client.js';
import type {
  AuthResponse,
  Challenge,
  ChallengeDetailResponse,
  ChallengeLeaderboardResponse,
  ChallengeMembership,
  ChallengeTeam,
  CloudSyncResponse,
  HealthResponse,
  IntegrationItem,
  InviteCode,
  PublicUser,
  StravaStatusResponse,
  StravaSyncResponse,
  SyncActivityResponse,
  UserChallengeItem,
  UserDataExport,
} from './types.js';

export const api = {
  getHealth: () => apiClient.request<HealthResponse>('/api/v1/health', { auth: false }),

  // Auth
  signup: (payload: {
    inviteCode: string;
    username: string;
    displayName: string;
    password: string;
  }) =>
    apiClient.request<AuthResponse>('/api/v1/auth/signup', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  login: (payload: { username: string; password: string }) =>
    apiClient.request<AuthResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  logout: (refreshToken: string) =>
    apiClient.request<void>('/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      auth: false,
    }),

  resetPassword: (payload: { username: string; resetCode: string; newPassword: string }) =>
    apiClient.request<{ status: string; message: string }>('/api/v1/auth/reset-password', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  // Profile & One-Tap Data Control
  getMe: () => apiClient.request<{ user: PublicUser }>('/api/v1/me'),

  updateMe: (payload: { displayName?: string; primaryHealthSource?: PrimaryHealthSource }) =>
    apiClient.request<{ user: PublicUser }>('/api/v1/me', {
      method: 'PATCH',
      body: payload,
    }),

  exportMyData: () => apiClient.request<UserDataExport>('/api/v1/me/export'),

  deleteMyAccount: (password: string) =>
    apiClient.request<{ status: string; message: string }>('/api/v1/me', {
      method: 'DELETE',
      body: { password },
    }),

  // Activity
  syncActivity: (payload: { source: ActivitySource; entries: DailyActivityEntry[] }) =>
    apiClient.request<SyncActivityResponse>('/api/v1/activity/sync', {
      method: 'POST',
      body: payload,
    }),

  getMyActivity: (range?: { from?: string; to?: string }) => {
    const params = new URLSearchParams();
    if (range?.from) params.set('from', range.from);
    if (range?.to) params.set('to', range.to);
    const qs = params.toString();
    return apiClient.request<{ entries: DailyActivityRow[] }>(
      `/api/v1/activity/mine${qs ? `?${qs}` : ''}`,
    );
  },

  // Challenges & Teams
  listChallenges: () => apiClient.request<{ challenges: UserChallengeItem[] }>('/api/v1/challenges'),

  createChallenge: (payload: {
    title: string;
    description?: string | null;
    mode: ChallengeMode;
    metric: ChallengeMetric;
    startDate: string;
    endDate: string;
    gracePeriodHours: number;
    targetValue?: number | null;
    isTeamBased: boolean;
    teamNames?: string[];
  }) =>
    apiClient.request<{ challenge: Challenge; teams: ChallengeTeam[] }>('/api/v1/challenges', {
      method: 'POST',
      body: payload,
    }),

  joinChallenge: (payload: { joinCode: string; teamId?: string | null }) =>
    apiClient.request<{ challenge: Challenge; membership: ChallengeMembership }>(
      '/api/v1/challenges/join',
      {
        method: 'POST',
        body: payload,
      },
    ),

  getChallenge: (challengeId: string) =>
    apiClient.request<ChallengeDetailResponse>(`/api/v1/challenges/${challengeId}`),

  getLeaderboard: (
    challengeId: string,
    params: { page?: number; pageSize?: number; localDate?: string } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.page) search.set('page', String(params.page));
    if (params.pageSize) search.set('pageSize', String(params.pageSize));
    if (params.localDate) search.set('localDate', params.localDate);
    const qs = search.toString();
    return apiClient.request<ChallengeLeaderboardResponse>(
      `/api/v1/challenges/${challengeId}/leaderboard${qs ? `?${qs}` : ''}`,
    );
  },

  createTeam: (challengeId: string, name: string) =>
    apiClient.request<{ team: ChallengeTeam }>(`/api/v1/challenges/${challengeId}/teams`, {
      method: 'POST',
      body: { name },
    }),

  assignTeam: (challengeId: string, teamId: string | null) =>
    apiClient.request<{ membership: ChallengeMembership }>(
      `/api/v1/challenges/${challengeId}/team`,
      {
        method: 'PATCH',
        body: { teamId },
      },
    ),

  leaveChallenge: (challengeId: string) =>
    apiClient.request<void>(`/api/v1/challenges/${challengeId}/leave`, {
      method: 'DELETE',
    }),

  // Admin Invites & Email-Free Password Reset Codes
  listInvites: () => apiClient.request<{ invites: InviteCode[] }>('/api/v1/admin/invites'),

  createInvite: (payload: { label?: string; maxUses: number; expiresInDays?: number }) =>
    apiClient.request<{ invite: InviteCode }>('/api/v1/admin/invites', {
      method: 'POST',
      body: payload,
    }),

  revokeInvite: (inviteId: string) =>
    apiClient.request<{ invite: InviteCode }>(`/api/v1/admin/invites/${inviteId}/revoke`, {
      method: 'POST',
    }),

  listAdminUsers: () => apiClient.request<{ users: PublicUser[] }>('/api/v1/admin/users'),

  issuePasswordResetCode: (userId: string) =>
    apiClient.request<{
      userId: string;
      username: string;
      resetCode: string;
      expiresAt: string;
    }>(`/api/v1/admin/users/${userId}/reset-code`, {
      method: 'POST',
    }),

  // Optional Strava OAuth v3
  getStravaStatus: () => apiClient.request<StravaStatusResponse>('/api/v1/strava/status'),

  getStravaConnectUrl: () =>
    apiClient.request<{ authorizeUrl: string }>('/api/v1/strava/connect-url', {
      method: 'POST',
      body: { platform: 'web' },
    }),

  syncStrava: () =>
    apiClient.request<StravaSyncResponse>('/api/v1/strava/sync', {
      method: 'POST',
    }),

  updateStravaSettings: (allowDistanceFallback: boolean) =>
    apiClient.request<{
      connected: boolean;
      allowDistanceFallback: boolean;
      lastSyncedAt: string | null;
    }>('/api/v1/strava/settings', {
      method: 'PATCH',
      body: { allowDistanceFallback },
    }),

  disconnectStrava: () =>
    apiClient.request<{ status: string; message: string }>('/api/v1/strava/disconnect', {
      method: 'DELETE',
    }),

  // Unified Cloud Health Integrations (Google Health/Fitbit, Garmin, Withings, Oura, Polar)
  listIntegrations: () =>
    apiClient.request<{ integrations: IntegrationItem[] }>('/api/v1/integrations'),

  getProviderConnectUrl: (provider: CloudOAuthProvider) =>
    apiClient.request<{ authorizeUrl: string }>(
      `/api/v1/integrations/${provider}/connect-url`,
      {
        method: 'POST',
        body: { platform: 'web' },
      },
    ),

  connectGarminKey: (apiKey: string) =>
    apiClient.request<{ connected: boolean; provider: 'garmin'; message: string }>(
      '/api/v1/integrations/garmin/connect-key',
      {
        method: 'POST',
        body: { apiKey },
      },
    ),

  syncProvider: (
    provider: CloudIntegrationProvider,
    localDate: string = formatLocalCalendarDate(new Date()),
  ) =>
    apiClient.request<CloudSyncResponse>(`/api/v1/integrations/${provider}/sync`, {
      method: 'POST',
      body: { localDate },
    }),

  disconnectProvider: (provider: CloudIntegrationProvider) =>
    apiClient.request<{ status: string; provider: CloudIntegrationProvider; message: string }>(
      `/api/v1/integrations/${provider}/disconnect`,
      { method: 'DELETE' },
    ),
};
