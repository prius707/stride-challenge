import type { ChallengeLifecycleState, ChallengeMetric, ChallengeMode } from '@stride/shared';

const numberFormatter = new Intl.NumberFormat('en-US');
const decimalFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});

export function formatSteps(steps: number): string {
  return `${numberFormatter.format(Math.round(steps))} steps`;
}

export function formatDistanceMeters(meters: number): string {
  const km = meters / 1_000;
  const mi = meters / 1_609.344;
  return `${km.toFixed(2)} km (${mi.toFixed(2)} mi)`;
}

export function formatMetricValue(value: number, metric: ChallengeMetric): string {
  if (metric === 'steps') {
    return `${decimalFormatter.format(value)} steps`;
  }
  return formatDistanceMeters(value);
}

export function formatMetricShort(value: number, metric: ChallengeMetric): string {
  if (metric === 'steps') {
    return decimalFormatter.format(value);
  }
  return `${(value / 1_000).toFixed(2)} km`;
}

export function formatRelativeSyncTime(
  isoTimestamp: string | null,
  now: Date = new Date(),
): string {
  if (!isoTimestamp) return 'Never synced';

  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return 'Never synced';

  const diffMs = Math.max(0, now.getTime() - parsed.getTime());
  const diffMins = Math.floor(diffMs / 60_000);

  if (diffMins < 1) return 'Synced just now';
  if (diffMins === 1) return 'Last synced 1 min ago';
  if (diffMins < 60) return `Last synced ${diffMins} mins ago`;

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours === 1) return 'Last synced 1 hr ago';
  if (diffHours < 24) return `Last synced ${diffHours} hrs ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Last synced 1 day ago';
  return `Last synced ${diffDays} days ago`;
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

export function formatLifecycleBadge(state: ChallengeLifecycleState): {
  label: string;
  className: string;
} {
  switch (state) {
    case 'active':
      return {
        label: 'Active',
        className: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      };
    case 'grace_period':
      return {
        label: 'Sync Grace Period',
        className: 'bg-amber-100 text-amber-800 border-amber-200',
      };
    case 'upcoming':
      return {
        label: 'Upcoming',
        className: 'bg-sky-100 text-sky-800 border-sky-200',
      };
    case 'finalized':
      return {
        label: 'Final Results Locked',
        className: 'bg-slate-200 text-slate-700 border-slate-300',
      };
  }
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
