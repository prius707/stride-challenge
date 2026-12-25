import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useApp } from '../../src/context/AppContext.js';

/**
 * In-App "Privacy & Sync Log" Inspector:
 * Displays the exact verbatim JSON payloads of the last 5 outbound syncs stored
 * strictly on-device so users can audit that ONLY `{ date, steps, distance_meters }`
 * ever left their phone.
 */
export default function PrivacySyncLogScreen() {
  const { syncLog, clearSyncLog } = useApp();

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.banner}>
        <Text style={styles.bannerTitle}>Privacy &amp; Outbound Sync Inspector</Text>
        <Text style={styles.bannerText}>
          Below are the exact, unmodified JSON payloads sent during your last 5 syncs. This log is
          stored locally on your device only—never uploaded—so you can verify that only{' '}
          {'{ date, steps, distance_meters }'} leaves your phone.
        </Text>
      </View>

      <View style={styles.actionsRow}>
        <Text style={styles.countText}>Showing {syncLog.length} / 5 recent syncs</Text>
        {syncLog.length > 0 && (
          <Pressable style={styles.clearBtn} onPress={() => void clearSyncLog()}>
            <Text style={styles.clearBtnText}>Clear Local Log</Text>
          </Pressable>
        )}
      </View>

      {syncLog.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyText}>
            No syncs recorded on this device yet. Tap &quot;Sync Now&quot; on the Home tab to
            inspect your first outbound JSON payload.
          </Text>
        </View>
      ) : (
        syncLog.map((entry) => (
          <View key={entry.id} style={styles.logCard}>
            <View style={styles.logHeader}>
              <Text style={styles.logEndpoint}>{entry.endpoint}</Text>
              <Text
                style={[
                  styles.statusBadge,
                  entry.status === 'success' ? styles.statusOk : styles.statusErr,
                ]}
              >
                {entry.status === 'success'
                  ? `HTTP ${entry.httpStatus ?? 200} · ${entry.syncedCount}d`
                  : `Error ${entry.httpStatus ?? ''}`}
              </Text>
            </View>
            <Text style={styles.logMeta}>
              {new Date(entry.timestamp).toLocaleString()} · source: {entry.source}
            </Text>
            {entry.errorMessage && <Text style={styles.errMsg}>{entry.errorMessage}</Text>}
            <ScrollView horizontal style={styles.jsonBox}>
              <Text selectable style={styles.jsonText}>
                {entry.rawPayloadJson}
              </Text>
            </ScrollView>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 16, gap: 12 },
  banner: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 14,
    padding: 14,
  },
  bannerTitle: { fontSize: 15, fontWeight: '800', color: '#065f46' },
  bannerText: { fontSize: 12, color: '#047857', marginTop: 4, lineHeight: 18 },
  actionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  countText: { fontSize: 12, fontWeight: '600', color: '#475569' },
  clearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
  },
  clearBtnText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyText: { fontSize: 13, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  logCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  logHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  logEndpoint: { fontSize: 12, fontWeight: '700', color: '#0f172a' },
  statusBadge: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 99,
    overflow: 'hidden',
  },
  statusOk: { backgroundColor: '#d1fae5', color: '#065f46' },
  statusErr: { backgroundColor: '#ffe4e6', color: '#9f1239' },
  logMeta: { fontSize: 11, color: '#64748b', marginTop: 4, marginBottom: 8 },
  errMsg: { fontSize: 12, color: '#be123c', marginBottom: 8 },
  jsonBox: {
    backgroundColor: '#0f172a',
    borderRadius: 10,
    padding: 12,
    maxHeight: 240,
  },
  jsonText: {
    color: '#e2e8f0',
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});
