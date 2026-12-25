import type {
  ActivitySource,
  ChallengeLifecycleState,
  ChallengeMemberRole,
  ChallengeMetric,
  ChallengeMode,
  CloudIntegrationProvider,
  CloudOAuthProvider,
  DailyActivityRow,
  GroupGoalContributorEntry,
  GroupGoalSummary,
  LeaderboardEntry,
  PaginatedRankedResult,
  PrimaryHealthSource,
  StreakEntry,
  TargetEntry,
  TeamScoringResult,
  UserRole,
} from '@stride/shared';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  primaryHealthSource: PrimaryHealthSource;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: PublicUser;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  db: 'ok' | 'unreachable';
  mockSourceEnabled: boolean;
  timestamp: string;
}

export interface InviteCode {
  id: string;
  code: string;
  label: string | null;
  createdBy: string | null;
  maxUses: number;
  usesCount: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ChallengeLifecycle {
  state: ChallengeLifecycleState;
  startBoundaryUtc: string;
  endBoundaryUtc: string;
  lockAtUtc: string;
  isAcceptingSyncs: boolean;
  isLocked: boolean;
}

export interface Challenge {
  id: string;
  title: string;
  description: string | null;
  mode: ChallengeMode;
  metric: ChallengeMetric;
  startDate: string;
  endDate: string;
  gracePeriodHours: number;
  targetValue: number | null;
  isTeamBased: boolean;
  joinCode: string;
  createdBy: string | null;
  finalizedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChallengeTeam {
  id: string;
  challengeId: string;
  name: string;
  createdAt: string;
}

export interface ChallengeMembership {
  challengeId: string;
  userId: string;
  displayName: string;
  teamId: string | null;
  role: ChallengeMemberRole;
  joinedAt: string;
  lastSyncedAt: string | null;
}

export interface UserChallengeItem {
  challenge: Challenge;
  membership: {
    role: ChallengeMemberRole;
    teamId: string | null;
    joinedAt: string;
  };
  memberCount: number;
  lifecycle: ChallengeLifecycle;
}

export interface ChallengeDetailResponse {
  challenge: Challenge;
  lifecycle: ChallengeLifecycle;
  teams: ChallengeTeam[];
  memberCount: number;
  currentMembership: ChallengeMembership;
}

export interface FrozenStandingEntry {
  challengeId: string;
  userId: string;
  displayName: string;
  teamId: string | null;
  rank: number;
  primaryScore: number;
  secondaryScore: number;
  completed: boolean;
  finalizedAt: string;
  expiresAt: string;
  lastSyncedAt: string | null;
}

export type AnyLeaderboardEntry =
  | LeaderboardEntry
  | TargetEntry
  | StreakEntry
  | GroupGoalContributorEntry
  | FrozenStandingEntry;

export interface ChallengeLeaderboardResponse {
  challenge: Challenge;
  lifecycle: ChallengeLifecycle;
  isFrozen: boolean;
  leaderboard: PaginatedRankedResult<AnyLeaderboardEntry>;
  groupGoalSummary: GroupGoalSummary | null;
  teams: TeamScoringResult | null;
}

export interface SyncActivityResponse {
  syncedCount: number;
  syncedAt: string;
  acceptedDates: string[];
}

export interface StravaStatusResponse {
  enabled: boolean;
  connected: boolean;
  lastSyncedAt: string | null;
  allowDistanceFallback: boolean;
}

export interface StravaSyncResponse {
  syncedCount: number;
  totalExtractedDays: number;
  acceptedDates: string[];
  skippedDates: string[];
  syncedAt: string;
}

export interface IntegrationItem {
  id: ActivitySource;
  name: string;
  devices: string;
  kind: 'mobile_on_device' | 'cloud';
  authMode: 'native_os' | 'oauth2' | 'personal_api_key';
  enabled: boolean;
  connected: boolean;
  lastSyncedAt: string | null;
  allowDistanceFallback?: boolean;
}

export interface CloudSyncResponse {
  provider: CloudIntegrationProvider;
  syncedCount: number;
  acceptedDates: string[];
  syncedAt: string;
}

export type { CloudIntegrationProvider, CloudOAuthProvider };

export interface UserDataExport {
  exportedAt: string;
  account: PublicUser;
  strava: {
    connected: boolean;
    lastSyncedAt: string | null;
  };
  memberships: Array<{
    challengeId: string;
    challengeTitle: string;
    mode: ChallengeMode;
    metric: ChallengeMetric;
    startDate: string;
    endDate: string;
    role: ChallengeMemberRole;
    teamName: string | null;
    joinedAt: string;
  }>;
  dailyActivity: DailyActivityRow[];
}

export type { ActivitySource, DailyActivityRow };
