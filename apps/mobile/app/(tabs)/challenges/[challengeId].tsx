import {
  formatLocalCalendarDate,
  type ChallengeMetric,
  type ChallengeMode,
  type LeaderboardEntry,
  type StreakEntry,
  type TargetEntry,
} from '@stride/shared';
import { useLocalSearchParams } from 'expo-router';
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
import { mobileApi } from '../../../src/api/endpoints.js';
import type {
  AnyLeaderboardEntry,
  ChallengeLeaderboardResponse,
  FrozenStandingEntry,
} from '../../../src/api/types.js';
import { useApp } from '../../../src/context/AppContext.js';
import { formatMetricValue, formatRelativeSyncTime } from '../../../src/lib/format.js';

function isFrozenEntry(entry: AnyLeaderboardEntry): entry is FrozenStandingEntry {
  return 'primaryScore' in entry;
}

function summarizeEntry(
  entry: AnyLeaderboardEntry,
  mode: ChallengeMode,
  metric: ChallengeMetric,
): string {
  if (isFrozenEntry(entry)) {
    return mode === 'streak'
      ? `${entry.primaryScore}d best (${entry.secondaryScore}d)`
      : formatMetricValue(entry.primaryScore, metric);
  }
  switch (mode) {
    case 'leaderboard':
    case 'group_goal':
      return formatMetricValue((entry as LeaderboardEntry).total, metric);
    case 'target': {
      const t = entry as TargetEntry;
      return `${formatMetricValue(t.total, metric)} (${t.progressPct}%)`;
    }
    case 'streak': {
      const s = entry as StreakEntry;
      return `${s.currentStreak}d active · ${s.longestStreak}d best`;
    }
  }
}

