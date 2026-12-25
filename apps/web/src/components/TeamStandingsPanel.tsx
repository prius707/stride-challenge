import type { ChallengeMetric, ChallengeMode, TeamScoringResult } from '@stride/shared';
import { Users } from 'lucide-react';
import { formatMetricShort } from '../lib/format.js';

interface TeamStandingsPanelProps {
  mode: ChallengeMode;
  metric: ChallengeMetric;
  teams: TeamScoringResult;
  myTeamId: string | null;
}

export function TeamStandingsPanel({
  mode,
  metric,
  teams,
  myTeamId,
}: TeamStandingsPanelProps) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900">
        <strong>Fair Team Scoring:</strong> Teams are ranked by{' '}
        <strong>{mode === 'streak' ? 'average qualifying days' : 'average per member'}</strong>{' '}
        across all enrolled members so uneven departments (e.g., 5 vs. 10 people) compete fairly.
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Rank</th>
                <th className="px-4 py-3">Team / Department</th>
                <th className="px-4 py-3">Members</th>
                {mode === 'target' && <th className="px-4 py-3">Completion Rate</th>}
                {mode === 'streak' && <th className="px-4 py-3">Avg Longest Streak</th>}
                <th className="px-4 py-3 text-right">Team Total</th>
                <th className="px-4 py-3 text-right">
                  {mode === 'streak' ? 'Avg Qualifying Days' : 'Avg / Member'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {teams.standings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No teams have enrolled members yet. Pick a team above to start competing!
                  </td>
                </tr>
              ) : (
                teams.standings.map((team) => {
                  const isMyTeam = team.teamId === myTeamId;
                  return (
                    <tr
                      key={team.teamId}
                      className={isMyTeam ? 'bg-emerald-50/50' : 'hover:bg-slate-50/80'}
                    >
                      <td className="whitespace-nowrap px-4 py-3 font-bold text-slate-700">
                        #{team.rank}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{team.name}</span>
                          {isMyTeam && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                              Your Team
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5 text-slate-400" />
                          {team.memberCount}
                        </span>
                      </td>
                      {mode === 'target' && (
                        <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                          {team.completedMemberCount ?? 0}/{team.memberCount} (
                          {team.completionRatePct ?? 0}%)
                        </td>
                      )}
                      {mode === 'streak' && (
                        <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                          {team.averageLongestStreak ?? 0}d
                        </td>
                      )}
                      <td className="whitespace-nowrap px-4 py-3 text-right text-slate-600">
                        {mode === 'streak'
                          ? `${team.teamTotal}d`
                          : formatMetricShort(team.teamTotal, metric)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-bold text-slate-900">
                        {mode === 'streak'
                          ? `${team.averageScore}d`
                          : formatMetricShort(team.averageScore, metric)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(teams.emptyTeams.length > 0 || teams.unassignedParticipantCount > 0) && (
        <div className="flex flex-wrap gap-4 text-xs text-slate-500">
          {teams.emptyTeams.length > 0 && (
            <span>
              Empty teams (excluded until someone joins):{' '}
              {teams.emptyTeams.map((t) => t.name).join(', ')}
            </span>
          )}
          {teams.unassignedParticipantCount > 0 && (
            <span>{teams.unassignedParticipantCount} participant(s) not yet assigned to a team</span>
          )}
        </div>
      )}
    </div>
  );
}
