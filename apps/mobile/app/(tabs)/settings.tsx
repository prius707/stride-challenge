import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MobileApiError } from '../../src/api/client.js';
import { mobileApi } from '../../src/api/endpoints.js';
import type { StravaStatusResponse } from '../../src/api/types.js';
import { useApp } from '../../src/context/AppContext.js';
import type { MobileMockScenario } from '../../src/health/mock-provider.js';
import { formatRelativeSyncTime } from '../../src/lib/format.js';

const MOCK_SCENARIOS: Array<{ id: MobileMockScenario; label: string }> = [
  { id: 'realistic', label: 'Realistic 14d' },
  { id: 'streak_8k', label: '8k Streak' },
  { id: 'high_volume', label: 'High Volume' },
  { id: 'invalid_spike', label: 'Test >100k Rejection' },
];

export default function SettingsScreen() {
  const {
    user,
    canUseMockMode,
    useMockProvider,
    setUseMockProvider,
    mockScenario,
    setMockScenario,
    activeProvider,
    requestHealthPermissions,
    refreshUser,
    logout,
    clearSession,
  } = useApp();

  const [permissionNote, setPermissionNote] = useState<string | null>(null);
  const [stravaStatus, setStravaStatus] = useState<StravaStatusResponse | null>(null);
  const [stravaBusy, setStravaBusy] = useState(false);
  const [stravaNote, setStravaNote] = useState<string | null>(null);

  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadStravaStatus = useCallback(async () => {
    try {
      const status = await mobileApi.getStravaStatus();
      setStravaStatus(status);
    } catch {
      // Non-fatal if offline or Strava disabled
    }
  }, []);

  useEffect(() => {
    void loadStravaStatus();
  }, [loadStravaStatus]);

  async function handleGrantPermissions() {
    try {
      const ok = await requestHealthPermissions();
      setPermissionNote(
        ok
          ? `Read-only permissions ready for ${activeProvider.displayName}.`
          : 'Permissions were not granted. You can enable Steps & Distance in OS Health settings.',
      );
    } catch (err) {
      setPermissionNote(err instanceof Error ? err.message : 'Health module unavailable');
    }
  }

  async function handleConnectStrava() {
    setStravaBusy(true);
    setStravaNote(null);
    try {
      const { authorizeUrl } = await mobileApi.getStravaConnectUrl();
      const result = await WebBrowser.openAuthSessionAsync(
        authorizeUrl,
        'stridechallenge://settings',
      );
      await loadStravaStatus();
      if (result.type === 'success') {
        setStravaNote('Connected to Strava! Tap "Sync Strava Now" to pull recent distances.');
      }
    } catch (err) {
      setStravaNote(err instanceof MobileApiError ? err.message : 'Strava connection failed');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleSyncStrava() {
    setStravaBusy(true);
    setStravaNote(null);
    try {
      const res = await mobileApi.syncStrava();
      await Promise.all([loadStravaStatus(), refreshUser()]);
      setStravaNote(
        `Synced ${res.syncedCount} Strava day(s)${
          res.skippedDates.length > 0
            ? ` (${res.skippedDates.length} skipped to avoid double-counting device health)`
            : ''
        }.`,
      );
    } catch (err) {
      setStravaNote(err instanceof MobileApiError ? err.message : 'Strava sync failed');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleToggleStravaFallback(next: boolean) {
    setStravaBusy(true);
    try {
      const res = await mobileApi.updateStravaSettings(next);
      setStravaStatus((prev) =>
        prev ? { ...prev, allowDistanceFallback: res.allowDistanceFallback } : prev,
      );
    } catch (err) {
      setStravaNote(err instanceof MobileApiError ? err.message : 'Could not update setting');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleDisconnectStrava() {
    setStravaBusy(true);
    setStravaNote(null);
    try {
      await mobileApi.disconnectStrava();
      await loadStravaStatus();
      setStravaNote('Disconnected Strava and deleted encrypted tokens.');
    } catch (err) {
      setStravaNote(err instanceof MobileApiError ? err.message : 'Disconnect failed');
    } finally {
      setStravaBusy(false);
    }
  }

  async function handleExportJson() {
    try {
      const exported = await mobileApi.exportMyData();
      await Share.share({
        title: `stride-export-${user?.username ?? 'me'}.json`,
        message: JSON.stringify(exported, null, 2),
      });
    } catch (err) {
      Alert.alert('Export failed', err instanceof Error ? err.message : 'Could not export data');
    }
  }

  function confirmDelete() {
    if (!deletePassword) {
      Alert.alert('Password required', 'Enter your current password to confirm permanent deletion.');
      return;
    }

    Alert.alert(
      'Permanently Delete Account?',
      'This immediately deauthorizes Strava (if connected) and cascade-deletes your account, all daily activity totals, memberships, and sessions. There are no soft deletes.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Forever',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setDeleting(true);
              try {
                await mobileApi.deleteMyAccount(deletePassword);
                await clearSession();
              } catch (err) {
                Alert.alert(
                  'Deletion failed',
                  err instanceof MobileApiError ? err.message : 'Could not delete account',
                );
              } finally {
                setDeleting(false);
              }
            })();
          },
        },
      ],
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {/* Health Source */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Health Data Source</Text>
        <Text style={styles.cardSub}>Active: {activeProvider.displayName}</Text>
        <Text style={styles.helpText}>
          Strictly read-only Steps &amp; Distance. Manually entered records are excluded on-device.
        </Text>
        <Pressable style={styles.primaryBtn} onPress={() => void handleGrantPermissions()}>
          <Text style={styles.primaryBtnText}>Request Read-Only Health Permissions</Text>
        </Pressable>
        {permissionNote && <Text style={styles.note}>{permissionNote}</Text>}
      </View>

      {/* Dev-Mode Mock Health Provider Toggle */}
      {canUseMockMode && (
        <View style={[styles.card, styles.devCard]}>
          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.cardTitle}>Dev Mode: Mock Health Provider</Text>
              <Text style={styles.helpText}>
                Generate fake 14-day step/distance data for simulator testing without HealthKit /
                Health Connect.
              </Text>
            </View>
            <Switch value={useMockProvider} onValueChange={setUseMockProvider} />
          </View>

          {useMockProvider && (
            <View style={styles.scenarioRow}>
              {MOCK_SCENARIOS.map((item) => (
                <Pressable
                  key={item.id}
                  style={[
                    styles.scenarioChip,
                    mockScenario === item.id && styles.scenarioChipActive,
                  ]}
                  onPress={() => setMockScenario(item.id)}
                >
                  <Text
                    style={[
                      styles.scenarioText,
                      mockScenario === item.id && styles.scenarioTextActive,
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}

      {/* Optional Strava OAuth v3 */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Strava (Optional Distance Source)</Text>
        <Text style={styles.helpText}>
          Extracts only walk/run/hike daily distance in memory; GPS polylines, heart rate, and
          activity titles are immediately discarded.
        </Text>

        {stravaStatus?.connected ? (
          <>
            <Text style={styles.cardSub}>
              Connected · {formatRelativeSyncTime(stravaStatus.lastSyncedAt)}
            </Text>
            <View style={[styles.toggleRow, styles.mt12]}>
              <View style={styles.toggleText}>
                <Text style={styles.toggleLabel}>Distance fallback on overlapping days</Text>
                <Text style={styles.helpText}>
                  Takes higher distance vs device health (never sums).
                </Text>
              </View>
              <Switch
                disabled={stravaBusy}
                value={stravaStatus.allowDistanceFallback}
                onValueChange={(v) => void handleToggleStravaFallback(v)}
              />
            </View>
            <Pressable
              style={[styles.stravaBtn, stravaBusy && styles.disabled]}
              disabled={stravaBusy}
              onPress={() => void handleSyncStrava()}
            >
              <Text style={styles.primaryBtnText}>Sync Strava Now (Last 14 Days)</Text>
            </Pressable>
            <Pressable
              style={[styles.outlineBtn, styles.mt8]}
              disabled={stravaBusy}
              onPress={() => void handleDisconnectStrava()}
            >
              <Text style={styles.outlineBtnText}>Disconnect Strava</Text>
            </Pressable>
          </>
        ) : stravaStatus?.enabled ? (
          <Pressable
            style={[styles.stravaBtn, stravaBusy && styles.disabled]}
            disabled={stravaBusy}
            onPress={() => void handleConnectStrava()}
          >
            <Text style={styles.primaryBtnText}>Connect with Strava</Text>
          </Pressable>
        ) : (
          <Text style={styles.noteMuted}>Not configured on your Unraid server.</Text>
        )}

        {stravaNote && <Text style={styles.note}>{stravaNote}</Text>}
        <Text style={styles.attribution}>Powered by Strava</Text>
      </View>

      {/* One-Tap Export */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Your Data (180-Day Auto-Purge)</Text>
        <Text style={styles.helpText}>
          Export all stored account &amp; daily activity rows as JSON, or sign out.
        </Text>
        <Pressable style={styles.outlineBtn} onPress={() => void handleExportJson()}>
          <Text style={styles.outlineBtnText}>Export My Data (JSON)</Text>
        </Pressable>
        <Pressable style={[styles.outlineBtn, styles.mt8]} onPress={() => void logout()}>
          <Text style={styles.outlineBtnText}>Sign Out (@{user?.username})</Text>
        </Pressable>
      </View>

      {/* Danger Zone */}
      <View style={[styles.card, styles.dangerCard]}>
        <Text style={styles.dangerTitle}>Permanently Delete Account &amp; Data</Text>
        <Text style={styles.dangerText}>
          Immediately cascade-deletes every record tied to your account (no soft deletes).
        </Text>
        <TextInput
          style={styles.input}
          value={deletePassword}
          onChangeText={setDeletePassword}
          secureTextEntry
          placeholder="Confirm current password"
        />
        <Pressable
          style={[styles.dangerBtn, deleting && styles.disabled]}
          disabled={deleting}
          onPress={confirmDelete}
        >
          <Text style={styles.dangerBtnText}>
            {deleting ? 'Deleting...' : 'Permanently Delete Account'}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 14 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  devCard: { backgroundColor: '#eef2ff', borderColor: '#c7d2fe' },
  dangerCard: { backgroundColor: '#fff1f2', borderColor: '#fecdd3' },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#0f172a' },
  cardSub: { fontSize: 13, fontWeight: '600', color: '#059669', marginTop: 4 },
  helpText: { fontSize: 12, color: '#475569', marginTop: 4, lineHeight: 18 },
  note: { fontSize: 12, color: '#047857', marginTop: 8 },
  noteMuted: { fontSize: 12, color: '#64748b', marginTop: 8 },
  attribution: { fontSize: 11, color: '#94a3b8', marginTop: 10, fontWeight: '600' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  toggleText: { flex: 1 },
  toggleLabel: { fontSize: 13, fontWeight: '600', color: '#0f172a' },
  scenarioRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  scenarioChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 99,
    borderWidth: 1,
    borderColor: '#a5b4fc',
    backgroundColor: '#ffffff',
  },
  scenarioChipActive: { backgroundColor: '#4f46e5', borderColor: '#4f46e5' },
  scenarioText: { fontSize: 12, fontWeight: '600', color: '#3730a3' },
  scenarioTextActive: { color: '#ffffff' },
  primaryBtn: {
    marginTop: 12,
    backgroundColor: '#059669',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  stravaBtn: {
    marginTop: 12,
    backgroundColor: '#FC4C02',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  outlineBtn: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  mt8: { marginTop: 8 },
  mt12: { marginTop: 12 },
  outlineBtnText: { fontSize: 13, fontWeight: '600', color: '#0f172a' },
  dangerTitle: { fontSize: 15, fontWeight: '700', color: '#9f1239' },
  dangerText: { fontSize: 12, color: '#881337', marginTop: 4, marginBottom: 10 },
  input: {
    borderWidth: 1,
    borderColor: '#fda4af',
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    marginBottom: 10,
  },
  dangerBtn: {
    backgroundColor: '#e11d48',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  disabled: { opacity: 0.5 },
  dangerBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
});
