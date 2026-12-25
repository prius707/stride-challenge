import {
  Activity,
  Download,
  FlaskConical,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import { useAuth } from '../context/AuthContext.js';
import { downloadJsonFile, formatRelativeSyncTime } from '../lib/format.js';
import { generateMockActivityEntries, type MockScenario } from '../lib/mock-health.js';

export function SettingsPage() {
  const { user, mockSourceEnabled, refreshUser, clearSession } = useAuth();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [mockScenario, setMockScenario] = useState<MockScenario>('realistic');
  const [syncingMock, setSyncingMock] = useState(false);
  const [mockNotice, setMockNotice] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
          Manage your leaderboard display name, export all stored data, or permanently erase your
          account.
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

      {/* Optional Strava placeholder (Milestone 5) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-orange-500" />
            <h2 className="text-base font-semibold text-slate-900">
              Strava (Optional Distance Source)
            </h2>
          </div>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
            Coming in Milestone 5
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-600">
          When enabled, Strava OAuth v3 extracts only daily walk/run/hike distance in memory
          (discarding GPS polylines, heart rate, and titles immediately) and prevents double-counting
          with Apple Health or Health Connect.
        </p>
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
          No soft deletes: confirming your password immediately cascade-deletes your user row, all
          daily step/distance totals, challenge memberships, locked standings, and active sessions.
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
