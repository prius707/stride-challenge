import { randomUUID } from 'node:crypto';
import {
  getChallengeLifecycle,
  type ActivitySource,
  type ChallengeMetric,
  type ChallengeMode,
  type CloudIntegrationProvider,
  type DailyActivityEntry,
  type DailyActivityRow,
  type PrimaryHealthSource,
} from '@stride/shared';
import { toPublicUser } from '../../src/db/postgres-store.js';
import {
  StoreError,
  type AppStore,
  type ChallengeMemberRecord,
  type ChallengeRecord,
  type ChallengeTeamRecord,
  type FinalStandingRecord,
  type FinalizeStandingInput,
  type InviteCodeRecord,
  type PasswordResetTokenRecord,
  type ProviderConnectionRecord,
  type PublicUser,
  type RefreshTokenRecord,
  type StravaConnectionRecord,
  type SyncActivityResult,
  type UserChallengeSummary,
  type UserDataExport,
  type UserRecord,
} from '../../src/db/store-types.js';

interface InternalMembership {
  challengeId: string;
  userId: string;
  teamId: string | null;
  role: 'participant' | 'organizer';
  joinedAt: string;
}

interface InternalFinalStanding {
  challengeId: string;
  userId: string;
  teamId: string | null;
  rank: number;
  primaryScore: number;
  secondaryScore: number;
  completed: boolean;
  finalizedAt: string;
  expiresAt: string;
}

/**
 * Faithful in-memory test implementation of `AppStore` enforcing PostgreSQL
 * schema constraints, RLS shared-challenge boundaries, source precedence,
 * refresh token families, and ON DELETE CASCADE hard deletion.
 */
export class InMemoryAppStore implements AppStore {
  public readonly users = new Map<string, UserRecord>();
  public readonly invites = new Map<string, InviteCodeRecord>();
  public readonly refreshTokens = new Map<string, RefreshTokenRecord>();
  public readonly passwordResetTokens = new Map<string, PasswordResetTokenRecord>();
  public readonly activities = new Map<string, DailyActivityRow>(); // key: `${userId}:${activity_date}`
  public readonly challenges = new Map<string, ChallengeRecord>();
  public readonly teams = new Map<string, ChallengeTeamRecord>();
  public readonly memberships = new Map<string, InternalMembership>(); // key: `${challengeId}:${userId}`
  public readonly finalStandings = new Map<string, InternalFinalStanding>(); // key: `${challengeId}:${userId}`
  public readonly stravaConnections = new Map<string, StravaConnectionRecord>(); // key: userId
  public readonly providerConnections = new Map<string, ProviderConnectionRecord>(); // key: `${userId}:${provider}`

  private nowFn: () => Date;

