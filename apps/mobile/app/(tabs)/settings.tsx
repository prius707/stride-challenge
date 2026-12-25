import type { CloudIntegrationProvider, CloudOAuthProvider } from '@stride/shared';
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
import type { IntegrationItem } from '../../src/api/types.js';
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
  const [cloudIntegrations, setCloudIntegrations] = useState<IntegrationItem[]>([]);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const [garminKey, setGarminKey] = useState('');

  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);

  const loadIntegrations = useCallback(async () => {
    try {
      const res = await mobileApi.listIntegrations();
      setCloudIntegrations(res.integrations.filter((item) => item.kind === 'cloud'));
    } catch {
      // Non-fatal if offline
    }
  }, []);

  useEffect(() => {
    void loadIntegrations();
  }, [loadIntegrations]);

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

  async function handleConnectOAuth(id: string) {
    setBusyProvider(id);
    setProviderNote(null);
    try {
      const { authorizeUrl } =
        id === 'strava'
          ? await mobileApi.getStravaConnectUrl()
          : await mobileApi.getProviderConnectUrl(id as CloudOAuthProvider);
      await WebBrowser.openAuthSessionAsync(authorizeUrl, 'stridechallenge://settings');
      await loadIntegrations();
    } catch (err) {
      setProviderNote(err instanceof MobileApiError ? err.message : `Could not connect ${id}`);
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleConnectGarminKey() {
    if (!garminKey.trim()) return;
    setBusyProvider('garmin');
    setProviderNote(null);
    try {
      await mobileApi.connectGarminKey(garminKey.trim());
      setGarminKey('');
      await loadIntegrations();
      setProviderNote('Garmin Personal API key saved encrypted! Tap Sync Now to import steps.');
    } catch (err) {
      setProviderNote(err instanceof MobileApiError ? err.message : 'Invalid Garmin API key');
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleSyncCloud(id: string) {
    setBusyProvider(id);
    setProviderNote(null);
    try {
      if (id === 'strava') {
        const res = await mobileApi.syncStrava();
        setProviderNote(`Synced ${res.syncedCount} Strava day(s).`);
      } else {
        const res = await mobileApi.syncProvider(id as CloudIntegrationProvider);
        setProviderNote(`Synced ${res.syncedCount} day(s) from ${id}.`);
      }
      await Promise.all([loadIntegrations(), refreshUser()]);
    } catch (err) {
      setProviderNote(err instanceof MobileApiError ? err.message : `Sync failed for ${id}`);
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleDisconnectCloud(id: string) {
    setBusyProvider(id);
    setProviderNote(null);
    try {
      if (id === 'strava') {
        await mobileApi.disconnectStrava();
      } else {
        await mobileApi.disconnectProvider(id as CloudIntegrationProvider);
      }
      await loadIntegrations();
      setProviderNote(`Disconnected ${id} and deleted encrypted credentials.`);
    } catch (err) {
      setProviderNote(err instanceof MobileApiError ? err.message : `Disconnect failed for ${id}`);
    } finally {
      setBusyProvider(null);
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
      'This immediately revokes connected cloud providers and cascade-deletes your account, all daily activity totals, memberships, and sessions. There are no soft deletes.',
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
      {/* On-Device Health Source (Apple Health / Google Health Connect) */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>On-Device Health Source</Text>
        <Text style={styles.cardSub}>Active: {activeProvider.displayName}</Text>
        <Text style={styles.helpText}>
          Strictly read-only Steps &amp; Distance. Manually entered records are excluded on-device.
          Also bridges Apple Watch, Samsung Health, Xiaomi, Pixel Watch &amp; WHOOP.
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

      {/* Cloud Trackers (Google Health/Fitbit, Garmin, Withings, Oura, Polar, Strava) */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Cloud Trackers &amp; Wearables</Text>
        <Text style={styles.helpText}>
          Sync Fitbit/Google Health, Garmin, Withings, Oura, Polar, or Strava directly. Never
          double-counts across devices on the same day.
        </Text>
        {providerNote && <Text style={styles.note}>{providerNote}</Text>}

        {cloudIntegrations.map((item) => {
          const isBusy = busyProvider === item.id;
          return (
            <View key={item.id} style={styles.providerBox}>
              <View style={styles.providerHeader}>
                <Text style={styles.providerName}>{item.name}</Text>
                <Text style={styles.providerBadge}>
                  {item.connected ? 'Connected' : item.enabled ? 'Ready' : 'Server Setup'}
                </Text>
              </View>
              <Text style={styles.helpText}>{item.devices}</Text>

              {item.connected ? (
                <>
                  <Text style={styles.noteMuted}>{formatRelativeSyncTime(item.lastSyncedAt)}</Text>
                  <Pressable
                    style={[styles.primaryBtn, isBusy && styles.disabled]}
                    disabled={isBusy}
                    onPress={() => void handleSyncCloud(item.id)}
                  >
                    <Text style={styles.primaryBtnText}>Sync Last 14 Days</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.outlineBtn, styles.mt8]}
                    disabled={isBusy}
                    onPress={() => void handleDisconnectCloud(item.id)}
                  >
                    <Text style={styles.outlineBtnText}>Disconnect</Text>
                  </Pressable>
                </>
              ) : item.authMode === 'personal_api_key' ? (
                <View style={styles.mt8}>
                  <TextInput
                    style={styles.garminInput}
                    value={garminKey}
                    onChangeText={setGarminKey}
                    secureTextEntry
                    placeholder="Paste Garmin Personal API key"
                  />
                  <Pressable
                    style={[styles.darkBtn, isBusy && styles.disabled]}
                    disabled={isBusy}
                    onPress={() => void handleConnectGarminKey()}
                  >
                    <Text style={styles.primaryBtnText}>Connect Garmin Key</Text>
                  </Pressable>
                </View>
              ) : item.enabled ? (
                <Pressable
                  style={[
                    item.id === 'strava' ? styles.stravaBtn : styles.darkBtn,
                    isBusy && styles.disabled,
                  ]}
                  disabled={isBusy}
                  onPress={() => void handleConnectOAuth(item.id)}
                >
                  <Text style={styles.primaryBtnText}>
                    {item.id === 'strava' ? 'Connect with Strava' : `Connect ${item.name}`}
                  </Text>
                </Pressable>
              ) : null}

              {item.id === 'strava' && <Text style={styles.attribution}>Powered by Strava</Text>}
            </View>
          );
        })}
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
  noteMuted: { fontSize: 11, color: '#64748b', marginTop: 6 },
  attribution: { fontSize: 11, color: '#94a3b8', marginTop: 8, fontWeight: '600' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  toggleText: { flex: 1 },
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
  providerBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  providerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  providerName: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  providerBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#065f46',
    backgroundColor: '#ecfdf5',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 99,
    overflow: 'hidden',
  },
  garminInput: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    marginBottom: 8,
  },
  primaryBtn: {
    marginTop: 10,
    backgroundColor: '#059669',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  darkBtn: {
    marginTop: 10,
    backgroundColor: '#0f172a',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  stravaBtn: {
    marginTop: 10,
    backgroundColor: '#FC4C02',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  outlineBtn: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: '#ffffff',
  },
  mt8: { marginTop: 8 },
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
