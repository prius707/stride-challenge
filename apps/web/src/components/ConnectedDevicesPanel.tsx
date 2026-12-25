import type { CloudIntegrationProvider, CloudOAuthProvider } from '@stride/shared';
import {
  Activity,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Smartphone,
  Unlink,
  Watch,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { IntegrationItem } from '../api/types.js';
import { formatRelativeSyncTime } from '../lib/format.js';

interface ConnectedDevicesPanelProps {
  onSynced?: () => Promise<void>;
}

const ENV_HINT_BY_PROVIDER: Record<string, string> = {
  google_health: 'GOOGLE_HEALTH_CLIENT_ID / GOOGLE_HEALTH_CLIENT_SECRET',
  withings: 'WITHINGS_CLIENT_ID / WITHINGS_CLIENT_SECRET',
  oura: 'OURA_CLIENT_ID / OURA_CLIENT_SECRET',
  polar: 'POLAR_CLIENT_ID / POLAR_CLIENT_SECRET',
  strava: 'STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET / STRAVA_REDIRECT_URI',
};

export function ConnectedDevicesPanel({ onSynced }: ConnectedDevicesPanelProps) {
  const [searchParams] = useSearchParams();
  const [integrations, setIntegrations] = useState<IntegrationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [garminKey, setGarminKey] = useState('');
  const [notice, setNotice] = useState<string | null>(() => {
    const connected = searchParams.get('connected');
    if (connected) return `Connected ${connected}! Click "Sync Now" to import your last 14 days.`;
    const err = searchParams.get('integration_error');
    if (err) return `Could not complete connection (${err}). Please try again.`;
    const strava = searchParams.get('strava');
    if (strava === 'connected') {
      return 'Connected Strava! Click "Sync Now" to import recent walk/run/hike distance.';
    }
    if (strava === 'denied') return 'Strava authorization was cancelled.';
    if (strava === 'upstream_error') return 'Strava returned an error during authorization.';
    return null;
  });

  const loadIntegrations = useCallback(async () => {
    try {
      const res = await api.listIntegrations();
      setIntegrations(res.integrations);
    } catch {
      // Non-fatal if offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIntegrations();
  }, [loadIntegrations]);

  async function handleConnectOAuth(id: string) {
    setBusyId(id);
    setNotice(null);
    try {
      const { authorizeUrl } =
        id === 'strava'
          ? await api.getStravaConnectUrl()
          : await api.getProviderConnectUrl(id as CloudOAuthProvider);
      window.location.assign(authorizeUrl);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : `Could not start ${id} OAuth`);
      setBusyId(null);
    }
  }

  async function handleConnectGarmin(event: FormEvent) {
    event.preventDefault();
    if (!garminKey.trim()) return;
    setBusyId('garmin');
    setNotice(null);
    try {
      await api.connectGarminKey(garminKey.trim());
      setGarminKey('');
      await loadIntegrations();
      setNotice('Garmin Personal API key verified and stored encrypted! Tap "Sync Now" to import steps.');
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'Could not verify Garmin Personal API key');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSync(id: string) {
    setBusyId(id);
    setNotice(null);
    try {
      if (id === 'strava') {
        const res = await api.syncStrava();
        const skippedNote =
          res.skippedDates.length > 0
            ? ` (${res.skippedDates.length} day(s) skipped to prevent double-counting)`
            : '';
        setNotice(`Synced ${res.syncedCount} Strava day(s)${skippedNote}.`);
      } else {
        const res = await api.syncProvider(id as CloudIntegrationProvider);
        setNotice(`Synced ${res.syncedCount} day(s) of steps & distance from ${id}.`);
      }
      await loadIntegrations();
      if (onSynced) await onSynced();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : `Sync failed for ${id}`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleStravaFallback(checked: boolean) {
    setBusyId('strava');
    setNotice(null);
    try {
      await api.updateStravaSettings(checked);
      await loadIntegrations();
      setNotice(
        checked
          ? 'Strava fallback enabled: takes the higher distance on overlapping days (never sums).'
          : 'Strava strict mode enabled: ignores dates that already have step-tracker data.',
      );
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'Could not update Strava setting');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisconnect(id: string, name: string) {
    if (!window.confirm(`Disconnect ${name} and permanently delete its encrypted credentials?`)) {
      return;
    }
    setBusyId(id);
    setNotice(null);
    try {
      if (id === 'strava') {
        await api.disconnectStrava();
      } else {
        await api.disconnectProvider(id as CloudIntegrationProvider);
      }
      await loadIntegrations();
      setNotice(`Disconnected ${name} and deleted stored credentials.`);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : `Could not disconnect ${name}`);
    } finally {
      setBusyId(null);
    }
  }

  const cloudItems = integrations.filter((item) => item.kind === 'cloud');
  const mobileItems = integrations.filter((item) => item.kind === 'mobile_on_device');

  return (
    <div id="devices" className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-2">
          <Watch className="h-5 w-5 text-emerald-600" />
          <h2 className="text-lg font-bold text-slate-900">Connected Devices &amp; Health Sources</h2>
        </div>
        <p className="mt-1 text-xs text-slate-600">
          Connect any tracker below—we extract strictly daily <code>steps</code> and{' '}
          <code>distance_meters</code> in memory, encrypt credentials with AES-256-GCM, and never
          double-count across multiple devices on the same day.
        </p>

        {notice && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="mt-4 h-32 animate-pulse rounded-xl bg-slate-100" />
        ) : (
          <div className="mt-5 space-y-6">
            {/* Cloud-Connected Trackers */}
            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Cloud Trackers (Connect Directly in Browser)
              </div>

              {cloudItems.map((item) => {
                const isBusy = busyId === item.id;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <Activity className="h-4 w-4 text-emerald-600" />
                          <span className="text-sm font-semibold text-slate-900">{item.name}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-600">{item.devices}</p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          item.connected
                            ? 'bg-emerald-100 text-emerald-800'
                            : item.enabled
                              ? 'bg-sky-100 text-sky-800'
                              : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {item.connected
                          ? 'Connected'
                          : item.enabled
                            ? 'Ready'
                            : 'Needs Server .env Keys'}
                      </span>
                    </div>

                    {item.connected ? (
                      <div className="mt-3 space-y-2.5">
                        <div className="text-xs text-slate-500">
                          {formatRelativeSyncTime(item.lastSyncedAt)}
                        </div>

                        {item.id === 'strava' && (
                          <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-white p-2.5 text-xs text-slate-700 ring-1 ring-slate-200">
                            <input
                              type="checkbox"
                              disabled={isBusy}
                              checked={Boolean(item.allowDistanceFallback)}
                              onChange={(e) => void handleToggleStravaFallback(e.target.checked)}
                              className="mt-0.5 h-3.5 w-3.5 accent-orange-600"
                            />
                            <span>
                              Use higher Strava distance on overlapping days (never sums with step
                              trackers)
                            </span>
                          </label>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSync(item.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                            Sync Last 14 Days
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDisconnect(item.id, item.name)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Unlink className="h-3.5 w-3.5" />
                            Disconnect
                          </button>
                        </div>
                      </div>
                    ) : item.authMode === 'personal_api_key' ? (
                      <form
                        onSubmit={(e) => void handleConnectGarmin(e)}
                        className="mt-3 flex flex-wrap items-center gap-2"
                      >
                        <input
                          type="password"
                          required
                          value={garminKey}
                          onChange={(e) => setGarminKey(e.target.value)}
                          placeholder="Paste Garmin Connect Personal API key"
                          className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={isBusy || !garminKey.trim()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          {isBusy ? 'Verifying...' : 'Connect Garmin Key'}
                        </button>
                        <a
                          href="https://developer.garmin.com/gc-developer-program/personal/"
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-medium text-emerald-700 underline"
                        >
                          How to get key
                        </a>
                      </form>
                    ) : item.enabled ? (
                      <div className="mt-3">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConnectOAuth(item.id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 ${
                            item.id === 'strava' ? 'bg-[#FC4C02]' : 'bg-slate-900'
                          }`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          {item.id === 'strava' ? 'Connect with Strava' : `Connect ${item.name}`}
                        </button>
                      </div>
                    ) : (
                      <p className="mt-2 text-[11px] text-slate-500">
                        Admin setup: add{' '}
                        <code className="rounded bg-white px-1 py-0.5 text-slate-700">
                          {ENV_HINT_BY_PROVIDER[item.id]}
                        </code>{' '}
                        in Unraid <code>.env</code> and restart API.
                      </p>
                    )}

                    {item.id === 'strava' && (
                      <p className="mt-2 text-[11px] font-medium text-slate-400">
                        Powered by Strava
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Mobile On-Device Trackers (Apple Health & Google Health Connect) */}
            <div className="space-y-3 border-t border-slate-100 pt-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <Smartphone className="h-3.5 w-3.5 text-slate-500" />
                On-Device Phone Trackers (via Stride Challenge Mobile App)
              </div>
              <p className="text-xs text-slate-600">
                Apple Health and Android Health Connect store health data strictly on your phone (no
                web OAuth API exists). Install the Stride Challenge mobile app to sync them
                on-device—plus any other wearable (Samsung Health, Xiaomi, WHOOP, Coros, Suunto)
                that writes steps to Apple Health or Health Connect.
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                {mobileItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">{item.name}</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                        Mobile App
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{item.devices}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
