import {
  CalendarDateSchema,
  CreateChallengeSchema,
  CreateTeamSchema,
  JoinChallengeSchema,
  LeaderboardQuerySchema,
  assignDenseRanks,
  formatUtcCalendarDate,
  getChallengeLifecycle,
  paginateRankedEntries,
  roundTo,
  scoreGroupGoal,
  scoreLeaderboard,
  scoreStreak,
  scoreTarget,
  scoreTeams,
  type ActivitySample,
  type ChallengeParticipant,
  type ChallengeTeamInput,
  type TeamScoringResult,
  type TeamStanding,
} from '@stride/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config/env.js';
import type { AppStore, FinalStandingRecord } from '../db/store-types.js';
import { createRequireAuth } from '../middleware/auth.js';
import { generateHumanCode } from '../services/crypto.js';
import { handleStoreError, sendValidationError } from './http-errors.js';

const UuidSchema = z.uuid();

const CreateChallengeWithTeamsSchema = CreateChallengeSchema.and(
  z.object({
    teamNames: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  }),
);

const AssignTeamBodySchema = z.strictObject({
  teamId: z.uuid().nullable(),
});

const ChallengeLeaderboardQuerySchema = LeaderboardQuerySchema.extend({
  localDate: CalendarDateSchema.optional(),
});

function buildFrozenTeamStandings(
  teams: readonly ChallengeTeamInput[],
  standings: readonly FinalStandingRecord[],
  mode: 'leaderboard' | 'target' | 'streak' | 'group_goal',
): TeamScoringResult {
  const validTeamIds = new Set(teams.map((t) => t.id));
  const byTeam = new Map<string, FinalStandingRecord[]>();
  for (const team of teams) {
    byTeam.set(team.id, []);
  }

  let unassignedParticipantCount = 0;
  for (const row of standings) {
    if (row.teamId && validTeamIds.has(row.teamId)) {
      byTeam.get(row.teamId)!.push(row);
    } else {
      unassignedParticipantCount += 1;
    }
  }

  const emptyTeams: ChallengeTeamInput[] = [];
  const populated: ChallengeTeamInput[] = [];
  for (const team of teams) {
    if ((byTeam.get(team.id)?.length ?? 0) === 0) {
      emptyTeams.push(team);
    } else {
      populated.push(team);
    }
  }

  const computed = populated.map((team) => {
    const rows = byTeam.get(team.id)!;
    const memberCount = rows.length;
    const primarySum = rows.reduce((acc, r) => acc + r.primaryScore, 0);
    const secondarySum = rows.reduce((acc, r) => acc + r.secondaryScore, 0);

    if (mode === 'streak') {
      const avgQualifying = roundTo(secondarySum / memberCount, 1);
      const avgLongest = roundTo(primarySum / memberCount, 1);
      return {
        teamId: team.id,
        name: team.name,
        memberCount,
        teamTotal: secondarySum,
        averageScore: avgQualifying,
        averageMetricTotal: avgQualifying,
        averageQualifyingDays: avgQualifying,
        averageLongestStreak: avgLongest,
      };
    }

    const avg = roundTo(primarySum / memberCount, 1);
    const completedCount = rows.filter((r) => r.completed).length;

    return {
      teamId: team.id,
      name: team.name,
      memberCount,
      teamTotal: primarySum,
      averageScore: avg,
      averageMetricTotal: avg,
      ...(mode === 'target'
        ? {
            completedMemberCount: completedCount,
            completionRatePct: roundTo((completedCount / memberCount) * 100, 1),
          }
        : {}),
    };
  });

  computed.sort((a, b) => {
    if (b.averageScore !== a.averageScore) return b.averageScore - a.averageScore;
    if (b.teamTotal !== a.teamTotal) return b.teamTotal - a.teamTotal;
    const nameCmp = a.name.localeCompare(b.name);
    if (nameCmp !== 0) return nameCmp;
    return a.teamId.localeCompare(b.teamId);
  });

  const rankedTeams: TeamStanding[] = assignDenseRanks(
    computed,
    (prev, curr) => prev.averageScore === curr.averageScore,
  );

  return {
    standings: rankedTeams,
    emptyTeams,
    unassignedParticipantCount,
  };
}

