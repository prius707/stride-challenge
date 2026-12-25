import type {
  ChallengeMetric,
  ChallengeMode,
  GroupGoalContributorEntry,
  LeaderboardEntry,
  PaginatedRankedResult,
  StreakEntry,
  TargetEntry,
} from '@stride/shared';
import { CheckCircle2, ChevronLeft, ChevronRight, Flame, Pin, Trophy } from 'lucide-react';
import type { AnyLeaderboardEntry, ChallengeTeam, FrozenStandingEntry } from '../api/types.js';
import { formatMetricShort, formatRelativeSyncTime } from '../lib/format.js';

interface LeaderboardTableProps {
  mode: ChallengeMode;
  metric: ChallengeMetric;
  isFrozen: boolean;
  data: PaginatedRankedResult<AnyLeaderboardEntry>;
  teams: ChallengeTeam[];
  currentUserId: string;
  onPageChange: (page: number) => void;
}

function isFrozenEntry(entry: AnyLeaderboardEntry): entry is FrozenStandingEntry {
  return 'primaryScore' in entry;
}

function renderPrimaryMetric(
  entry: AnyLeaderboardEntry,
  mode: ChallengeMode,
  metric: ChallengeMetric,
): string {
  if (isFrozenEntry(entry)) {
    if (mode === 'streak') {
      return `${entry.primaryScore}d best (${entry.secondaryScore}d total)`;
    }
    return formatMetricShort(entry.primaryScore, metric);
  }

  switch (mode) {
    case 'leaderboard':
      return formatMetricShort((entry as LeaderboardEntry).total, metric);
    case 'target': {
      const target = entry as TargetEntry;
      return `${formatMetricShort(target.total, metric)} (${target.progressPct}%)`;
    }
    case 'streak': {
      const streak = entry as StreakEntry;
      return `${streak.longestStreak}d best · ${streak.currentStreak}d active`;
    }
    case 'group_goal': {
      const contrib = entry as GroupGoalContributorEntry;
      return `${formatMetricShort(contrib.total, metric)} (${contrib.contributionPct}%)`;
    }
  }
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-amber-100 text-xs font-bold text-amber-800">
        #1
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-200 text-xs font-bold text-slate-700">
        #2
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-orange-100 text-xs font-bold text-orange-800">
        #3
      </span>
    );
  }
  return <span className="inline-block w-7 text-center text-sm font-semibold text-slate-500">#{rank}</span>;
}