export default function ChallengeDetailScreen() {
  const { challengeId } = useLocalSearchParams<{ challengeId: string }>();
  const { user } = useApp();

  const [board, setBoard] = useState<ChallengeLeaderboardResponse | null>(null);
  const [page, setPage] = useState(1);
  const [view, setView] = useState<'individual' | 'teams'>('individual');
  const [loading, setLoading] = useState(true);

  const loadBoard = useCallback(
    async (targetPage: number) => {
      if (!challengeId) return;
      setLoading(true);
      try {
        const res = await mobileApi.getLeaderboard(challengeId, {
          page: targetPage,
          pageSize: 25,
          localDate: formatLocalCalendarDate(new Date()),
        });
        setBoard(res);
      } finally {
        setLoading(false);
      }
    },
    [challengeId],
  );

  useEffect(() => {
    void loadBoard(page);
  }, [loadBoard, page]);

  if (loading && !board) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#059669" />
      </View>
    );
  }

  if (!board) {
    return (
      <View style={styles.center}>
        <Text style={styles.empty}>Challenge could not be loaded.</Text>
      </View>
    );
  }

  const { challenge, lifecycle, leaderboard, groupGoalSummary, teams, isFrozen } = board;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={() => void loadBoard(page)} />
      }
    >
      <View style={styles.headerCard}>
        <Text style={styles.title}>{challenge.title}</Text>
        <Text style={styles.meta}>
          {challenge.startDate} → {challenge.endDate} · Join code: {challenge.joinCode}
        </Text>
        {lifecycle.state === 'grace_period' && (
          <Text style={styles.graceBanner}>
            Sync Grace Period Open — backfill before rankings lock!
          </Text>
        )}
        {isFrozen && <Text style={styles.lockedBanner}>Final Results Locked</Text>}
      </View>

      {groupGoalSummary && (
        <View style={styles.groupCard}>
          <Text style={styles.groupTitle}>
            Group Goal: {groupGoalSummary.progressPct}% (
            {formatMetricValue(groupGoalSummary.groupTotal, challenge.metric)} /{' '}
            {formatMetricValue(groupGoalSummary.targetValue, challenge.metric)})
          </Text>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: `${Math.min(100, groupGoalSummary.progressPct)}%` },
              ]}
            />
          </View>
        </View>
      )}

      {challenge.isTeamBased && teams && (
        <View style={styles.tabs}>
          <Pressable
            style={[styles.tab, view === 'individual' && styles.tabActive]}
            onPress={() => setView('individual')}
          >
            <Text style={[styles.tabText, view === 'individual' && styles.tabTextActive]}>
              Individual
            </Text>
          </Pressable>
          <Pressable
            style={[styles.tab, view === 'teams' && styles.tabActive]}
            onPress={() => setView('teams')}
          >
            <Text style={[styles.tabText, view === 'teams' && styles.tabTextActive]}>
              Team Averages ({teams.standings.length})
            </Text>
          </Pressable>
        </View>
      )}

      {view === 'teams' && teams ? (
        <View style={styles.listCard}>
          {teams.standings.map((team) => (
            <View key={team.teamId} style={styles.row}>
              <Text style={styles.rank}>#{team.rank}</Text>
              <View style={styles.rowMain}>
                <Text style={styles.name}>{team.name}</Text>
                <Text style={styles.sub}>{team.memberCount} members · avg per member</Text>
              </View>
              <Text style={styles.score}>
                {challenge.mode === 'streak'
                  ? `${team.averageScore}d`
                  : formatMetricValue(team.averageScore, challenge.metric)}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <>
          {/* Pinned current user rank bar */}
          {leaderboard.currentUserEntry && (
            <View style={styles.pinnedCard}>
              <View>
                <Text style={styles.pinnedLabel}>YOUR PINNED RANK</Text>
                <Text style={styles.pinnedRank}>
                  #{leaderboard.currentUserEntry.rank} · {leaderboard.currentUserEntry.displayName}
                </Text>
              </View>
              <View style={styles.pinnedRight}>
                <Text style={styles.pinnedScore}>
                  {summarizeEntry(leaderboard.currentUserEntry, challenge.mode, challenge.metric)}
                </Text>
                <Text style={styles.pinnedSync}>
                  {formatRelativeSyncTime(leaderboard.currentUserEntry.lastSyncedAt)}
                </Text>
              </View>
            </View>
          )}

          <View style={styles.listCard}>
            {leaderboard.items.map((entry) => {
              const isMe = entry.userId === user?.id;
              return (
                <View key={entry.userId} style={[styles.row, isMe && styles.meRow]}>
                  <Text style={styles.rank}>#{entry.rank}</Text>
                  <View style={styles.rowMain}>
                    <Text style={styles.name}>
                      {entry.displayName} {isMe ? '(You)' : ''}
                    </Text>
                    <Text style={styles.sub}>{formatRelativeSyncTime(entry.lastSyncedAt)}</Text>
                  </View>
                  <Text style={styles.score}>
                    {summarizeEntry(entry, challenge.mode, challenge.metric)}
                  </Text>
                </View>
              );
            })}
          </View>

          {leaderboard.totalPages > 1 && (
            <View style={styles.pager}>
              <Pressable
                disabled={page <= 1}
                onPress={() => setPage((p) => Math.max(1, p - 1))}
                style={[styles.pageBtn, page <= 1 && styles.disabled]}
              >
                <Text style={styles.pageBtnText}>Prev</Text>
              </Pressable>
              <Text style={styles.pageLabel}>
                Page {leaderboard.page} / {leaderboard.totalPages} ({leaderboard.totalItems})
              </Text>
              <Pressable
                disabled={page >= leaderboard.totalPages}
                onPress={() => setPage((p) => p + 1)}
                style={[styles.pageBtn, page >= leaderboard.totalPages && styles.disabled]}
              >
                <Text style={styles.pageBtnText}>Next</Text>
              </Pressable>
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { color: '#64748b', fontSize: 14 },
  headerCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  title: { fontSize: 20, fontWeight: '800', color: '#0f172a' },
  meta: { fontSize: 12, color: '#64748b', marginTop: 4 },
  graceBanner: {
    marginTop: 10,
    backgroundColor: '#fef3c7',
    color: '#92400e',
    padding: 8,
    borderRadius: 8,
    fontSize: 12,
    fontWeight: '600',
  },
  lockedBanner: {
    marginTop: 10,
    backgroundColor: '#e2e8f0',
    color: '#334155',
    padding: 8,
    borderRadius: 8,
    fontSize: 12,
    fontWeight: '700',
  },
  groupCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#a7f3d0',
  },
  groupTitle: { fontSize: 13, fontWeight: '700', color: '#065f46', marginBottom: 8 },
  progressTrack: {
    height: 10,
    backgroundColor: '#e2e8f0',
    borderRadius: 99,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: '#10b981' },
  tabs: {
    flexDirection: 'row',
    backgroundColor: '#e2e8f0',
    borderRadius: 10,
    padding: 3,
  },
  tab: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 8 },
  tabActive: { backgroundColor: '#ffffff' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#475569' },
  tabTextActive: { color: '#0f172a' },
  pinnedCard: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#6ee7b7',
    borderRadius: 14,
    padding: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pinnedLabel: { fontSize: 10, fontWeight: '800', color: '#047857', letterSpacing: 0.5 },
  pinnedRank: { fontSize: 15, fontWeight: '800', color: '#064e3b', marginTop: 2 },
  pinnedRight: { alignItems: 'flex-end' },
  pinnedScore: { fontSize: 14, fontWeight: '700', color: '#064e3b' },
  pinnedSync: { fontSize: 11, color: '#047857', marginTop: 2 },
  listCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    gap: 10,
  },
  meRow: { backgroundColor: '#f0fdf4' },
  rank: { width: 34, fontSize: 14, fontWeight: '800', color: '#475569' },
  rowMain: { flex: 1 },
  name: { fontSize: 14, fontWeight: '700', color: '#0f172a' },
  sub: { fontSize: 11, color: '#64748b', marginTop: 2 },
  score: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  pager: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  pageBtn: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  disabled: { opacity: 0.4 },
  pageBtnText: { fontSize: 13, fontWeight: '600', color: '#0f172a' },
  pageLabel: { fontSize: 12, color: '#475569' },
});
