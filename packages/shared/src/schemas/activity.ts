import { z } from 'zod';
import {
  ACTIVITY_SOURCES,
  MAX_DAILY_DISTANCE_METERS,
  MAX_DAILY_STEPS,
  SYNC_BACKFILL_DAYS,
} from '../constants.js';
import { isValidCalendarDate } from '../dates.js';

export const CalendarDateSchema = z
  .string()
  .refine(isValidCalendarDate, 'Date must be a valid calendar date in YYYY-MM-DD format');

export const ActivitySourceSchema = z.enum(ACTIVITY_SOURCES);

/**
 * Strict wire format for a single daily summary leaving a mobile device.
 * `.strictObject()` guarantees any unexpected health/device metadata
 * (heart rate, timestamps, GPS, device model) is rejected immediately.
 */
export const DailyActivityEntrySchema = z.strictObject({
  date: CalendarDateSchema,
  steps: z.number().int().min(0).max(MAX_DAILY_STEPS),
  distance_meters: z.number().int().min(0).max(MAX_DAILY_DISTANCE_METERS),
});

export type DailyActivityEntry = z.infer<typeof DailyActivityEntrySchema>;

/**
 * Strict 14-day backfill sync payload accepted by `POST /api/v1/activity/sync`.
 */
export const ActivitySyncPayloadSchema = z
  .strictObject({
    source: ActivitySourceSchema,
    entries: z.array(DailyActivityEntrySchema).min(1).max(SYNC_BACKFILL_DAYS),
  })
  .superRefine((payload, ctx) => {
    const seenDates = new Set<string>();
    payload.entries.forEach((entry, index) => {
      if (seenDates.has(entry.date)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', index, 'date'],
          message: `Duplicate activity date "${entry.date}" in sync batch`,
        });
      }
      seenDates.add(entry.date);
    });
  });

export type ActivitySyncPayload = z.infer<typeof ActivitySyncPayloadSchema>;

/**
 * Strict 7-column database representation of `daily_activity`.
 */
export const DailyActivityRowSchema = z.strictObject({
  id: z.uuid(),
  user_id: z.uuid(),
  activity_date: CalendarDateSchema,
  steps: z.number().int().min(0).max(MAX_DAILY_STEPS),
  distance_meters: z.number().int().min(0).max(MAX_DAILY_DISTANCE_METERS),
  source: ActivitySourceSchema,
  synced_at: z.iso.datetime({ offset: true }),
});

export type DailyActivityRow = z.infer<typeof DailyActivityRowSchema>;
