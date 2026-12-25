import {
  addCalendarDays,
  formatLocalCalendarDate,
  type ChallengeMetric,
  type ChallengeMode,
} from '@stride/shared';
import { Flame, Plus, Target, Trophy, Users, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';

const MODE_CARDS: Array<{
  mode: ChallengeMode;
  title: string;
  subtitle: string;
  defaultStepsTarget: number | null;
  defaultDistanceTarget: number | null;
}> = [
  {
    mode: 'leaderboard',
    title: 'Leaderboard',
    subtitle: 'Most total steps or distance over the date range.',
    defaultStepsTarget: null,
    defaultDistanceTarget: null,
  },
  {
    mode: 'target',
    title: 'Target Goal',
    subtitle: 'Everyone races to hit the same cumulative goal (e.g. 100k steps).',
    defaultStepsTarget: 100_000,
    defaultDistanceTarget: 75_000,
  },
  {
    mode: 'streak',
    title: 'Daily Streak',
    subtitle: 'Hit a daily minimum every day without breaking your chain.',
    defaultStepsTarget: 8_000,
    defaultDistanceTarget: 5_000,
  },
  {
    mode: 'group_goal',
    title: 'Group Goal',
    subtitle: 'Combine everyone’s steps or distance toward one shared milestone.',
    defaultStepsTarget: 1_000_000,
    defaultDistanceTarget: 500_000,
  },
];

export function CreateChallengePage() {
  const today = formatLocalCalendarDate(new Date());
  const twoWeeksOut = addCalendarDays(today, 13);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<ChallengeMode>('leaderboard');
  const [metric, setMetric] = useState<ChallengeMetric>('steps');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(twoWeeksOut);
  const [gracePeriodHours, setGracePeriodHours] = useState(48);
  const [targetValue, setTargetValue] = useState<string>('');
  const [isTeamBased, setIsTeamBased] = useState(false);
  const [teamDraft, setTeamDraft] = useState('');
  const [teamNames, setTeamNames] = useState<string[]>(['Engineering', 'Operations']);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  function selectMode(nextMode: ChallengeMode) {
    setMode(nextMode);
    const card = MODE_CARDS.find((c) => c.mode === nextMode)!;
    const preset = metric === 'steps' ? card.defaultStepsTarget : card.defaultDistanceTarget;
    setTargetValue(preset ? String(preset) : '');
  }

  function selectMetric(nextMetric: ChallengeMetric) {
    setMetric(nextMetric);
    const card = MODE_CARDS.find((c) => c.mode === mode)!;
    const preset = nextMetric === 'steps' ? card.defaultStepsTarget : card.defaultDistanceTarget;
    setTargetValue(preset ? String(preset) : '');
  }

  function addTeamTag() {
    const trimmed = teamDraft.trim();
    if (!trimmed || teamNames.includes(trimmed)) return;
    setTeamNames([...teamNames, trimmed]);
    setTeamDraft('');
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const parsedTarget =
        mode === 'leaderboard' ? null : Number.parseInt(targetValue.replace(/,/g, ''), 10);

      if (mode !== 'leaderboard' && (!parsedTarget || parsedTarget <= 0)) {
        setError('Please enter a positive whole number for the goal target.');
        setSubmitting(false);
        return;
      }

      const created = await api.createChallenge({
        title: title.trim(),
        description: description.trim() || null,
        mode,
        metric,
        startDate,
        endDate,
        gracePeriodHours,
        targetValue: parsedTarget,
        isTeamBased,
        teamNames: isTeamBased ? teamNames : undefined,
      });

      navigate(`/challenges/${created.challenge.id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        const firstIssue = err.issues?.[0]?.message;
        setError(firstIssue ? `${err.message}: ${firstIssue}` : err.message);
      } else {
        setError('Failed to create challenge');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Create Challenge</h1>
        <p className="mt-1 text-sm text-slate-600">
          Pick one of the 4 Stridekick-style challenge modes, configure a sync grace period, and
          share the join code with your group.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        {/* Mode Picker */}
        <div>
          <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Challenge Mode
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {MODE_CARDS.map((card) => {
              const selected = mode === card.mode;
              return (
                <button
                  key={card.mode}
                  type="button"
                  onClick={() => selectMode(card.mode)}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    selected
                      ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-200'
                      : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold text-slate-900">
                    {card.mode === 'leaderboard' && <Trophy className="h-4 w-4 text-amber-600" />}
                    {card.mode === 'target' && <Target className="h-4 w-4 text-sky-600" />}
                    {card.mode === 'streak' && <Flame className="h-4 w-4 text-orange-600" />}
                    {card.mode === 'group_goal' && <Users className="h-4 w-4 text-emerald-600" />}
                    <span className="text-sm">{card.title}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{card.subtitle}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Title & Description */}
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Title</label>
            <input
              type="text"
              required
              minLength={3}
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="January Office Step Clash"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Description (optional)
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Friendly 2-week step challenge—sync before the grace period closes!"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>
        </div>

        {/* Metric & Target */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Metric</label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['steps', 'Steps'],
                  ['distance_meters', 'Distance (m)'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => selectMetric(value)}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                    metric === value
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                      : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {mode !== 'leaderboard' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                {mode === 'streak'
                  ? `Daily Minimum (${metric === 'steps' ? 'steps/day' : 'meters/day'})`
                  : mode === 'target'
                    ? `Personal Target (${metric === 'steps' ? 'steps' : 'meters'})`
                    : `Group Milestone (${metric === 'steps' ? 'steps' : 'meters'})`}
              </label>
              <input
                type="number"
                required
                min={1}
                value={targetValue}
                onChange={(e) => setTargetValue(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
            </div>
          )}
        </div>

        {/* Dates & Grace Period */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Start Date</label>
            <input
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">End Date</label>
            <input
              type="date"
              required
              min={startDate}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Sync Grace Period
            </label>
            <select
              value={gracePeriodHours}
              onChange={(e) => setGracePeriodHours(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            >
              <option value={24}>24 hours after end</option>
              <option value={36}>36 hours after end</option>
              <option value={48}>48 hours after end (Recommended)</option>
              <option value={72}>72 hours after end</option>
            </select>
          </div>
        </div>

        {/* Teams / Departments */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Enable Teams / Departments
              </div>
              <div className="text-xs text-slate-600">
                Great for 50+ people—teams compete on fair per-member averages so uneven sizes stay
                balanced.
              </div>
            </div>
            <input
              type="checkbox"
              checked={isTeamBased}
              onChange={(e) => setIsTeamBased(e.target.checked)}
              className="h-4 w-4 accent-emerald-600"
            />
          </label>

          {isTeamBased && (
            <div className="mt-4 space-y-3 border-t border-slate-200 pt-3">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={teamDraft}
                  onChange={(e) => setTeamDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTeamTag();
                    }
                  }}
                  placeholder="Add team name (e.g. Design)"
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  onClick={addTeamTag}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {teamNames.map((name) => (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-800 shadow-2xs ring-1 ring-slate-200"
                  >
                    {name}
                    <button
                      type="button"
                      onClick={() => setTeamNames(teamNames.filter((t) => t !== name))}
                      className="text-slate-400 hover:text-rose-600"
                      aria-label={`Remove ${name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting ? 'Creating...' : 'Create Challenge'}
          </button>
        </div>
      </form>
    </div>
  );
}
