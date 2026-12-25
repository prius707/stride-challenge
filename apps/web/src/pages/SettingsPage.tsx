import {
  Activity,
  Download,
  ExternalLink,
  FlaskConical,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { StravaStatusResponse } from '../api/types.js';
import { useAuth } from '../context/AuthContext.js';
import { downloadJsonFile, formatRelativeSyncTime } from '../lib/format.js';
import { generateMockActivityEntries, type MockScenario } from '../lib/mock-health.js';

export function SettingsPage() {
  const { user, mockSourceEnabled, refreshUser, clearSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [mockScenario, setMockScenario] = useState<MockScenario>('realistic');
  const [syncingMock, setSyncingMock] = useState(false);
  const [mockNotice, setMockNotice] = useState<string | null>(null);

  const [stravaStatus, setStravaStatus] = useState<StravaStatusResponse | null>(null);
  const [stravaBusy, setStravaBusy] = useState(false);
  const [stravaNotice, setStravaNotice] = useState<string | null>(() => {
    const param = searchParams.get('strava');
    if (param === 'connected') return 'Connected to Strava! Tap "Sync Strava Now" to import recent walk/run/hike distance.';
    if (param === 'denied') return 'Strava authorization was cancelled.';
    if (param === 'upstream_error') return 'Strava could not complete authorization. Please try again.';
    return null;
  });

  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadStravaStatus = useCallback(async () => {
    try {
      const status = await api.getStravaStatus();
      setStravaStatus(status);
    } catch {
      // Non-fatal if Strava is disabled or offline
    }
  }, []);

  useEffect(() => {
    void loadStravaStatus();
  }, [loadStravaStatus]);

  async function handleSaveProfile(event: FormEvent) {
    event.preventDefault();
    setSavingProfile(true);
    setProfileNotice(null);
    setProfileError(null);
    try {
      await api.updateMe({ displayName: displayName.trim() });
      await refreshUser();
      setProfileNotice('Display name updated.');
    } catch (err) {
      setProfileError(err instanceof ApiError ? err.message : 'Could not update profile');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleMockSync() {
    setSyncingMock(true);
    setMockNotice(null);
    try {
      const entries = generateMockActivityEntries(mockScenario);
      const res = await api.syncActivity({ source: 'mock', entries });
      await refreshUser();
      setMockNotice(
        `Synced ${res.syncedCount} mock days (${entries[0]?.date} to ${entries[entries.length - 1]?.date}). Refresh any challenge to see updated standings.`,
      );
    } catch (err) {
      setMockNotice(
        err instanceof ApiError
          ? `Mock sync failed: ${err.message}`
          : 'Mock sync failed to reach API.',
      );
    } finally {
      setSyncingMock(false);
    }
  }

  async function handleConnectStrava() {
    setStravaBusy(true);
    setStravaNotice(null);
    try {
      const { authorizeUrl } = await api.getStravaConnectUrl();
      window.location.assign(authorizeUrl);
    } catch (err) {
      setStravaNotice(err instanceof ApiError ? err.message : 'Could not start Strava OAuth');
      setStravaBusy(false);
    }
  }

  async function handleSyncStrava() {
    setStravaBusy(true);
    setStravaNotice(null);
    try {
      const res = await api.syncStrava();
      await Promise.all([loadStravaStatus(), refreshUser()]);
      const skippedNote =
        res.skippedDates.length > 0
          ? ` (${res.skippedDates.length} day(s) skipped to avoid double-counting Apple Health / Health Connect)`
          : '';
      setStravaNotice(
        `Imported ${res.syncedCount} day(s) of walk/run/hike distance from Strava${skippedNote}.`,
      );
    } catch (err) {
      setStravaNotice(err instanceof ApiError ? err.message : 'Strava sync failed');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleToggleStravaFallback(checked: boolean) {
    setStravaBusy(true);
    setStravaNotice(null);
    try {
      const res = await api.updateStravaSettings(checked);
      setStravaStatus((prev) =>
        prev ? { ...prev, allowDistanceFallback: res.allowDistanceFallback } : prev,
      );
      setStravaNotice(
        checked
          ? 'Fallback enabled: on overlapping days, the higher distance between Strava and device health is used (never summed).'
          : 'Strict mode enabled: Strava ignores any date that already has Apple Health or Health Connect data.',
      );
    } catch (err) {
      setStravaNotice(err instanceof ApiError ? err.message : 'Could not update Strava setting');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleDisconnectStrava() {
    if (!window.confirm('Disconnect Strava and delete stored OAuth tokens?')) return;
    setStravaBusy(true);
    setStravaNotice(null);
    try {
      await api.disconnectStrava();
      await loadStravaStatus();
      setStravaNotice('Disconnected from Strava and deleted encrypted OAuth tokens.');
    } catch (err) {
      setStravaNotice(err instanceof ApiError ? err.message : 'Could not disconnect Strava');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleExport() {
    if (!user) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const exported = await api.exportMyData();
      downloadJsonFile(`stride-export-${user.username}.json`, exported);
      setExportNotice(
        `Downloaded ${exported.dailyActivity.length} activity day(s) and ${exported.memberships.length} challenge membership(s).`,
      );
    } catch (err) {
      setExportNotice(err instanceof ApiError ? err.message : 'Failed to export data');
    } finally {
      setExporting(false);
    }
  }

  async function handleDeleteAccount(event: FormEvent) {
    event.preventDefault();
    setDeleteError(null);
    if (
      !window.confirm(
        'Permanently delete your account, all daily activity rows, memberships, and sessions? This cannot be undone.',
      )
    ) {
      return;
    }

    setDeleting(true);
    try {
      await api.deleteMyAccount(deletePassword);
      clearSession();
      navigate('/auth');
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : 'Could not delete account');
      setDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Settings &amp; Data Control</h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage your leaderboard display name, optional Strava distance sync, JSON export, or
          permanent account deletion.
        </p>
      </div>

      {/* Profile */}
      <form
        onSubmit={(e) => void handleSaveProfile(e)}
        className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <h2 className="text-base font-semibold text-slate-900">Pseudonymous Profile</h2>
        <p className="mt-1 text-xs text-slate-500">
          Username: <code className="font-mono font-semibold text-slate-700">@{user?.username}</code>{' '}
          · Health source:{' '}
          <span className="font-medium text-slate-700">{user?.primaryHealthSource}</span> ·{' '}
          {formatRelativeSyncTime(user?.lastSyncedAt ?? null)}
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Leaderboard Display Name
            </label>
            <input
              type="text"
              required
              maxLength={40}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={savingProfile}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {savingProfile ? 'Saving...' : 'Save'}
          </button>
        </div>

        {profileNotice && <p className="mt-2 text-xs text-emerald-700">{profileNotice}</p>}
        {profileError && <p className="mt-2 text-xs text-rose-600">{profileError}</p>}
      </form>

      {/* Dev Mock Health Provider Sync Trigger */}
      {mockSourceEnabled && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-6">
          <div className="flex items-center gap-2 text-base font-semibold text-indigo-950">
            <FlaskConical className="h-4 w-4 text-indigo-600" />
            Dev Mode: Mock Health Provider Sync
          </div>
          <p className="mt-1 text-xs text-indigo-900">
            Generate a 14-day synthetic <code>{'{ date, steps, distance_meters }'}</code> backfill
            to test Leaderboard, Target, Streak, Group Goal, and Team scoring in the browser before
            building native iOS/Android binaries.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <select
              value={mockScenario}
              onChange={(e) => setMockScenario(e.target.value as MockScenario)}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-2 text-xs font-medium text-indigo-950"
            >
              <option value="realistic">Realistic 14-Day Curve (5k–12k/day)</option>
              <option value="streak_8k">8,000+ Daily Streak Builder</option>
              <option value="high_volume">High Volume Week (14k–22k/day)</option>
            </select>
            <button
              type="button"
              disabled={syncingMock}
              onClick={() => void handleMockSync()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {syncingMock ? 'Syncing Mock Data...' : 'Sync 14 Days Mock Activity'}
            </button>
          </div>
          {mockNotice && <p className="mt-2 text-xs text-indigo-900">{mockNotice}</p>}
        </div>
      )}

      {/* Optional Strava OAuth v3 Integration */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-orange-600" />
            <h2 className="text-base font-semibold text-slate-900">
              Strava (Optional Distance Source)
            </h2>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              stravaStatus?.connected
                ? 'bg-emerald-100 text-emerald-800'
                : stravaStatus?.enabled
                  ? 'bg-orange-100 text-orange-800'
                  : 'bg-slate-100 text-slate-600'
            }`}
          >
            {stravaStatus?.connected
              ? 'Connected'
              : stravaStatus?.enabled
                ? 'Ready to Connect'
                : 'Not Configured on Server'}
          </span>
        </div>

        <p className="mt-1 text-xs text-slate-600">
          Extracts only daily walk/run/hike <code>distance</code> and <code>start_date_local</code>{' '}
          in memory—GPS polylines, heart rate, and activity titles are discarded immediately and
          never logged or stored.
        </p>

        {stravaStatus?.connected ? (
          <div className="mt-4 space-y-3">
            <div className="text-xs text-slate-500">
              Strava sync status: {formatRelativeSyncTime(stravaStatus.lastSyncedAt)}
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
              <input
                type="checkbox"
                disabled={stravaBusy}
                checked={stravaStatus.allowDistanceFallback}
                onChange={(e) => void handleToggleStravaFallback(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-orange-600"
              />
              <span>
                <strong>Use Strava distance fallback on overlapping days</strong> (takes the higher
                distance between Apple Health/Health Connect and Strava—never sums or double-counts).
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={stravaBusy}
                onClick={() => void handleSyncStrava()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${stravaBusy ? 'animate-spin' : ''}`} />
                Sync Strava Now (Last 14 Days)
              </button>
              <button
                type="button"
                disabled={stravaBusy}
                onClick={() => void handleDisconnectStrava()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Unlink className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </div>
          </div>
        ) : stravaStatus?.enabled ? (
          <div className="mt-4">
            <button
              type="button"
              disabled={stravaBusy}
              onClick={() => void handleConnectStrava()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#FC4C02] px-4 py-2 text-xs font-bold text-white shadow-2xs transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Connect with Strava
            </button>
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-500">
            Admin can enable Strava by setting <code>STRAVA_CLIENT_ID</code>,{' '}
            <code>STRAVA_CLIENT_SECRET</code>, and <code>STRAVA_REDIRECT_URI</code> in the Unraid{' '}
            <code>.env</code>.
          </p>
        )}

        {stravaNotice && <p className="mt-3 text-xs text-slate-700">{stravaNotice}</p>}
        <p className="mt-3 text-[11px] font-medium text-slate-400">Powered by Strava</p>
      </div>

      {/* One-Tap Export My Data */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          One-Tap Data Export (JSON)
        </div>
        <p className="mt-1 text-xs text-slate-600">
          Download everything the server holds about your account—your pseudonymous profile,
          challenge memberships, and all 7-column daily activity totals (automatically purged after
          180 days).
        </p>
        <div className="mt-4">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {exporting ? 'Preparing Export...' : 'Export My Data (JSON)'}
          </button>
        </div>
        {exportNotice && <p className="mt-2 text-xs text-emerald-700">{exportNotice}</p>}
      </div>

      {/* Danger Zone — Immediate Hard Cascade Delete */}
      <form
        onSubmit={(e) => void handleDeleteAccount(e)}
        className="rounded-2xl border border-rose-200 bg-rose-50/50 p-6"
      >
        <div className="flex items-center gap-2 text-base font-semibold text-rose-900">
          <Trash2 className="h-4 w-4 text-rose-600" />
          Permanently Delete Account &amp; Data
        </div>
        <p className="mt-1 text-xs text-rose-800">
          No soft deletes: confirming your password immediately deauthorizes Strava (if connected)
          and cascade-deletes your user row, all daily step/distance totals, challenge memberships,
          locked standings, and active sessions.
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-semibold text-rose-900">
              Confirm Password
            </label>
            <input
              type="password"
              required
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Enter current password to delete"
              className="w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={deleting || !deletePassword}
            className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {deleting ? 'Deleting...' : 'Delete Permanently'}
          </button>
        </div>
        {deleteError && <p className="mt-2 text-xs text-rose-700">{deleteError}</p>}
      </form>
    </div>
  );
}
