export const MAX_DAILY_STEPS = 100_000;
export const MAX_DAILY_DISTANCE_METERS = 150_000;

export const RETENTION_DAYS = 180;
export const SYNC_BACKFILL_DAYS = 14;
export const MAX_FUTURE_DATE_OFFSET_DAYS = 1;

export const DEFAULT_GRACE_PERIOD_HOURS = 48;
export const MIN_GRACE_PERIOD_HOURS = 0;
export const MAX_GRACE_PERIOD_HOURS = 72;
export const RECOMMENDED_GRACE_PERIOD_MIN_HOURS = 24;
export const RECOMMENDED_GRACE_PERIOD_MAX_HOURS = 48;
export const MAX_CHALLENGE_DURATION_DAYS = 180;

export const DEFAULT_LEADERBOARD_PAGE_SIZE = 25;
export const MAX_LEADERBOARD_PAGE_SIZE = 100;
export const SYNC_LOG_MAX_ENTRIES = 5;

export const ACTIVITY_SOURCES = [
  'healthkit',
  'health_connect',
  'google_health',
  'garmin',
  'withings',
  'oura',
  'polar',
  'strava',
  'mock',
] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

export const PRIMARY_HEALTH_SOURCES = ['none', ...ACTIVITY_SOURCES] as const;
export type PrimaryHealthSource = (typeof PRIMARY_HEALTH_SOURCES)[number];

export const CLOUD_OAUTH_PROVIDERS = [
  'google_health',
  'withings',
  'oura',
  'polar',
] as const;
export type CloudOAuthProvider = (typeof CLOUD_OAUTH_PROVIDERS)[number];

export const CLOUD_INTEGRATION_PROVIDERS = [
  'google_health',
  'garmin',
  'withings',
  'oura',
  'polar',
] as const;
export type CloudIntegrationProvider = (typeof CLOUD_INTEGRATION_PROVIDERS)[number];

export const CHALLENGE_MODES = ['leaderboard', 'target', 'streak', 'group_goal'] as const;
export type ChallengeMode = (typeof CHALLENGE_MODES)[number];

export const CHALLENGE_METRICS = ['steps', 'distance_meters'] as const;
export type ChallengeMetric = (typeof CHALLENGE_METRICS)[number];

export const USER_ROLES = ['member', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const CHALLENGE_MEMBER_ROLES = ['participant', 'organizer'] as const;
export type ChallengeMemberRole = (typeof CHALLENGE_MEMBER_ROLES)[number];

export const STRAVA_ALLOWED_SPORT_TYPES = [
  'Walk',
  'Run',
  'TrailRun',
  'Hike',
  'VirtualRun',
] as const;
export type StravaAllowedSportType = (typeof STRAVA_ALLOWED_SPORT_TYPES)[number];
