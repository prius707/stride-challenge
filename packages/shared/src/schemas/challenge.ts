import { z } from 'zod';
import {
  CHALLENGE_METRICS,
  CHALLENGE_MODES,
  DEFAULT_GRACE_PERIOD_HOURS,
  DEFAULT_LEADERBOARD_PAGE_SIZE,
  MAX_CHALLENGE_DURATION_DAYS,
  MAX_DAILY_DISTANCE_METERS,
  MAX_DAILY_STEPS,
  MAX_GRACE_PERIOD_HOURS,
  MAX_LEADERBOARD_PAGE_SIZE,
  MIN_GRACE_PERIOD_HOURS,
} from '../constants.js';
import { diffCalendarDays } from '../dates.js';
import { CalendarDateSchema } from './activity.js';

export const ChallengeModeSchema = z.enum(CHALLENGE_MODES);
export const ChallengeMetricSchema = z.enum(CHALLENGE_METRICS);

export const CreateChallengeSchema = z
  .strictObject({
    title: z.string().trim().min(3).max(100),
    description: z.string().trim().max(500).nullable().optional(),
    mode: ChallengeModeSchema,
    metric: ChallengeMetricSchema,
    startDate: CalendarDateSchema,
    endDate: CalendarDateSchema,
    gracePeriodHours: z
      .number()
      .int()
      .min(MIN_GRACE_PERIOD_HOURS)
      .max(MAX_GRACE_PERIOD_HOURS)
      .default(DEFAULT_GRACE_PERIOD_HOURS),
    targetValue: z.number().int().positive().nullable().optional(),
    isTeamBased: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    const durationDays = diffCalendarDays(data.startDate, data.endDate);
    if (durationDays < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'endDate must be on or after startDate',
      });
    } else if (durationDays > MAX_CHALLENGE_DURATION_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: `Challenge duration cannot exceed ${MAX_CHALLENGE_DURATION_DAYS} days`,
      });
    }

    if (data.mode === 'leaderboard') {
      if (data.targetValue !== undefined && data.targetValue !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['targetValue'],
          message: 'targetValue must be omitted or null for leaderboard challenges',
        });
      }
      return;
    }

    if (data.targetValue === undefined || data.targetValue === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetValue'],
        message: `targetValue is required for "${data.mode}" challenges`,
      });
      return;
    }

    if (data.mode === 'streak') {
      const dailyLimit =
        data.metric === 'steps' ? MAX_DAILY_STEPS : MAX_DAILY_DISTANCE_METERS;
      if (data.targetValue > dailyLimit) {
        ctx.addIssue({
          code: 'custom',
          path: ['targetValue'],
          message: `Daily streak target cannot exceed ${dailyLimit} ${data.metric}`,
        });
      }
    }
  });

export type CreateChallengeRequest = z.infer<typeof CreateChallengeSchema>;

export const CreateTeamSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});

export type CreateTeamRequest = z.infer<typeof CreateTeamSchema>;

export const JoinChallengeSchema = z.strictObject({
  joinCode: z.string().trim().min(4).max(32),
  teamId: z.uuid().nullable().optional(),
});

export type JoinChallengeRequest = z.infer<typeof JoinChallengeSchema>;

export const LeaderboardQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LEADERBOARD_PAGE_SIZE)
    .default(DEFAULT_LEADERBOARD_PAGE_SIZE),
});

export type LeaderboardQuery = z.infer<typeof LeaderboardQuerySchema>;
