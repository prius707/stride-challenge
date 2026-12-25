import { assignDenseRanks, roundTo } from './helpers.js';
import { rankLeaderboardEntries } from './leaderboard.js';
import { rankStreakEntries } from './streak.js';
import { rankTargetEntries } from './target.js';
import type {
  ChallengeTeamInput,
  TeamScoreInput,
  TeamScoringResult,
  TeamStanding,
} from './types.js';

/**
 * Scores Teams / Departments fairly by averaging across ALL enrolled members
 * of each team (`SUM / COUNT`), so uneven team sizes (e.g. 5 vs. 10 members)
 * compete on equal footing and inactive members cannot be silently omitted.
 *
 * Empty teams (0 members) are excluded from ranked standings and returned in `emptyTeams`.
 */
export function scoreTeams(input: TeamScoreInput): TeamScoringResult {
  const validTeamIds = new Set(input.teams.map((t) => t.id));
  const membersByTeam = new Map<string, string[]>();
  for (const team of input.teams) {
    membersByTeam.set(team.id, []);
  }

  let unassignedParticipantCount = 0;
  for (const participant of input.participants) {
    if (participant.teamId && validTeamIds.has(participant.teamId)) {
      membersByTeam.get(participant.teamId)!.push(participant.userId);
    } else {
      unassignedParticipantCount += 1;
    }
  }

  const emptyTeams: ChallengeTeamInput[] = [];
  const populatedTeams: ChallengeTeamInput[] = [];
  for (const team of input.teams) {
    if ((membersByTeam.get(team.id)?.length ?? 0) === 0) {
      emptyTeams.push(team);
    } else {
      populatedTeams.push(team);
    }
  }

  if (input.mode === 'streak') {
    if (!input.targetValue || input.targetValue <= 0) {
      throw new RangeError('targetValue (dailyTarget) is required for team streak scoring');
    }
    const referenceDate = input.referenceDate ?? input.endDate;
    const streakEntries = rankStreakEntries({
      participants: input.participants,
      activities: input.activities,
      startDate: input.startDate,
      endDate: input.endDate,
      metric: input.metric,
      dailyTarget: input.targetValue,
      referenceDate,
      isChallengeFinalized: input.isChallengeFinalized,
    });
    const entryByUser = new Map(streakEntries.map((entry) => [entry.userId, entry]));

    const computed = populatedTeams.map((team) => {
      const memberIds = membersByTeam.get(team.id)!;
      const memberCount = memberIds.length;
      let teamTotal = 0;
      let qualifyingDaysSum = 0;
      let longestStreakSum = 0;

      for (const userId of memberIds) {
        const entry = entryByUser.get(userId);
        if (entry) {
          teamTotal += entry.total;
          qualifyingDaysSum += entry.qualifyingDays;
          longestStreakSum += entry.longestStreak;
        }
      }

      const averageQualifyingDays = roundTo(qualifyingDaysSum / memberCount, 1);
      const averageLongestStreak = roundTo(longestStreakSum / memberCount, 1);
      const averageMetricTotal = roundTo(teamTotal / memberCount, 1);

      return {
        teamId: team.id,
        name: team.name,
        memberCount,
        teamTotal,
        averageScore: averageQualifyingDays,
        averageMetricTotal,
        averageQualifyingDays,
        averageLongestStreak,
      };
    });

    computed.sort((a, b) => {
      if (b.averageQualifyingDays !== a.averageQualifyingDays) {
        return b.averageQualifyingDays - a.averageQualifyingDays;
      }
      if (b.averageLongestStreak !== a.averageLongestStreak) {
        return b.averageLongestStreak - a.averageLongestStreak;
      }
      if (b.averageMetricTotal !== a.averageMetricTotal) {
        return b.averageMetricTotal - a.averageMetricTotal;
      }
      const nameCmp = a.name.localeCompare(b.name);
      if (nameCmp !== 0) return nameCmp;
      return a.teamId.localeCompare(b.teamId);
    });

    const standings: TeamStanding[] = assignDenseRanks(
      computed,
      (prev, curr) =>
        prev.averageQualifyingDays === curr.averageQualifyingDays &&
        prev.averageLongestStreak === curr.averageLongestStreak &&
        prev.averageMetricTotal === curr.averageMetricTotal,
    );

    return { standings, emptyTeams, unassignedParticipantCount };
  }

  // `leaderboard`, `target`, and `group_goal` all score teams by fair average metric per member.
  const leaderboardEntries = rankLeaderboardEntries({
    participants: input.participants,
    activities: input.activities,
    startDate: input.startDate,
    endDate: input.endDate,
    metric: input.metric,
  });
  const totalByUser = new Map(leaderboardEntries.map((entry) => [entry.userId, entry.total]));

  let completedByUser: Map<string, boolean> | null = null;
  if (input.mode === 'target') {
    if (!input.targetValue || input.targetValue <= 0) {
      throw new RangeError('targetValue is required for team target scoring');
    }
    const targetEntries = rankTargetEntries({
      participants: input.participants,
      activities: input.activities,
      startDate: input.startDate,
      endDate: input.endDate,
      metric: input.metric,
      targetValue: input.targetValue,
    });
    completedByUser = new Map(targetEntries.map((entry) => [entry.userId, entry.completed]));
  }

  const computed = populatedTeams.map((team) => {
    const memberIds = membersByTeam.get(team.id)!;
    const memberCount = memberIds.length;
    let teamTotal = 0;
    let completedMemberCount = 0;

    for (const userId of memberIds) {
      teamTotal += totalByUser.get(userId) ?? 0;
      if (completedByUser?.get(userId)) {
        completedMemberCount += 1;
      }
    }

    const averageScore = roundTo(teamTotal / memberCount, 1);

    const base = {
      teamId: team.id,
      name: team.name,
      memberCount,
      teamTotal,
      averageScore,
      averageMetricTotal: averageScore,
    };

    if (input.mode === 'target') {
      return {
        ...base,
        completedMemberCount,
        completionRatePct: roundTo((completedMemberCount / memberCount) * 100, 1),
      };
    }

    return base;
  });

  computed.sort((a, b) => {
    if (b.averageScore !== a.averageScore) return b.averageScore - a.averageScore;
    if (b.teamTotal !== a.teamTotal) return b.teamTotal - a.teamTotal;
    const nameCmp = a.name.localeCompare(b.name);
    if (nameCmp !== 0) return nameCmp;
    return a.teamId.localeCompare(b.teamId);
  });

  // Equal `averageScore` always shares the same rank so larger teams do not outrank
  // smaller teams solely due to raw headcount.
  const standings: TeamStanding[] = assignDenseRanks(
    computed,
    (prev, curr) => prev.averageScore === curr.averageScore,
  );

  return { standings, emptyTeams, unassignedParticipantCount };
}
