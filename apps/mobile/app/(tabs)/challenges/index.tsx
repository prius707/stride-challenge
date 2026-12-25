import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MobileApiError } from '../../../src/api/client.js';
import { mobileApi } from '../../../src/api/endpoints.js';
import type { UserChallengeItem } from '../../../src/api/types.js';
import { formatChallengeMode } from '../../../src/lib/format.js';

export default function ChallengesListScreen() {
  const router = useRouter();
  const [challenges, setChallenges] = useState<UserChallengeItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const loadChallenges = useCallback(async () => {
    try {
      const res = await mobileApi.listChallenges();
      setChallenges(res.challenges);
    } catch {
      // Handled silently on initial pull
    }
  }, []);

  useEffect(() => {
    void loadChallenges();
  }, [loadChallenges]);

  async function handleJoin() {
    if (!joinCode.trim()) return;
    setJoining(true);
    setJoinError(null);
    try {
      const res = await mobileApi.joinChallenge(joinCode.trim().toUpperCase());
      setJoinCode('');
      await loadChallenges();
      router.push(`/(tabs)/challenges/${res.challenge.id}`);
    } catch (err) {
      setJoinError(err instanceof MobileApiError ? err.message : 'Could not join challenge');
    } finally {
      setJoining(false);
    }
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void loadChallenges().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      <View style={styles.joinCard}>
        <Text style={styles.joinTitle}>Join by Code</Text>
        <View style={styles.joinRow}>
          <TextInput
            style={styles.input}
            value={joinCode}
            onChangeText={setJoinCode}
            autoCapitalize="characters"
            placeholder="CH-XXXXXXXX"
          />
          <Pressable
            style={[styles.joinBtn, joining && styles.disabled]}
            disabled={joining}
            onPress={() => void handleJoin()}
          >
            <Text style={styles.joinBtnText}>{joining ? '...' : 'Join'}</Text>
          </Pressable>
        </View>
        {joinError && <Text style={styles.error}>{joinError}</Text>}
      </View>

      {challenges.map(({ challenge, lifecycle, memberCount }) => (
        <Pressable
          key={challenge.id}
          style={styles.card}
          onPress={() => router.push(`/(tabs)/challenges/${challenge.id}`)}
        >
          <View style={styles.row}>
            <Text style={styles.modeBadge}>{formatChallengeMode(challenge.mode)}</Text>
            <Text style={styles.state}>{lifecycle.state.replace('_', ' ')}</Text>
          </View>
          <Text style={styles.title}>{challenge.title}</Text>
          <Text style={styles.meta}>
            {challenge.startDate} → {challenge.endDate} · {memberCount} members
            {challenge.isTeamBased ? ' · Teams' : ''}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 12 },
  joinCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  joinTitle: { fontSize: 13, fontWeight: '700', color: '#334155', marginBottom: 8 },
  joinRow: { flexDirection: 'row', gap: 8 },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#0f172a',
  },
  joinBtn: {
    backgroundColor: '#0f172a',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  disabled: { opacity: 0.5 },
  joinBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 13 },
  error: { color: '#be123c', fontSize: 12, marginTop: 6 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  modeBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#065f46',
    backgroundColor: '#d1fae5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 99,
    overflow: 'hidden',
  },
  state: { fontSize: 11, fontWeight: '600', color: '#64748b', textTransform: 'capitalize' },
  title: { fontSize: 16, fontWeight: '700', color: '#0f172a' },
  meta: { fontSize: 12, color: '#64748b', marginTop: 4 },
});
