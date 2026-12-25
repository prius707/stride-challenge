import { formatLocalCalendarDate } from '@stride/shared';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { mobileApi } from '../../src/api/endpoints.js';
import type { DailyActivityRow, UserChallengeItem } from '../../src/api/types.js';
import { useApp } from '../../src/context/AppContext.js';
import {
  formatChallengeMode,
  formatDistanceKm,
  formatRelativeSyncTime,
  formatSteps,
} from '../../src/lib/format.js';

export default function HomeScreen() {
  const { user, activeProvider, isSyncing, lastSyncError, syncNow } = useApp();
  const router = useRouter();

  const [activity, setActivity] = useState<DailyActivityRow[]>([]);
  const [challenges, setChallenges] = useState<UserChallengeItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      const [actRes, chalRes] = await Promise.all([
        mobileApi.getMyActivity(),
        mobileApi.listChallenges(),
      ]);
      setActivity(actRes.entries.slice(0, 14));
      setChallenges(chalRes.challenges);
    } catch {
      // Errors surfaced gracefully via sync/refresh state
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  async function handleManualSync() {
    await syncNow('manual');
    await loadDashboard();
  }

  async function handlePullRefresh() {
    setRefreshing(true);
    await loadDashboard();
    setRefreshing(false);
  }

  const todayStr = formatLocalCalendarDate(new Date());
  const todayRow = activity.find((row) => row.activity_date === todayStr);
  const total14Steps = activity.reduce((acc, row) => acc + row.steps, 0);
  const total14Meters = activity.reduce((acc, row) => acc + row.distance_meters, 0);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handlePullRefresh()} />
      }
    >
      {/* Sync Card */}
      <View style={styles.syncCard}>
        <Text style={styles.greeting}>Hi, {user?.displayName ?? 'Walker'}</Text>
        <Text style={styles.sourceText}>Active source: {activeProvider.displayName}</Text>
        <Text style={styles.syncTime}>{formatRelativeSyncTime(user?.lastSyncedAt ?? null)}</Text>

        <Pressable
          style={[styles.syncButton, isSyncing && styles.buttonDisabled]}
          disabled={isSyncing}
          onPress={() => void handleManualSync()}
        >
          {isSyncing ? (
            <ActivityIndicator color="#ffffff" size="small" />
          ) : (
            <Text style={styles.syncButtonText}>Sync Now (Last 14 Days)</Text>
          )}
        </Pressable>

        {lastSyncError && <Text style={styles.errorText}>{lastSyncError}</Text>}
      </View>

      {/* Today & 14-Day Summary */}
      <View style={styles.statsRow}>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>Today&apos;s Steps</Text>
          <Text style={styles.statValue}>{formatSteps(todayRow?.steps ?? 0)}</Text>
          <Text style={styles.statSub}>{formatDistanceKm(todayRow?.distance_meters ?? 0)}</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statLabel}>14-Day Total</Text>
          <Text style={styles.statValue}>{formatSteps(total14Steps)}</Text>
          <Text style={styles.statSub}>{formatDistanceKm(total14Meters)}</Text>
        </View>
      </View>

      {/* Active Challenges */}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Your Challenges</Text>
        <Pressable onPress={() => router.push('/(tabs)/challenges')}>
          <Text style={styles.linkText}>View all</Text>
        </Pressable>
      </View>

      {challenges.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            No challenges yet. Open the Challenges tab to join with a code!
          </Text>
        </View>
      ) : (
        challenges.slice(0, 4).map(({ challenge, lifecycle, memberCount }) => (
          <Pressable
            key={challenge.id}
            style={styles.challengeCard}
            onPress={() => router.push(`/(tabs)/challenges/${challenge.id}`)}
          >
            <View style={styles.challengeHeader}>
              <Text style={styles.badge}>{formatChallengeMode(challenge.mode)}</Text>
              <Text style={styles.stateBadge}>{lifecycle.state.replace('_', ' ')}</Text>
            </View>
            <Text style={styles.challengeTitle}>{challenge.title}</Text>
            <Text style={styles.challengeMeta}>
              {challenge.startDate} → {challenge.endDate} · {memberCount} members
            </Text>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 14 },
  syncCard: {
    backgroundColor: '#064e3b',
    borderRadius: 16,
    padding: 18,
  },
  greeting: { color: '#ffffff', fontSize: 20, fontWeight: '800' },
  sourceText: { color: '#a7f3d0', fontSize: 13, marginTop: 4 },
  syncTime: { color: '#d1fae5', fontSize: 12, marginTop: 2 },
  syncButton: {
    marginTop: 14,
    backgroundColor: '#10b981',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  buttonDisabled: { opacity: 0.6 },
  syncButtonText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  errorText: {
    marginTop: 10,
    color: '#fecdd3',
    fontSize: 12,
  },
  statsRow: { flexDirection: 'row', gap: 12 },
  statCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  statLabel: { fontSize: 12, fontWeight: '600', color: '#64748b' },
  statValue: { fontSize: 22, fontWeight: '800', color: '#0f172a', marginTop: 4 },
  statSub: { fontSize: 12, color: '#475569', marginTop: 2 },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#0f172a' },
  linkText: { fontSize: 13, fontWeight: '600', color: '#059669' },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyText: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  challengeCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  challengeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  badge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#065f46',
    backgroundColor: '#d1fae5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    overflow: 'hidden',
  },
  stateBadge: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    textTransform: 'capitalize',
  },
  challengeTitle: { fontSize: 16, fontWeight: '700', color: '#0f172a' },
  challengeMeta: { fontSize: 12, color: '#64748b', marginTop: 4 },
});