export function registerChallengeRoutes(
  app: FastifyInstance,
  deps: { store: AppStore; config: ApiConfig; now?: () => Date },
): void {
  const getNow = deps.now ?? (() => new Date());
  const requireAuth = createRequireAuth(deps.config, deps.store);

  app.get('/api/v1/challenges', { preHandler: [requireAuth] }, async (request) => {
    const now = getNow();
    const summaries = await deps.store.listUserChallenges(request.auth!.userId);
    return {
      challenges: summaries.map((item) => ({
        ...item,
        lifecycle: getChallengeLifecycle(item.challenge, now),
      })),
    };
  });

  app.post('/api/v1/challenges', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = CreateChallengeWithTeamsSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    const data = parsed.data;
    try {
      const created = await deps.store.createChallenge(request.auth!.userId, {
        title: data.title,
        description: data.description ?? null,
        mode: data.mode,
        metric: data.metric,
        startDate: data.startDate,
        endDate: data.endDate,
        gracePeriodHours: data.gracePeriodHours,
        targetValue: data.targetValue ?? null,
        isTeamBased: data.isTeamBased,
        joinCode: generateHumanCode(8, 'CH'),
        teamNames: data.teamNames,
      });

      return reply.code(201).send({
        ...created,
        lifecycle: getChallengeLifecycle(created.challenge, getNow()),
      });
    } catch (error) {
      return handleStoreError(reply, error);
    }
  });

  app.post('/api/v1/challenges/join', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = JoinChallengeSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, parsed.error);
    }

    try {
      const joined = await deps.store.joinChallengeByCode(
        request.auth!.userId,
        parsed.data.joinCode,
        parsed.data.teamId ?? null,
        getNow(),
      );
      return reply.code(200).send({
        ...joined,
        lifecycle: getChallengeLifecycle(joined.challenge, getNow()),
      });
    } catch (error) {
      return handleStoreError(reply, error);
    }
  });

  app.get<{ Params: { challengeId: string } }>(
    '/api/v1/challenges/:challengeId',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!UuidSchema.safeParse(request.params.challengeId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid challengeId UUID' });
      }

      const detail = await deps.store.getChallengeDetailForMember(
        request.auth!.userId,
        request.params.challengeId,
      );
      if (!detail) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: 'Challenge not found or you are not a member',
        });
      }

      return {
        challenge: detail.challenge,
        lifecycle: getChallengeLifecycle(detail.challenge, getNow()),
        teams: detail.teams,
        memberCount: detail.members.length,
        currentMembership: detail.currentMembership,
      };
    },
  );

  app.post<{ Params: { challengeId: string } }>(
    '/api/v1/challenges/:challengeId/teams',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!UuidSchema.safeParse(request.params.challengeId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid challengeId UUID' });
      }

      const parsed = CreateTeamSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      try {
        const team = await deps.store.createChallengeTeam(
          request.auth!.userId,
          request.params.challengeId,
          parsed.data.name,
        );
        return reply.code(201).send({ team });
      } catch (error) {
        return handleStoreError(reply, error);
      }
    },
  );

  app.patch<{ Params: { challengeId: string } }>(
    '/api/v1/challenges/:challengeId/team',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!UuidSchema.safeParse(request.params.challengeId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid challengeId UUID' });
      }

      const parsed = AssignTeamBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, parsed.error);
      }

      try {
        const membership = await deps.store.assignMemberTeam(
          request.auth!.userId,
          request.params.challengeId,
          parsed.data.teamId,
          getNow(),
        );
        return { membership };
      } catch (error) {
        return handleStoreError(reply, error);
      }
    },
  );

  app.delete<{ Params: { challengeId: string } }>(
    '/api/v1/challenges/:challengeId/leave',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!UuidSchema.safeParse(request.params.challengeId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid challengeId UUID' });
      }

      const left = await deps.store.leaveChallenge(
        request.auth!.userId,
        request.params.challengeId,
      );
      if (!left) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: 'You are not a member of this challenge',
        });
      }
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { challengeId: string } }>(
    '/api/v1/challenges/:challengeId/leaderboard',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      if (!UuidSchema.safeParse(request.params.challengeId).success) {
        return reply.code(400).send({ error: 'INVALID_ID', message: 'Invalid challengeId UUID' });
      }

      const parsedQuery = ChallengeLeaderboardQuerySchema.safeParse(request.query ?? {});
      if (!parsedQuery.success) {
        return sendValidationError(reply, parsedQuery.error);
      }

      const viewerId = request.auth!.userId;
      const detail = await deps.store.getChallengeDetailForMember(
        viewerId,
        request.params.challengeId,
      );
      if (!detail) {
        return reply.code(404).send({
          error: 'NOT_FOUND',
          message: 'Challenge not found or you are not a member',
        });
      }

      const now = getNow();
      const { challenge, teams, members } = detail;
      const lifecycle = getChallengeLifecycle(challenge, now);
      const pagination = {
        page: parsedQuery.data.page,
        pageSize: parsedQuery.data.pageSize,
      };

      // If challenge standings were frozen after grace period ended, serve frozen results
      // so late activity syncs never alter locked rankings.
      if (challenge.finalizedAt !== null) {
        const frozen = await deps.store.getFinalStandingsForMember(viewerId, challenge.id);
        const paginated = paginateRankedEntries(frozen, viewerId, pagination);

        const groupGoalSummary =
          challenge.mode === 'group_goal' && challenge.targetValue
            ? (() => {
                const groupTotal = frozen.reduce((acc, row) => acc + row.primaryScore, 0);
                return {
                  groupTotal,
                  targetValue: challenge.targetValue,
                  progressPct: Math.min(100, roundTo((groupTotal / challenge.targetValue) * 100, 1)),
                  remaining: Math.max(0, challenge.targetValue - groupTotal),
                  isAchieved: groupTotal >= challenge.targetValue,
                  participantCount: frozen.length,
                };
              })()
            : null;

        const teamResult = challenge.isTeamBased
          ? buildFrozenTeamStandings(
              teams.map((t) => ({ id: t.id, name: t.name })),
              frozen,
              challenge.mode,
            )
          : null;

        return {
          challenge,
          lifecycle,
          isFrozen: true,
          leaderboard: paginated,
          groupGoalSummary,
          teams: teamResult,
        };
      }

      // Live scoring path: RLS enforces viewers only read members' rows within [start_date, end_date].
      const rawActivities = await deps.store.getChallengeActivitiesForMember(
        viewerId,
        challenge.id,
        challenge.startDate,
        challenge.endDate,
      );

      const participants: ChallengeParticipant[] = members.map((m) => ({
        userId: m.userId,
        displayName: m.displayName,
        teamId: m.teamId,
        joinedAt: m.joinedAt,
        lastSyncedAt: m.lastSyncedAt,
      }));

      const activities: ActivitySample[] = rawActivities.map((row) => ({
        userId: row.user_id,
        activityDate: row.activity_date,
        steps: row.steps,
        distanceMeters: row.distance_meters,
      }));

      const referenceDate = parsedQuery.data.localDate ?? formatUtcCalendarDate(now);
      let leaderboard: unknown;
      let groupGoalSummary: unknown = null;

      switch (challenge.mode) {
        case 'leaderboard':
          leaderboard = scoreLeaderboard({
            participants,
            activities,
            startDate: challenge.startDate,
            endDate: challenge.endDate,
            metric: challenge.metric,
            currentUserId: viewerId,
            pagination,
          });
          break;
        case 'target':
          leaderboard = scoreTarget({
            participants,
            activities,
            startDate: challenge.startDate,
            endDate: challenge.endDate,
            metric: challenge.metric,
            targetValue: challenge.targetValue!,
            currentUserId: viewerId,
            pagination,
          });
          break;
        case 'streak':
          leaderboard = scoreStreak({
            participants,
            activities,
            startDate: challenge.startDate,
            endDate: challenge.endDate,
            metric: challenge.metric,
            dailyTarget: challenge.targetValue!,
            referenceDate,
            isChallengeFinalized: lifecycle.isLocked,
            currentUserId: viewerId,
            pagination,
          });
          break;
        case 'group_goal': {
          const groupResult = scoreGroupGoal({
            participants,
            activities,
            startDate: challenge.startDate,
            endDate: challenge.endDate,
            metric: challenge.metric,
            targetValue: challenge.targetValue!,
            currentUserId: viewerId,
            pagination,
          });
          leaderboard = groupResult.contributors;
          groupGoalSummary = groupResult.summary;
          break;
        }
      }

      const teamResult = challenge.isTeamBased
        ? scoreTeams({
            mode: challenge.mode,
            teams: teams.map((t) => ({ id: t.id, name: t.name })),
            participants,
            activities,
            startDate: challenge.startDate,
            endDate: challenge.endDate,
            metric: challenge.metric,
            targetValue: challenge.targetValue ?? undefined,
            referenceDate,
            isChallengeFinalized: lifecycle.isLocked,
          })
        : null;

      return {
        challenge,
        lifecycle,
        isFrozen: false,
        leaderboard,
        groupGoalSummary,
        teams: teamResult,
      };
    },
  );
}
