import { formatLocalCalendarDate } from '@stride/shared';
import {
  ArrowLeft,
  Calendar,
  Check,
  Clock,
  Copy,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Trophy,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { ChallengeDetailResponse, ChallengeLeaderboardResponse } from '../api/types.js';
import { LeaderboardTable } from '../components/LeaderboardTable.js';
import { TeamStandingsPanel } from '../components/TeamStandingsPanel.js';
import { useAuth } from '../context/AuthContext.js';
import {
  formatChallengeMode,
  formatLifecycleBadge,
  formatMetricValue,
} from '../lib/format.js';

export function ChallengeDetailPage() {
  const { challengeId } = useParams<{ challengeId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<ChallengeDetailResponse | null>(null);
  const [board, setBoard] = useState<ChallengeLeaderboardResponse | null>(null);
  const [page, setPage] = useState(1);
  const [activeView, setActiveView] = useState<'individual' | 'teams'>('individual');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [copiedCode, setCopiedCode] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [teamActionError, setTeamActionError] = useState<string | null>(null);

  const loadChallenge = useCallback(
    async (targetPage: number) => {
      if (!challengeId) return;
      setLoading(true);
      setError(null);
      try {
        const localDate = formatLocalCalendarDate(new Date());
        const [detailRes, boardRes] = await Promise.all([
          api.getChallenge(challengeId),
          api.getLeaderboard(challengeId, { page: targetPage, pageSize: 25, localDate }),
        ]);
        setDetail(detailRes);
        setBoard(boardRes);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load challenge');
      } finally {
        setLoading(false);
      }
    },
    [challengeId],
  );

  useEffect(() => {
    void loadChallenge(page);
  }, [loadChallenge, page]);

  async function handleCopyJoinCode() {
    if (!detail) return;
    await navigator.clipboard.writeText(detail.challenge.joinCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  }

  async function handleSwitchTeam(teamId: string) {
    if (!challengeId) return;
    setTeamActionError(null);
    try {
      await api.assignTeam(challengeId, teamId || null);
      await loadChallenge(page);
    } catch (err) {
      setTeamActionError(err instanceof ApiError ? err.message : 'Could not update team');
    }
  }

  async function handleAddTeam(event: FormEvent) {
    event.preventDefault();
    if (!challengeId || !newTeamName.trim()) return;
    setTeamActionError(null);
    try {
      await api.createTeam(challengeId, newTeamName.trim());
      setNewTeamName('');
      await loadChallenge(page);
    } catch (err) {
      setTeamActionError(err instanceof ApiError ? err.message : 'Could not create team');
    }
  }

  async function handleLeave() {
    if (!challengeId) return;
    if (!window.confirm('Leave this challenge? You can rejoin with the code before it locks.')) {
      return;
    }
    try {
      await api.leaveChallenge(challengeId);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not leave challenge');
    }
  }

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white" />
        <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white" />
      </div>
    );
  }

  if (error || !detail || !board || !user) {
    return (
      <div className="space-y-4">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900">
          <ArrowLeft className="h-4 w-4" />
          Back to Challenges
        </Link>
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error ?? 'Challenge not found'}
        </div>
      </div>
    );
  }

  const { challenge, lifecycle, teams, currentMembership } = detail;
  const badge = formatLifecycleBadge(lifecycle.state);
  const canManageTeams = currentMembership.role === 'organizer' || user.role === 'admin';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Challenges
        </Link>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadChallenge(page)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleLeave()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Leave
          </button>
        </div>
      </div>

      {/* Challenge Header Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                {formatChallengeMode(challenge.mode)}
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
              >
                {badge.label}
              </span>
              {challenge.isTeamBased && (
                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                  Team Mode
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{challenge.title}</h1>
            {challenge.description && (
              <p className="text-sm text-slate-600">{challenge.description}</p>
            )}
          </div>

          {/* Shareable Join Code */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Join Code
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              <code className="font-mono text-sm font-bold text-slate-900">
                {challenge.joinCode}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyJoinCode()}
                className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:text-emerald-700"
                title="Copy join code"
              >
                {copiedCode ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-slate-400" />
            {challenge.startDate} to {challenge.endDate}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-slate-400" />
            {challenge.gracePeriodHours}h sync grace period
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-slate-400" />
            {detail.memberCount} {detail.memberCount === 1 ? 'member' : 'members'}
          </span>
          {challenge.targetValue && (
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
              <Trophy className="h-3.5 w-3.5 text-amber-500" />
              Goal: {formatMetricValue(challenge.targetValue, challenge.metric)}
              {challenge.mode === 'streak' ? ' / day' : ''}
            </span>
          )}
        </div>

        {/* Lifecycle banners */}
        {lifecycle.state === 'grace_period' && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <Clock className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <strong>Sync Grace Period Active:</strong> Challenge dates ended, but participants can
              still backfill sync until{' '}
              <strong>{new Date(lifecycle.lockAtUtc).toLocaleString()}</strong> before final
              standings lock.
            </span>
          </div>
        )}

        {board.isFrozen && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-300 bg-slate-100 px-3.5 py-2.5 text-xs text-slate-800">
            <Lock className="h-4 w-4 shrink-0 text-slate-600" />
            <span>
              <strong>Final Results Locked:</strong> The sync grace period has closed and podium
              standings are frozen.
            </span>
          </div>
        )}

        {/* Team picker & organizer Add Team */}
        {challenge.isTeamBased && !lifecycle.isLocked && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-slate-700">Your Team:</label>
              <select
                value={currentMembership.teamId ?? ''}
                onChange={(e) => void handleSwitchTeam(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
              >
                <option value="">Unassigned</option>
                {teams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </div>

            {canManageTeams && (
              <form onSubmit={(e) => void handleAddTeam(e)} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="New team name"
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={!newTeamName.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Team
                </button>
              </form>
            )}
          </div>
        )}
        {teamActionError && <p className="mt-2 text-xs text-rose-600">{teamActionError}</p>}
      </div>

      {/* Group Goal Progress Bar */}
      {board.groupGoalSummary && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                Collective Group Progress
              </div>
              <div className="mt-1 text-2xl font-bold text-slate-900">
                {formatMetricValue(board.groupGoalSummary.groupTotal, challenge.metric)}{' '}
                <span className="text-sm font-normal text-slate-500">
                  / {formatMetricValue(board.groupGoalSummary.targetValue, challenge.metric)}
                </span>
              </div>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                board.groupGoalSummary.isAchieved
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {board.groupGoalSummary.isAchieved
                ? 'Milestone Achieved!'
                : `${board.groupGoalSummary.progressPct}% Complete`}
            </span>
          </div>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, board.groupGoalSummary.progressPct)}%` }}
            />
          </div>
          {!board.groupGoalSummary.isAchieved && (
            <p className="mt-2 text-xs text-slate-600">
              {formatMetricValue(board.groupGoalSummary.remaining, challenge.metric)} remaining
              across {board.groupGoalSummary.participantCount} participants.
            </p>
          )}
        </div>
      )}

      {/* Individual vs Team Standings Toggle */}
      {challenge.isTeamBased && board.teams && (
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 text-xs font-semibold shadow-2xs">
          <button
            type="button"
            onClick={() => setActiveView('individual')}
            className={`rounded-lg px-4 py-2 transition-colors ${
              activeView === 'individual'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Individual Standings
          </button>
          <button
            type="button"
            onClick={() => setActiveView('teams')}
            className={`rounded-lg px-4 py-2 transition-colors ${
              activeView === 'teams'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Team Averages ({board.teams.standings.length})
          </button>
        </div>
      )}

      {/* Active View */}
      {activeView === 'teams' && board.teams ? (
        <TeamStandingsPanel
          mode={challenge.mode}
          metric={challenge.metric}
          teams={board.teams}
          myTeamId={currentMembership.teamId}
        />
      ) : (
        <LeaderboardTable
          mode={challenge.mode}
          metric={challenge.metric}
          isFrozen={board.isFrozen}
          data={board.leaderboard}
          teams={teams}
          currentUserId={user.id}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}
