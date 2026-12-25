import type {
  ActivitySource,
  ChallengeMemberRole,
  ChallengeMetric,
  ChallengeMode,
  CloudIntegrationProvider,
  DailyActivityEntry,
  DailyActivityRow,
  PrimaryHealthSource,
  UserRole,
} from '@stride/shared';

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  primaryHealthSource: PrimaryHealthSource;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tokenVersion: number;
}

export type PublicUser = Omit<UserRecord, 'passwordHash' | 'tokenVersion'>;

export interface InviteCodeRecord {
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

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  tokenFamily: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  issuedBy: string | null;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface ChallengeRecord {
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

export interface ChallengeTeamRecord {
  id: string;
  challengeId: string;
  name: string;
  createdAt: string;
}

export interface ChallengeMemberRecord {
  challengeId: string;
  userId: string;
  displayName: string;
  teamId: string | null;
  role: ChallengeMemberRole;
  joinedAt: string;
  lastSyncedAt: string | null;
}

export interface FinalStandingRecord {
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

export interface UserChallengeSummary {
  challenge: ChallengeRecord;
  membership: {
    role: ChallengeMemberRole;
    teamId: string | null;
    joinedAt: string;
  };
  memberCount: number;
}

export interface UserDataExport {
  exportedAt: string;
  account: PublicUser;
  strava: {
    connected: boolean;
    lastSyncedAt: string | null;
  };
  connectedProviders: Array<{
    provider: CloudIntegrationProvider;
    connectedAt: string;
    lastSyncedAt: string | null;
  }>;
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

export interface SyncActivityResult {
  syncedCount: number;
  syncedAt: string;
  acceptedDates: string[];
}

export interface FinalizeStandingInput {
  userId: string;
  teamId: string | null;
  rank: number;
  primaryScore: number;
  secondaryScore: number;
  completed: boolean;
  expiresAt: string;
}

export interface StravaConnectionRecord {
  userId: string;
  stravaAthleteId: number;
  accessTokenEnc: string;
  refreshTokenEnc: string;
  expiresAt: string;
  scope: string;
  allowDistanceFallback: boolean;
  lastSyncedAt: string | null;
  connectedAt: string;
}

export interface ProviderConnectionRecord {
  userId: string;
  provider: CloudIntegrationProvider;
  externalUserId: string | null;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  apiKeyEnc: string | null;
  expiresAt: string | null;
  scope: string | null;
  lastSyncedAt: string | null;
  connectedAt: string;
}

export class StoreError extends Error {
  public readonly code:
    | 'INVALID_INVITE'
    | 'USERNAME_TAKEN'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'CONFLICT'
    | 'CHALLENGE_FINALIZED';

  constructor(code: StoreError['code'], message: string) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

export interface AppStore {
  checkHealth(): Promise<boolean>;

  // Auth & Users
  countAdmins(): Promise<number>;
  createBootstrapAdmin(input: {
    username: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserById(userId: string): Promise<UserRecord | null>;
  listUsersDirectory(): Promise<PublicUser[]>;
  signupWithInvite(input: {
    inviteCode: string;
    username: string;
    displayName: string;
    passwordHash: string;
    now: Date;
  }): Promise<UserRecord>;
  updateUserProfile(
    userId: string,
    patch: { displayName?: string; primaryHealthSource?: PrimaryHealthSource },
  ): Promise<PublicUser>;
  updateUserPasswordAndRevokeSessions(
    userId: string,
    newPasswordHash: string,
    resetTokenId?: string,
  ): Promise<void>;
  consumePasswordResetTokenAndUpdatePassword(input: {
    userId: string;
    tokenHash: string;
    newPasswordHash: string;
    now: Date;
  }): Promise<boolean>;
  deleteUserCascade(userId: string): Promise<boolean>;

  // Refresh Tokens (with family reuse detection)
  createRefreshToken(input: {
    userId: string;
    tokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord>;
  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  rotateRefreshToken(input: {
    oldTokenId: string;
    userId: string;
    newTokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord | null>;
  revokeRefreshTokenByHash(tokenHash: string): Promise<void>;
  revokeRefreshTokenFamily(tokenFamily: string): Promise<void>;

  // Admin Invites & Password Reset Tokens
  createInviteCode(input: {
    code: string;
    label: string | null;
    createdBy: string;
    maxUses: number;
    expiresAt: Date | null;
  }): Promise<InviteCodeRecord>;
  listInviteCodes(): Promise<InviteCodeRecord[]>;
  revokeInviteCode(inviteId: string): Promise<InviteCodeRecord | null>;
  createPasswordResetToken(input: {
    userId: string;
    tokenHash: string;
    issuedBy: string;
    expiresAt: Date;
  }): Promise<PasswordResetTokenRecord>;
  findValidPasswordResetToken(
    userId: string,
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null>;

  // Activity Sync (RLS-enforced)
  upsertDailyActivity(
    userId: string,
    source: ActivitySource,
    entries: readonly DailyActivityEntry[],
    options?: { allowDistanceFallback?: boolean },
  ): Promise<SyncActivityResult>;
  listUserActivity(
    userId: string,
    range?: { from?: string; to?: string },
  ): Promise<DailyActivityRow[]>;
  exportUserData(userId: string): Promise<UserDataExport | null>;

  // Challenges, Teams & Leaderboards (RLS-enforced)
  createChallenge(
    creatorUserId: string,
    input: {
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
      teamNames?: string[];
    },
  ): Promise<{ challenge: ChallengeRecord; teams: ChallengeTeamRecord[] }>;
  listUserChallenges(userId: string): Promise<UserChallengeSummary[]>;
  getChallengeDetailForMember(
    userId: string,
    challengeId: string,
  ): Promise<{
    challenge: ChallengeRecord;
    teams: ChallengeTeamRecord[];
    members: ChallengeMemberRecord[];
    currentMembership: ChallengeMemberRecord;
  } | null>;
  joinChallengeByCode(
    userId: string,
    joinCode: string,
    teamId: string | null,
    now: Date,
  ): Promise<{ challenge: ChallengeRecord; membership: ChallengeMemberRecord }>;
  createChallengeTeam(
    actorUserId: string,
    challengeId: string,
    name: string,
  ): Promise<ChallengeTeamRecord>;
  assignMemberTeam(
    userId: string,
    challengeId: string,
    teamId: string | null,
    now: Date,
  ): Promise<ChallengeMemberRecord>;
  leaveChallenge(userId: string, challengeId: string): Promise<boolean>;
  getChallengeActivitiesForMember(
    viewerUserId: string,
    challengeId: string,
    startDate: string,
    endDate: string,
  ): Promise<DailyActivityRow[]>;
  getFinalStandingsForMember(
    viewerUserId: string,
    challengeId: string,
  ): Promise<FinalStandingRecord[]>;

  // Privileged Maintenance (Challenge Finalizer)
  listUnfinalizedChallenges(): Promise<ChallengeRecord[]>;
  getChallengeSnapshotInputsForFinalizer(challengeId: string): Promise<{
    members: ChallengeMemberRecord[];
    activities: DailyActivityRow[];
  }>;
  saveFinalStandingsAndLockChallenge(
    challengeId: string,
    standings: readonly FinalizeStandingInput[],
    finalizedAt: Date,
  ): Promise<void>;

  // Optional Strava OAuth v3 Connections (strictly self-only RLS)
  getStravaConnection(userId: string): Promise<StravaConnectionRecord | null>;
  upsertStravaConnection(input: {
    userId: string;
    stravaAthleteId: number;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
    scope: string;
  }): Promise<StravaConnectionRecord>;
  updateStravaTokens(input: {
    userId: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
  }): Promise<void>;
  updateStravaSettings(
    userId: string,
    settings: { allowDistanceFallback: boolean },
  ): Promise<StravaConnectionRecord | null>;
  touchStravaLastSynced(userId: string, syncedAt: Date): Promise<void>;
  deleteStravaConnection(userId: string): Promise<boolean>;

  // Unified Cloud Health Integrations (Google Health/Fitbit, Garmin, Withings, Oura, Polar)
  listProviderConnections(userId: string): Promise<ProviderConnectionRecord[]>;
  getProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<ProviderConnectionRecord | null>;
  upsertProviderConnection(input: {
    userId: string;
    provider: CloudIntegrationProvider;
    externalUserId?: string | null;
    accessTokenEnc?: string | null;
    refreshTokenEnc?: string | null;
    apiKeyEnc?: string | null;
    expiresAt?: Date | null;
    scope?: string | null;
  }): Promise<ProviderConnectionRecord>;
  touchProviderLastSynced(
    userId: string,
    provider: CloudIntegrationProvider,
    syncedAt: Date,
  ): Promise<void>;
  deleteProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<boolean>;
}
