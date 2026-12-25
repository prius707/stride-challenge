import type { ChallengeMetric, ChallengeMode } from '../constants.js';

export interface ActivitySample {
  userId: string;
  activityDate: string;
  steps: number;
  distanceMeters: number;
}

export interface ChallengeParticipant {
  userId: string;
  displayName: string;
  teamId: string | null;
  joinedAt: string;
  lastSyncedAt: string | null;
}

export interface ChallengeTeamInput {
  id: string;
  name: string;
}

export interface PaginationOptions {
  page?: number;
  pageSize?: number;
}

export interface PaginatedRankedResult<T extends { userId: string }> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  currentUserEntry: T | null;
}

export interface BaseRankedEntry {
  rank: number;
  userId: string;
  displayName: string;
  teamId: string | null;
  joinedAt: string;
  lastSyncedAt: string | null;
}

export interface LeaderboardEntry extends BaseRankedEntry {
  total: number;
  activeDays: number;
}

export interface TargetEntry extends BaseRankedEntry {
  total: number;
  targetValue: number;
  progressPct: number;
  remaining: number;
  completed: boolean;
  completedOnDate: string | null;
}

export interface StreakEntry extends BaseRankedEntry {
  dailyTarget: number;
  currentStreak: number;
  longestStreak: number;
  qualifyingDays: number;
  todayQualified: boolean;
  total: number;
}

export interface GroupGoalContributorEntry extends BaseRankedEntry {
  total: number;
  contributionPct: number;
}

export interface GroupGoalSummary {
  groupTotal: number;
  targetValue: number;
  progressPct: number;
  remaining: number;
  isAchieved: boolean;
  participantCount: number;
}

export interface GroupGoalScoreResult {
  summary: GroupGoalSummary;
  contributors: PaginatedRankedResult<GroupGoalContributorEntry>;
}

export interface TeamStanding {
  rank: number;
  teamId: string;
  name: string;
  memberCount: number;
  teamTotal: number;
  averageScore: number;
  averageMetricTotal: number;
  completedMemberCount?: number;
  completionRatePct?: number;
  averageQualifyingDays?: number;
  averageLongestStreak?: number;
}

export interface TeamScoringResult {
  standings: TeamStanding[];
  emptyTeams: ChallengeTeamInput[];
  unassignedParticipantCount: number;
}

export interface BaseChallengeScoreInput {
  participants: readonly ChallengeParticipant[];
  activities: readonly ActivitySample[];
  startDate: string;
  endDate: string;
  metric: ChallengeMetric;
  currentUserId?: string | null;
  pagination?: PaginationOptions;
}

export interface TeamScoreInput {
  mode: ChallengeMode;
  teams: readonly ChallengeTeamInput[];
  participants: readonly ChallengeParticipant[];
  activities: readonly ActivitySample[];
  startDate: string;
  endDate: string;
  metric: ChallengeMetric;
  targetValue?: number;
  referenceDate?: string;
  isChallengeFinalized?: boolean;
}
