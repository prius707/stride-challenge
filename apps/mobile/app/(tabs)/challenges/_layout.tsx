import { Stack } from 'expo-router';

export default function ChallengesStackLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: '#ffffff' },
        headerTitleStyle: { fontWeight: '700', color: '#0f172a' },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Challenges' }} />
      <Stack.Screen name="[challengeId]" options={{ title: 'Leaderboard' }} />
    </Stack>
  );
}
