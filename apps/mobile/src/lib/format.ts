import type { ChallengeMetric, ChallengeMode } from '@stride/shared';

export function formatSteps(steps: number): string {
  return Math.round(steps).toLocaleString('en-US');
}

export function formatDistanceKm(meters: number): string {
  return `${(meters / 1_000).toFixed(2)} km`;
}

export function formatMetricValue(value: number, metric: ChallengeMetric): string {
  if (metric === 'steps') {
    return `${Math.round(value).toLocaleString('en-US')} steps`;
  }
  return formatDistanceKm(value);
}

export function formatChallengeMode(mode: ChallengeMode): string {
  switch (mode) {
    case 'leaderboard':
      return 'Leaderboard';
    case 'target':
      return 'Target Goal';
    case 'streak':
      return 'Daily Streak';
    case 'group_goal':
      return 'Group Goal';
  }
}

export function formatRelativeSyncTime(
  isoTimestamp: string | null,
  now: Date = new Date(),
): string {
  if (!isoTimestamp) return 'Never synced';
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return 'Never synced';

  const diffMins = Math.floor(Math.max(0, now.getTime() - parsed.getTime()) / 60_000);
  if (diffMins < 1) return 'Synced just now';
  if (diffMins === 1) return 'Last synced 1 min ago';
  if (diffMins < 60) return `Last synced ${diffMins} mins ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours === 1) return 'Last synced 1 hr ago';
  if (diffHours < 24) return `Last synced ${diffHours} hrs ago`;

  const diffDays = Math.floor(diffHours / 24);
  return diffDays === 1 ? 'Last synced 1 day ago' : `Last synced ${diffDays} days ago`;
}
