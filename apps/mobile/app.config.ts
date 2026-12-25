import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Stride Challenge',
  slug: 'stride-challenge',
  version: '0.1.0',
  scheme: 'stridechallenge',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  ios: {
    supportsTablet: true,
    bundleIdentifier: process.env.IOS_BUNDLE_ID ?? 'com.stridechallenge.app',
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: process.env.ANDROID_PACKAGE_NAME ?? 'com.stridechallenge.app',
    // Strictly read-only Steps & Distance — never heart rate, sleep, weight, or location.
    permissions: [
      'android.permission.health.READ_STEPS',
      'android.permission.health.READ_DISTANCE',
    ],
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    [
      '@kingstinct/react-native-healthkit',
      {
        NSHealthShareUsageDescription:
          'Stride Challenge requests read-only access to your daily step count and walking/running distance to score private challenges. Daily totals are aggregated on-device; raw health samples never leave your phone.',
        NSHealthUpdateUsageDescription: false,
        background: false,
      },
    ],
    'react-native-health-connect',
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          compileSdkVersion: 35,
          targetSdkVersion: 35,
        },
        ios: {
          deploymentTarget: '15.1',
        },
      },
    ],
  ],
  experiments: {
    typedRoutes: false,
  },
  extra: {
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001',
    enableMockHealth: process.env.EXPO_PUBLIC_ENABLE_MOCK_HEALTH === 'true',
  },
});