  constructor(nowFn: () => Date = () => new Date()) {
    this.nowFn = nowFn;
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  async countAdmins(): Promise<number> {
    return [...this.users.values()].filter((u) => u.role === 'admin').length;
  }

  async createBootstrapAdmin(input: {
    username: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord> {
    const nowIso = this.nowFn().toISOString();
    const user: UserRecord = {
      id: randomUUID(),
      username: input.username,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      role: 'admin',
      primaryHealthSource: 'none',
      lastSyncedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      tokenVersion: 0,
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const lower = username.toLowerCase();
    for (const user of this.users.values()) {
      if (user.username.toLowerCase() === lower) return user;
    }
    return null;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async listUsersDirectory(): Promise<PublicUser[]> {
    return [...this.users.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(toPublicUser);
  }

  async signupWithInvite(input: {
    inviteCode: string;
    username: string;
    displayName: string;
    passwordHash: string;
    now: Date;
  }): Promise<UserRecord> {
    const invite = [...this.invites.values()].find((i) => i.code === input.inviteCode);
    if (
      !invite ||
      invite.revokedAt !== null ||
      invite.usesCount >= invite.maxUses ||
      (invite.expiresAt !== null && new Date(invite.expiresAt).getTime() <= input.now.getTime())
    ) {
      throw new StoreError('INVALID_INVITE', 'Invite code is invalid, expired, revoked, or exhausted');
    }

    const existingUser = await this.findUserByUsername(input.username);
    if (existingUser) {
      throw new StoreError('USERNAME_TAKEN', 'Username is already taken');
    }

    invite.usesCount += 1;
    const nowIso = input.now.toISOString();
    const user: UserRecord = {
      id: randomUUID(),
      username: input.username,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      role: 'member',
      primaryHealthSource: 'none',
      lastSyncedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      tokenVersion: 0,
    };
    this.users.set(user.id, user);
    return user;
  }

  async updateUserProfile(
    userId: string,
    patch: { displayName?: string; primaryHealthSource?: PrimaryHealthSource },
  ): Promise<PublicUser> {
    const user = this.users.get(userId);
    if (!user) throw new StoreError('NOT_FOUND', 'User not found');

    if (patch.displayName !== undefined) user.displayName = patch.displayName;
    if (patch.primaryHealthSource !== undefined) {
      user.primaryHealthSource = patch.primaryHealthSource;
    }
    user.updatedAt = this.nowFn().toISOString();
    return toPublicUser(user);
  }

  async updateUserPasswordAndRevokeSessions(
    userId: string,
    newPasswordHash: string,
    resetTokenId?: string,
  ): Promise<void> {
    const user = this.users.get(userId);
    if (!user) return;

    const nowIso = this.nowFn().toISOString();
    user.passwordHash = newPasswordHash;
    user.tokenVersion += 1;
    user.updatedAt = nowIso;

    if (resetTokenId) {
      const token = this.passwordResetTokens.get(resetTokenId);
      if (token) token.usedAt = nowIso;
    }

    for (const rt of this.refreshTokens.values()) {
      if (rt.userId === userId && rt.revokedAt === null) {
        rt.revokedAt = nowIso;
      }
    }
  }

  async consumePasswordResetTokenAndUpdatePassword(input: {
    userId: string;
    tokenHash: string;
    newPasswordHash: string;
    now: Date;
  }): Promise<boolean> {
    const user = this.users.get(input.userId);
    if (!user) return false;

    const nowMs = input.now.getTime();
    let matched: PasswordResetTokenRecord | null = null;
    for (const token of this.passwordResetTokens.values()) {
      if (
        token.userId === input.userId &&
        token.tokenHash === input.tokenHash &&
        token.usedAt === null &&
        new Date(token.expiresAt).getTime() > nowMs
      ) {
        matched = token;
        break;
      }
    }
    if (!matched) return false;

    const nowIso = input.now.toISOString();
    matched.usedAt = nowIso;
    user.passwordHash = input.newPasswordHash;
    user.tokenVersion += 1;
    user.updatedAt = nowIso;

    for (const rt of this.refreshTokens.values()) {
      if (rt.userId === input.userId && rt.revokedAt === null) {
        rt.revokedAt = nowIso;
      }
    }
    return true;
  }

  async deleteUserCascade(userId: string): Promise<boolean> {
    if (!this.users.has(userId)) return false;
    this.users.delete(userId);

    for (const [k, v] of this.activities.entries()) {
      if (v.user_id === userId) this.activities.delete(k);
    }
    for (const [k, v] of this.memberships.entries()) {
      if (v.userId === userId) this.memberships.delete(k);
    }
    for (const [k, v] of this.finalStandings.entries()) {
      if (v.userId === userId) this.finalStandings.delete(k);
    }
    for (const [k, v] of this.refreshTokens.entries()) {
      if (v.userId === userId) this.refreshTokens.delete(k);
    }
    for (const [k, v] of this.passwordResetTokens.entries()) {
      if (v.userId === userId) this.passwordResetTokens.delete(k);
    }
    this.stravaConnections.delete(userId);
    for (const [k, v] of this.providerConnections.entries()) {
      if (v.userId === userId) this.providerConnections.delete(k);
    }
    return true;
  }

  async createRefreshToken(input: {
    userId: string;
    tokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord> {
    const record: RefreshTokenRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      tokenFamily: input.tokenFamily,
      expiresAt: input.expiresAt.toISOString(),
      revokedAt: null,
      createdAt: this.nowFn().toISOString(),
    };
    this.refreshTokens.set(record.id, record);
    return record;
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    for (const rt of this.refreshTokens.values()) {
      if (rt.tokenHash === tokenHash) return rt;
    }
    return null;
  }

  async rotateRefreshToken(input: {
    oldTokenId: string;
    userId: string;
    newTokenHash: string;
    tokenFamily: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord | null> {
    const oldToken = this.refreshTokens.get(input.oldTokenId);
    if (!oldToken || oldToken.userId !== input.userId || oldToken.revokedAt !== null) {
      return null;
    }
    oldToken.revokedAt = this.nowFn().toISOString();
    return this.createRefreshToken({
      userId: input.userId,
      tokenHash: input.newTokenHash,
      tokenFamily: input.tokenFamily,
      expiresAt: input.expiresAt,
    });
  }

  async revokeRefreshTokenByHash(tokenHash: string): Promise<void> {
    for (const rt of this.refreshTokens.values()) {
      if (rt.tokenHash === tokenHash && rt.revokedAt === null) {
        rt.revokedAt = this.nowFn().toISOString();
      }
    }
  }

  async revokeRefreshTokenFamily(tokenFamily: string): Promise<void> {
    const nowIso = this.nowFn().toISOString();
    for (const rt of this.refreshTokens.values()) {
      if (rt.tokenFamily === tokenFamily && rt.revokedAt === null) {
        rt.revokedAt = nowIso;
      }
    }
  }

  async createInviteCode(input: {
    code: string;
    label: string | null;
    createdBy: string;
    maxUses: number;
    expiresAt: Date | null;
  }): Promise<InviteCodeRecord> {
    const record: InviteCodeRecord = {
      id: randomUUID(),
      code: input.code,
      label: input.label,
      createdBy: input.createdBy,
      maxUses: input.maxUses,
      usesCount: 0,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      revokedAt: null,
      createdAt: this.nowFn().toISOString(),
    };
    this.invites.set(record.id, record);
    return record;
  }

  async listInviteCodes(): Promise<InviteCodeRecord[]> {
    return [...this.invites.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async revokeInviteCode(inviteId: string): Promise<InviteCodeRecord | null> {
    const invite = this.invites.get(inviteId);
    if (!invite) return null;
    if (invite.revokedAt === null) {
      invite.revokedAt = this.nowFn().toISOString();
    }
    return invite;
  }

  async createPasswordResetToken(input: {
    userId: string;
    tokenHash: string;
    issuedBy: string;
    expiresAt: Date;
  }): Promise<PasswordResetTokenRecord> {
    const record: PasswordResetTokenRecord = {
      id: randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      issuedBy: input.issuedBy,
      expiresAt: input.expiresAt.toISOString(),
      usedAt: null,
      createdAt: this.nowFn().toISOString(),
    };
    this.passwordResetTokens.set(record.id, record);
    return record;
  }

  async findValidPasswordResetToken(
    userId: string,
    tokenHash: string,
    now: Date,
  ): Promise<PasswordResetTokenRecord | null> {
    for (const token of this.passwordResetTokens.values()) {
      if (
        token.userId === userId &&
        token.tokenHash === tokenHash &&
        token.usedAt === null &&
        new Date(token.expiresAt).getTime() > now.getTime()
      ) {
        return token;
      }
    }
    return null;
  }

  async upsertDailyActivity(
    userId: string,
    source: ActivitySource,
    entries: readonly DailyActivityEntry[],
    options?: { allowDistanceFallback?: boolean },
  ): Promise<SyncActivityResult> {
    const nowIso = this.nowFn().toISOString();
    const acceptedDates: string[] = [];

    for (const entry of entries) {
      const key = `${userId}:${entry.date}`;
      const existing = this.activities.get(key);

      if (source === 'strava') {
        if (!existing) {
          this.activities.set(key, {
            id: randomUUID(),
            user_id: userId,
            activity_date: entry.date,
            steps: 0,
            distance_meters: entry.distance_meters,
            source: 'strava',
            synced_at: nowIso,
          });
          acceptedDates.push(entry.date);
        } else if (existing.source === 'strava') {
          existing.distance_meters = entry.distance_meters;
          existing.synced_at = nowIso;
          acceptedDates.push(entry.date);
        } else if (options?.allowDistanceFallback) {
          existing.distance_meters = Math.max(existing.distance_meters, entry.distance_meters);
          existing.synced_at = nowIso;
          acceptedDates.push(entry.date);
        }
      } else {
        if (
          !existing ||
          existing.source === source ||
          existing.source === 'strava' ||
          entry.steps >= existing.steps
        ) {
          this.activities.set(key, {
            id: existing?.id ?? randomUUID(),
            user_id: userId,
            activity_date: entry.date,
            steps: entry.steps,
            distance_meters: entry.distance_meters,
            source,
            synced_at: nowIso,
          });
        } else {
          existing.synced_at = nowIso;
        }
        acceptedDates.push(entry.date);
      }
    }

    const user = this.users.get(userId);
    if (user) {
      user.lastSyncedAt = nowIso;
      if (source !== 'strava' || user.primaryHealthSource === 'none') {
        user.primaryHealthSource = source;
      }
      user.updatedAt = nowIso;
    }

    return {
      syncedCount: acceptedDates.length,
      syncedAt: nowIso,
      acceptedDates,
    };
  }

  async listUserActivity(
    userId: string,
    range?: { from?: string; to?: string },
  ): Promise<DailyActivityRow[]> {
    return [...this.activities.values()]
      .filter((row) => {
        if (row.user_id !== userId) return false;
        if (range?.from && row.activity_date < range.from) return false;
        if (range?.to && row.activity_date > range.to) return false;
        return true;
      })
      .sort((a, b) => b.activity_date.localeCompare(a.activity_date));
  }

  async exportUserData(userId: string): Promise<UserDataExport | null> {
    const user = this.users.get(userId);
    if (!user) return null;

    const memberships = [...this.memberships.values()]
      .filter((m) => m.userId === userId)
      .map((m) => {
        const challenge = this.challenges.get(m.challengeId)!;
        const team = m.teamId ? this.teams.get(m.teamId) : null;
        return {
          challengeId: challenge.id,
          challengeTitle: challenge.title,
          mode: challenge.mode,
          metric: challenge.metric,
          startDate: challenge.startDate,
          endDate: challenge.endDate,
          role: m.role,
          teamName: team?.name ?? null,
          joinedAt: m.joinedAt,
        };
      });

    const stravaConn = this.stravaConnections.get(userId);
    const connectedProviders = [...this.providerConnections.values()]
      .filter((p) => p.userId === userId)
      .map((p) => ({
        provider: p.provider,
        connectedAt: p.connectedAt,
        lastSyncedAt: p.lastSyncedAt,
      }));
    return {
      exportedAt: this.nowFn().toISOString(),
      account: toPublicUser(user),
      strava: {
        connected: Boolean(stravaConn),
        lastSyncedAt: stravaConn?.lastSyncedAt ?? null,
      },
      connectedProviders,
      memberships,
      dailyActivity: await this.listUserActivity(userId),
    };
  }

  async createChallenge(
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
  ): Promise<{ challenge: ChallengeRecord; teams: ChallengeTeamRecord[] }> {
    const nowIso = this.nowFn().toISOString();
    const challenge: ChallengeRecord = {
      id: randomUUID(),
      title: input.title,
      description: input.description,
      mode: input.mode,
      metric: input.metric,
      startDate: input.startDate,
      endDate: input.endDate,
      gracePeriodHours: input.gracePeriodHours,
      targetValue: input.targetValue,
      isTeamBased: input.isTeamBased,
      joinCode: input.joinCode,
      createdBy: creatorUserId,
      finalizedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.challenges.set(challenge.id, challenge);

    const teams: ChallengeTeamRecord[] = [];
    if (input.isTeamBased && input.teamNames) {
      const uniqueNames = [...new Set(input.teamNames.map((n) => n.trim()).filter(Boolean))];
      for (const name of uniqueNames) {
        const team: ChallengeTeamRecord = {
          id: randomUUID(),
          challengeId: challenge.id,
          name,
          createdAt: nowIso,
        };
        this.teams.set(team.id, team);
        teams.push(team);
      }
    }

    this.memberships.set(`${challenge.id}:${creatorUserId}`, {
      challengeId: challenge.id,
      userId: creatorUserId,
      teamId: teams[0]?.id ?? null,
      role: 'organizer',
      joinedAt: nowIso,
    });

    return { challenge, teams };
  }

  async listUserChallenges(userId: string): Promise<UserChallengeSummary[]> {
    const result: UserChallengeSummary[] = [];
    for (const m of this.memberships.values()) {
      if (m.userId !== userId) continue;
      const challenge = this.challenges.get(m.challengeId);
      if (!challenge) continue;
      const memberCount = [...this.memberships.values()].filter(
        (other) => other.challengeId === challenge.id,
      ).length;
      result.push({
        challenge,
        membership: {
          role: m.role,
          teamId: m.teamId,
          joinedAt: m.joinedAt,
        },
        memberCount,
      });
    }
    return result.sort((a, b) => b.challenge.startDate.localeCompare(a.challenge.startDate));
  }

  async getChallengeDetailForMember(
    userId: string,
    challengeId: string,
  ): Promise<{
    challenge: ChallengeRecord;
    teams: ChallengeTeamRecord[];
    members: ChallengeMemberRecord[];
    currentMembership: ChallengeMemberRecord;
  } | null> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge) return null;

    if (!this.memberships.has(`${challengeId}:${userId}`)) {
      return null;
    }

    const members: ChallengeMemberRecord[] = [...this.memberships.values()]
      .filter((m) => m.challengeId === challengeId)
      .map((m) => {
        const user = this.users.get(m.userId)!;
        return {
          challengeId: m.challengeId,
          userId: m.userId,
          displayName: user.displayName,
          teamId: m.teamId,
          role: m.role,
          joinedAt: m.joinedAt,
          lastSyncedAt: user.lastSyncedAt,
        };
      })
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId));

    const currentMembership = members.find((m) => m.userId === userId)!;
    const teams = [...this.teams.values()]
      .filter((t) => t.challengeId === challengeId)
      .sort((a, b) => a.name.localeCompare(b.name));

    return { challenge, teams, members, currentMembership };
  }

  async joinChallengeByCode(
    userId: string,
    joinCode: string,
    teamId: string | null,
    now: Date,
  ): Promise<{ challenge: ChallengeRecord; membership: ChallengeMemberRecord }> {
    const challenge = [...this.challenges.values()].find((c) => c.joinCode === joinCode);
    if (!challenge) {
      throw new StoreError('NOT_FOUND', 'Challenge join code not found');
    }
    if (getChallengeLifecycle(challenge, now).isLocked) {
      throw new StoreError('CHALLENGE_FINALIZED', 'Cannot join a finalized challenge');
    }
    if (teamId && !challenge.isTeamBased) {
      throw new StoreError('CONFLICT', 'This challenge does not use teams');
    }
    if (teamId) {
      const team = this.teams.get(teamId);
      if (!team || team.challengeId !== challenge.id) {
        throw new StoreError('NOT_FOUND', 'Selected team does not belong to this challenge');
      }
    }

    const key = `${challenge.id}:${userId}`;
    if (!this.memberships.has(key)) {
      this.memberships.set(key, {
        challengeId: challenge.id,
        userId,
        teamId: challenge.isTeamBased ? teamId : null,
        role: 'participant',
        joinedAt: now.toISOString(),
      });
    }

    const m = this.memberships.get(key)!;
    const user = this.users.get(userId)!;
    return {
      challenge,
      membership: {
        challengeId: m.challengeId,
        userId: m.userId,
        displayName: user.displayName,
        teamId: m.teamId,
        role: m.role,
        joinedAt: m.joinedAt,
        lastSyncedAt: user.lastSyncedAt,
      },
    };
  }

  async createChallengeTeam(
    actorUserId: string,
    challengeId: string,
    name: string,
  ): Promise<ChallengeTeamRecord> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge) throw new StoreError('NOT_FOUND', 'Challenge not found');

    const actor = this.users.get(actorUserId);
    const membership = this.memberships.get(`${challengeId}:${actorUserId}`);
    const isOrg = actor?.role === 'admin' || membership?.role === 'organizer';
    if (!isOrg) {
      throw new StoreError('FORBIDDEN', 'Only challenge organizers or admins can create teams');
    }
    if (!challenge.isTeamBased) {
      throw new StoreError('CONFLICT', 'Teams are not enabled for this challenge');
    }
    if (challenge.finalizedAt) {
      throw new StoreError('CHALLENGE_FINALIZED', 'Cannot add teams to a finalized challenge');
    }

    const duplicate = [...this.teams.values()].some(
      (t) => t.challengeId === challengeId && t.name === name,
    );
    if (duplicate) {
      throw new StoreError('CONFLICT', 'A team with that name already exists in this challenge');
    }

    const team: ChallengeTeamRecord = {
      id: randomUUID(),
      challengeId,
      name,
      createdAt: this.nowFn().toISOString(),
    };
    this.teams.set(team.id, team);
    return team;
  }

  async assignMemberTeam(
    userId: string,
    challengeId: string,
    teamId: string | null,
    now: Date,
  ): Promise<ChallengeMemberRecord> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge) throw new StoreError('NOT_FOUND', 'Challenge not found');
    if (!challenge.isTeamBased) {
      throw new StoreError('CONFLICT', 'This challenge does not use teams');
    }
    if (getChallengeLifecycle(challenge, now).isLocked) {
      throw new StoreError('CHALLENGE_FINALIZED', 'Cannot change teams after challenge is finalized');
    }

    const membership = this.memberships.get(`${challengeId}:${userId}`);
    if (!membership) {
      throw new StoreError('FORBIDDEN', 'You are not a member of this challenge');
    }

    if (teamId !== null) {
      const team = this.teams.get(teamId);
      if (!team || team.challengeId !== challengeId) {
        throw new StoreError('NOT_FOUND', 'Team does not belong to this challenge');
      }
    }

    membership.teamId = teamId;
    const user = this.users.get(userId)!;
    return {
      challengeId: membership.challengeId,
      userId: membership.userId,
      displayName: user.displayName,
      teamId: membership.teamId,
      role: membership.role,
      joinedAt: membership.joinedAt,
      lastSyncedAt: user.lastSyncedAt,
    };
  }

  async leaveChallenge(userId: string, challengeId: string): Promise<boolean> {
    return this.memberships.delete(`${challengeId}:${userId}`);
  }

  async getChallengeActivitiesForMember(
    viewerUserId: string,
    challengeId: string,
    startDate: string,
    endDate: string,
  ): Promise<DailyActivityRow[]> {
    // Mirrors RLS policy: viewer must belong to the challenge and dates must fall in [startDate, endDate]
    if (!this.memberships.has(`${challengeId}:${viewerUserId}`)) {
      return [];
    }

    const challenge = this.challenges.get(challengeId);
    if (!challenge) return [];

    const windowStart = startDate < challenge.startDate ? challenge.startDate : startDate;
    const windowEnd = endDate > challenge.endDate ? challenge.endDate : endDate;

    const memberIds = new Set(
      [...this.memberships.values()]
        .filter((m) => m.challengeId === challengeId)
        .map((m) => m.userId),
    );

    return [...this.activities.values()].filter(
      (row) =>
        memberIds.has(row.user_id) &&
        row.activity_date >= windowStart &&
        row.activity_date <= windowEnd,
    );
  }

  async getFinalStandingsForMember(
    viewerUserId: string,
    challengeId: string,
  ): Promise<FinalStandingRecord[]> {
    if (!this.memberships.has(`${challengeId}:${viewerUserId}`)) {
      return [];
    }

    return [...this.finalStandings.values()]
      .filter((row) => row.challengeId === challengeId)
      .map((row) => {
        const user = this.users.get(row.userId);
        return {
          ...row,
          displayName: user?.displayName ?? 'Deleted User',
          lastSyncedAt: user?.lastSyncedAt ?? null,
        };
      })
      .sort(
        (a, b) =>
          a.rank - b.rank || b.primaryScore - a.primaryScore || a.userId.localeCompare(b.userId),
      );
  }

  async listUnfinalizedChallenges(): Promise<ChallengeRecord[]> {
    return [...this.challenges.values()].filter((c) => c.finalizedAt === null);
  }

  async getChallengeSnapshotInputsForFinalizer(challengeId: string): Promise<{
    members: ChallengeMemberRecord[];
    activities: DailyActivityRow[];
  }> {
    const challenge = this.challenges.get(challengeId);
    if (!challenge) return { members: [], activities: [] };

    const members: ChallengeMemberRecord[] = [...this.memberships.values()]
      .filter((m) => m.challengeId === challengeId)
      .map((m) => {
        const user = this.users.get(m.userId)!;
        return {
          challengeId: m.challengeId,
          userId: m.userId,
          displayName: user.displayName,
          teamId: m.teamId,
          role: m.role,
          joinedAt: m.joinedAt,
          lastSyncedAt: user.lastSyncedAt,
        };
      });
    const memberIds = new Set(members.map((m) => m.userId));
    const activities = [...this.activities.values()].filter(
      (row) =>
        memberIds.has(row.user_id) &&
        row.activity_date >= challenge.startDate &&
        row.activity_date <= challenge.endDate,
    );

    return { members, activities };
  }

  async saveFinalStandingsAndLockChallenge(
    challengeId: string,
    standings: readonly FinalizeStandingInput[],
    finalizedAt: Date,
  ): Promise<void> {
    const finalizedIso = finalizedAt.toISOString();
    for (const s of standings) {
      this.finalStandings.set(`${challengeId}:${s.userId}`, {
        challengeId,
        userId: s.userId,
        teamId: s.teamId,
        rank: s.rank,
        primaryScore: s.primaryScore,
        secondaryScore: s.secondaryScore,
        completed: s.completed,
        finalizedAt: finalizedIso,
        expiresAt: s.expiresAt,
      });
    }
    const challenge = this.challenges.get(challengeId);
    if (challenge && challenge.finalizedAt === null) {
      challenge.finalizedAt = finalizedIso;
      challenge.updatedAt = finalizedIso;
    }
  }

  async getStravaConnection(userId: string): Promise<StravaConnectionRecord | null> {
    return this.stravaConnections.get(userId) ?? null;
  }

  async upsertStravaConnection(input: {
    userId: string;
    stravaAthleteId: number;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
    scope: string;
  }): Promise<StravaConnectionRecord> {
    for (const existing of this.stravaConnections.values()) {
      if (existing.stravaAthleteId === input.stravaAthleteId && existing.userId !== input.userId) {
        throw new StoreError('CONFLICT', 'This Strava account is already connected to another user');
      }
    }
    const prev = this.stravaConnections.get(input.userId);
    const record: StravaConnectionRecord = {
      userId: input.userId,
      stravaAthleteId: input.stravaAthleteId,
      accessTokenEnc: input.accessTokenEnc,
      refreshTokenEnc: input.refreshTokenEnc,
      expiresAt: input.expiresAt.toISOString(),
      scope: input.scope,
      allowDistanceFallback: prev?.allowDistanceFallback ?? false,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      connectedAt: prev?.connectedAt ?? this.nowFn().toISOString(),
    };
    this.stravaConnections.set(input.userId, record);
    return record;
  }

  async updateStravaTokens(input: {
    userId: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    expiresAt: Date;
  }): Promise<void> {
    const conn = this.stravaConnections.get(input.userId);
    if (!conn) return;
    conn.accessTokenEnc = input.accessTokenEnc;
    conn.refreshTokenEnc = input.refreshTokenEnc;
    conn.expiresAt = input.expiresAt.toISOString();
  }

  async updateStravaSettings(
    userId: string,
    settings: { allowDistanceFallback: boolean },
  ): Promise<StravaConnectionRecord | null> {
    const conn = this.stravaConnections.get(userId);
    if (!conn) return null;
    conn.allowDistanceFallback = settings.allowDistanceFallback;
    return conn;
  }

  async touchStravaLastSynced(userId: string, syncedAt: Date): Promise<void> {
    const conn = this.stravaConnections.get(userId);
    if (!conn) return;
    conn.lastSyncedAt = syncedAt.toISOString();
  }

  async deleteStravaConnection(userId: string): Promise<boolean> {
    return this.stravaConnections.delete(userId);
  }

  async listProviderConnections(userId: string): Promise<ProviderConnectionRecord[]> {
    return [...this.providerConnections.values()]
      .filter((c) => c.userId === userId)
      .sort((a, b) => a.provider.localeCompare(b.provider));
  }

  async getProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<ProviderConnectionRecord | null> {
    return this.providerConnections.get(`${userId}:${provider}`) ?? null;
  }

  async upsertProviderConnection(input: {
    userId: string;
    provider: CloudIntegrationProvider;
    externalUserId?: string | null;
    accessTokenEnc?: string | null;
    refreshTokenEnc?: string | null;
    apiKeyEnc?: string | null;
    expiresAt?: Date | null;
    scope?: string | null;
  }): Promise<ProviderConnectionRecord> {
    const key = `${input.userId}:${input.provider}`;
    const prev = this.providerConnections.get(key);
    const record: ProviderConnectionRecord = {
      userId: input.userId,
      provider: input.provider,
      externalUserId: input.externalUserId ?? prev?.externalUserId ?? null,
      accessTokenEnc: input.accessTokenEnc ?? prev?.accessTokenEnc ?? null,
      refreshTokenEnc: input.refreshTokenEnc ?? prev?.refreshTokenEnc ?? null,
      apiKeyEnc: input.apiKeyEnc ?? prev?.apiKeyEnc ?? null,
      expiresAt:
        input.expiresAt !== undefined
          ? input.expiresAt
            ? input.expiresAt.toISOString()
            : null
          : (prev?.expiresAt ?? null),
      scope: input.scope ?? prev?.scope ?? null,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      connectedAt: prev?.connectedAt ?? this.nowFn().toISOString(),
    };
    this.providerConnections.set(key, record);
    return record;
  }

  async touchProviderLastSynced(
    userId: string,
    provider: CloudIntegrationProvider,
    syncedAt: Date,
  ): Promise<void> {
    const conn = this.providerConnections.get(`${userId}:${provider}`);
    if (conn) conn.lastSyncedAt = syncedAt.toISOString();
  }

  async deleteProviderConnection(
    userId: string,
    provider: CloudIntegrationProvider,
  ): Promise<boolean> {
    return this.providerConnections.delete(`${userId}:${provider}`);
  }
}