export function LeaderboardTable({
  mode,
  metric,
  isFrozen,
  data,
  teams,
  currentUserId,
  onPageChange,
}: LeaderboardTableProps) {
  const teamNameById = new Map(teams.map((t) => [t.id, t.name]));
  const currentVisibleOnPage = data.items.some((item) => item.userId === currentUserId);

  return (
    <div className="space-y-4">
      {/* Pinned current user rank bar — always visible across 50–500 member paginated boards */}
      {data.currentUserEntry && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-semibold text-white">
              <Pin className="h-3 w-3" />
              Your Rank
            </span>
            <span className="text-lg font-bold text-emerald-950">#{data.currentUserEntry.rank}</span>
            <span className="text-sm font-medium text-emerald-900">
              {data.currentUserEntry.displayName}
            </span>
            {!currentVisibleOnPage && (
              <span className="rounded bg-white/80 px-2 py-0.5 text-xs text-emerald-800">
                Pinned from another page
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-semibold text-emerald-950">
              {renderPrimaryMetric(data.currentUserEntry, mode, metric)}
            </span>
            <span className="text-xs text-emerald-700">
              {formatRelativeSyncTime(data.currentUserEntry.lastSyncedAt)}
            </span>
          </div>
        </div>
      )}

      {/* Paginated table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Rank</th>
                <th className="px-4 py-3">Member</th>
                {!isFrozen && mode === 'target' && <th className="px-4 py-3">Progress</th>}
                {!isFrozen && mode === 'streak' && (
                  <>
                    <th className="px-4 py-3">Current Streak</th>
                    <th className="px-4 py-3">Longest</th>
                    <th className="px-4 py-3">Qualifying Days</th>
                  </>
                )}
                {!isFrozen && mode === 'leaderboard' && <th className="px-4 py-3">Active Days</th>}
                {!isFrozen && mode === 'group_goal' && <th className="px-4 py-3">Share</th>}
                {isFrozen && mode === 'target' && <th className="px-4 py-3">Status</th>}
                <th className="px-4 py-3 text-right">
                  {mode === 'streak' && isFrozen
                    ? 'Best / Qualifying'
                    : metric === 'steps'
                      ? 'Steps'
                      : 'Distance'}
                </th>
                <th className="px-4 py-3 text-right">Sync Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No participants have joined this challenge yet.
                  </td>
                </tr>
              ) : (
                data.items.map((entry) => {
                  const isMe = entry.userId === currentUserId;
                  const teamName = entry.teamId ? teamNameById.get(entry.teamId) : null;

                  return (
                    <tr
                      key={entry.userId}
                      className={isMe ? 'bg-emerald-50/50' : 'hover:bg-slate-50/80'}
                    >
                      <td className="whitespace-nowrap px-4 py-3">
                        <RankBadge rank={entry.rank} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-slate-900">{entry.displayName}</span>
                          {isMe && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                              You
                            </span>
                          )}
                          {teamName && (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                              {teamName}
                            </span>
                          )}
                        </div>
                      </td>

                      {!isFrozen && mode === 'target' && (
                        <td className="px-4 py-3">
                          {(() => {
                            const target = entry as TargetEntry;
                            return (
                              <div className="min-w-[160px] space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-slate-700">
                                    {target.progressPct}%
                                  </span>
                                  {target.completed && (
                                    <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      Hit {target.completedOnDate}
                                    </span>
                                  )}
                                </div>
                                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                                  <div
                                    className={`h-full rounded-full ${
                                      target.completed ? 'bg-emerald-500' : 'bg-sky-500'
                                    }`}
                                    style={{ width: `${Math.min(100, target.progressPct)}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })()}
                        </td>
                      )}

                      {!isFrozen && mode === 'streak' && (
                        <>
                          {(() => {
                            const streak = entry as StreakEntry;
                            return (
                              <>
                                <td className="whitespace-nowrap px-4 py-3">
                                  <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                                    <Flame
                                      className={`h-4 w-4 ${
                                        streak.currentStreak > 0
                                          ? 'text-orange-500'
                                          : 'text-slate-300'
                                      }`}
                                    />
                                    {streak.currentStreak}d
                                  </span>
                                  {streak.todayQualified ? (
                                    <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                                      Today hit
                                    </span>
                                  ) : (
                                    streak.currentStreak > 0 && (
                                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                                        Today open
                                      </span>
                                    )
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-700">
                                  {streak.longestStreak}d
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                                  {streak.qualifyingDays}d
                                </td>
                              </>
                            );
                          })()}
                        </>
                      )}

                      {!isFrozen && mode === 'leaderboard' && (
                        <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                          {(entry as LeaderboardEntry).activeDays}d
                        </td>
                      )}

                      {!isFrozen && mode === 'group_goal' && (
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-700">
                          {(entry as GroupGoalContributorEntry).contributionPct}%
                        </td>
                      )}

                      {isFrozen && mode === 'target' && (
                        <td className="whitespace-nowrap px-4 py-3">
                          {(entry as FrozenStandingEntry).completed ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                              <Trophy className="h-3 w-3" />
                              Completed
                            </span>
                          ) : (
                            <span className="text-xs text-slate-500">In progress</span>
                          )}
                        </td>
                      )}

                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">
                        {isFrozenEntry(entry)
                          ? mode === 'streak'
                            ? `${entry.primaryScore}d / ${entry.secondaryScore}d`
                            : formatMetricShort(entry.primaryScore, metric)
                          : formatMetricShort((entry as LeaderboardEntry).total, metric)}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3 text-right text-xs text-slate-500">
                        {formatRelativeSyncTime(entry.lastSyncedAt)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination footer */}
        {data.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <span>
              Page <strong>{data.page}</strong> of <strong>{data.totalPages}</strong> (
              {data.totalItems} members)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={data.page <= 1}
                onClick={() => onPageChange(data.page - 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>
              <button
                type="button"
                disabled={data.page >= data.totalPages}
                onClick={() => onPageChange(data.page + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
