import {
  Calendar,
  Flame,
  Footprints,
  PlusCircle,
  Target,
  Trophy,
  UserPlus,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { DailyActivityRow, UserChallengeItem } from '../api/types.js';
import { useAuth } from '../context/AuthContext.js';
import {
  formatChallengeMode,
  formatDistanceMeters,
  formatLifecycleBadge,
  formatMetricShort,
  formatRelativeSyncTime,
  formatSteps,
} from '../lib/format.js';

function ModeIcon({ mode }: { mode: UserChallengeItem['challenge']['mode'] }) {
  switch (mode) {
    case 'leaderboard':
      return <Trophy className="h-4 w-4 text-amber-600" />;
    case 'target':
      return <Target className="h-4 w-4 text-sky-600" />;
    case 'streak':
      return <Flame className="h-4 w-4 text-orange-600" />;
    case 'group_goal':
      return <Users className="h-4 w-4 text-emerald-600" />;
  }
}

export function ChallengesPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [challenges, setChallenges] = useState<UserChallengeItem[]>([]);
  const [recentActivity, setRecentActivity] = useState<DailyActivityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [challengesRes, activityRes] = await Promise.all([
        api.listChallenges(),
        api.getMyActivity(),
      ]);
      setChallenges(challengesRes.challenges);
      setRecentActivity(activityRes.entries.slice(0, 14));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load challenges');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleJoin(event: FormEvent) {
    event.preventDefault();
    if (!joinCode.trim()) return;
    setJoining(true);
    setJoinError(null);
    try {
      const res = await api.joinChallenge({ joinCode: joinCode.trim().toUpperCase() });
      navigate(`/challenges/${res.challenge.id}`);
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : 'Could not join challenge');
    } finally {
      setJoining(false);
    }
  }

  const total14DaySteps = recentActivity.reduce((acc, row) => acc + row.steps, 0);
  const total14DayMeters = recentActivity.reduce((acc, row) => acc + row.distance_meters, 0);

  return (
    <div className="space-y-6">
      {/* Header + personal 14-day summary */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Your Challenges</h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Welcome back, <span className="font-medium text-slate-900">{user?.displayName}</span> ·{' '}
            {formatRelativeSyncTime(user?.lastSyncedAt ?? null)}
          </p>
        </div>

        <Link
          to="/challenges/new"
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
        >
          <PlusCircle className="h-4 w-4" />
          Create Challenge
        </Link>
      </div>

      {/* Personal summary + Join by code */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <Footprints className="h-4 w-4 text-emerald-600" />
              Your Last {recentActivity.length || 14} Synced Days
            </div>
            <Link
              to="/settings"
              className="text-xs font-semibold text-emerald-700 hover:underline"
            >
              Connect Device / Sync →
            </Link>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-4">
            <div>
              <div className="text-2xl font-bold text-slate-900">
                {formatSteps(total14DaySteps).replace(' steps', '')}
              </div>
              <div className="text-xs text-slate-500">Total Steps</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-slate-900">
                {(total14DayMeters / 1_000).toFixed(1)} km
              </div>
              <div className="text-xs text-slate-500">{formatDistanceMeters(total14DayMeters)}</div>
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleJoin(e)}
          className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <UserPlus className="h-4 w-4 text-sky-600" />
            Join a Friend&apos;s Challenge
          </div>
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="Enter join code (e.g. CH-A1B2C3D4)"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
            <button
              type="submit"
              disabled={joining || !joinCode.trim()}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-40"
            >
              {joining ? 'Joining...' : 'Join'}
            </button>
          </div>
          {joinError && <p className="mt-2 text-xs text-rose-600">{joinError}</p>}
        </form>
      </div>

      {/* Challenge list */}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="h-40 animate-pulse rounded-2xl border border-slate-200 bg-white p-5"
            />
          ))}
        </div>
      ) : challenges.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <Trophy className="mx-auto h-10 w-10 text-slate-300" />
          <h2 className="mt-3 text-base font-semibold text-slate-900">No challenges yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            Create a Leaderboard, Target, Streak, or Group Goal challenge—or enter a friend&apos;s
            join code above.
          </p>
          <Link
            to="/challenges/new"
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            <PlusCircle className="h-4 w-4" />
            Create Your First Challenge
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {challenges.map(({ challenge, lifecycle, memberCount, membership }) => {
            const badge = formatLifecycleBadge(lifecycle.state);
            return (
              <Link
                key={challenge.id}
                to={`/challenges/${challenge.id}`}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition-all hover:border-emerald-300 hover:shadow-sm"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                      <ModeIcon mode={challenge.mode} />
                      {formatChallengeMode(challenge.mode)}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>

                  <h2 className="mt-3 text-lg font-bold text-slate-900 group-hover:text-emerald-700">
                    {challenge.title}
                  </h2>
                  {challenge.description && (
                    <p className="mt-1 line-clamp-2 text-sm text-slate-600">
                      {challenge.description}
                    </p>
                  )}
                </div>

                <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-slate-400" />
                      {challenge.startDate} → {challenge.endDate}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3.5 w-3.5 text-slate-400" />
                      {memberCount} {memberCount === 1 ? 'member' : 'members'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-slate-700">
                      Metric:{' '}
                      {challenge.metric === 'steps' ? 'Steps' : 'Distance'}
                      {challenge.targetValue
                        ? ` · Goal ${formatMetricShort(challenge.targetValue, challenge.metric)}${
                            challenge.mode === 'streak' ? '/day' : ''
                          }`
                        : ''}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {challenge.isTeamBased && (
                        <span className="rounded bg-sky-100 px-1.5 py-0.5 font-semibold text-sky-800">
                          Teams
                        </span>
                      )}
                      {membership.role === 'organizer' && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                          Organizer
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
