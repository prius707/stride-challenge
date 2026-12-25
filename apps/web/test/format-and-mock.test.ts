import { ActivitySyncPayloadSchema } from '@stride/shared';
import { describe, expect, it } from 'vitest';
import { formatMetricValue, formatRelativeSyncTime } from '../src/lib/format.js';
import { generateMockActivityEntries, type MockScenario } from '../src/lib/mock-health.js';

describe('Web formatting helpers', () => {
  it('formats relative sync times accurately', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    expect(formatRelativeSyncTime(null, now)).toBe('Never synced');
    expect(formatRelativeSyncTime('2026-12-25T11:59:35Z', now)).toBe('Synced just now');
    expect(formatRelativeSyncTime('2026-12-25T11:59:00Z', now)).toBe('Last synced 1 min ago');
    expect(formatRelativeSyncTime('2026-12-25T11:45:00Z', now)).toBe('Last synced 15 mins ago');
    expect(formatRelativeSyncTime('2026-12-25T10:00:00Z', now)).toBe('Last synced 2 hrs ago');
    expect(formatRelativeSyncTime('2026-12-23T12:00:00Z', now)).toBe('Last synced 2 days ago');
  });

  it('formats steps and distance metrics cleanly', () => {
    expect(formatMetricValue(10_500, 'steps')).toBe('10,500 steps');
    expect(formatMetricValue(5_000, 'distance_meters')).toBe('5.00 km (3.11 mi)');
  });
});

describe('Dev mock activity generator', () => {
  it('produces valid 14-day payloads matching strict ActivitySyncPayloadSchema for every scenario', () => {
    const scenarios: MockScenario[] = ['realistic', 'streak_8k', 'high_volume'];

    for (const scenario of scenarios) {
      const entries = generateMockActivityEntries(scenario, '2026-12-25');
      expect(entries).toHaveLength(14);
      expect(entries[0]!.date).toBe('2026-12-12');
      expect(entries[13]!.date).toBe('2026-12-25');

      const parsed = ActivitySyncPayloadSchema.safeParse({
        source: 'mock',
        entries,
      });
      expect(parsed.success).toBe(true);

      if (scenario === 'streak_8k') {
        expect(entries.every((e) => e.steps >= 8_000)).toBe(true);
      }
    }
  });
});
