export interface MobileRuntimeConfig {
  apiUrl: string;
  enableMockHealth: boolean;
}

export function getMobileConfig(): MobileRuntimeConfig {
  const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
  const enableMockHealth = process.env.EXPO_PUBLIC_ENABLE_MOCK_HEALTH === 'true';

  return {
    apiUrl,
    enableMockHealth,
  };
}
