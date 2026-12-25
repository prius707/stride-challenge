# Architecture & Technical Design — Private Step & Distance Challenge Platform

> **Status:** Approved — All 5 milestones complete  
> **Target Scale:** 50–500 private users (friends & coworkers)  
> **Hosting Model:** Self-hosted backend on Unraid (Docker Compose, single `/data` volume) + static web SPA on GitHub Pages + native iOS/Android Expo Dev Client apps

---

## 1. Executive Summary & Requirement Reconciliations

Your specification evolved across sections; below is how this architecture reconciles those choices so everything fits together cleanly with minimal operational overhead:

| Topic | Earlier Note | Later Refinement | Proposed Architecture Decision |
| :--- | :--- | :--- | :--- |
| **Web App (`apps/web`)** | Next.js (App Router) | Vite + React + TS + Tailwind static SPA on GitHub Pages | **Vite + React + TypeScript + Tailwind CSS** static SPA deployed via GitHub Actions to GitHub Pages, communicating with Unraid via `VITE_API_URL`. |
| **Backend & DB** | Supabase or TS API + Postgres (<50 users) | Unraid Docker Compose (`docker compose up -d`, single `/data` volume), PocketBase or TS API + Postgres, 50–500 users, native RLS, 180-day `VACUUM` purge | **Fastify (Node/TypeScript) API + PostgreSQL 16 (`postgres:16-alpine`)** in a 2-container Docker Compose stack sharing one `/data` volume. See [Section 2](#2-backend--database-choice-rationale) for the PocketBase / Supabase comparison. |
| **Auth** | Invite-code or magic-link signup | Pseudonymous username + password (no email/real name) | **Private invite-code + username + password** (Argon2id + rotating refresh tokens). Zero email addresses or PII stored; admin can issue one-time out-of-band password reset codes. |
| **Indexes vs. 7-Column Privacy Rule** | `daily_activity` strictly 7 columns (no `challenge_id`) | Index on `(challenge_id, activity_date)` and `(user_id, activity_date)` | Keep `daily_activity` **strictly 7 columns** with covering unique index `(user_id, activity_date) INCLUDE (steps, distance_meters, source, synced_at)` + `challenge_members(challenge_id, user_id)` (sub-5ms for 500 users × 30 days) + `challenge_final_standings(challenge_id, rank)` after grace period. See [Section 6](#6-database-schema--indexing-strategy). |

---

## 2. Backend & Database Choice Rationale

Three options were evaluated against your non-negotiable privacy, scale (50–500 users), monorepo, and Unraid self-hosting constraints:

| Criterion | **TypeScript API (Fastify) + PostgreSQL 16 (Recommended)** | PocketBase (Go + SQLite) | Self-Hosted Supabase |
| :--- | :--- | :--- | :--- |
| **Unraid Deployment** | `docker compose up -d` (2 lightweight containers: `api` + `postgres`, ~150 MB RAM, single `/data` host mount) | 1 container (~50 MB RAM, single `/data` mount) | 10–14 containers (Kong, GoTrue, PostgREST, Realtime, etc.; ~2–4 GB RAM) — overkill |
| **True Database RLS** | **Native PostgreSQL `ENABLE/FORCE ROW LEVEL SECURITY`** with `NOBYPASSRLS` app role | Application-layer collection rules only (SQLite has no SQL RLS) | Native Postgres RLS |
| **Pseudonymous Auth (Zero Email)** | Native (`username` + Argon2id hash, no email column at all) | Built-in auth assumes email field (requires workarounds) | GoTrue strongly assumes email/phone |
| **Monorepo & Unit Tests** | Shares Zod schemas, types & pure scoring functions from `packages/shared`; tested with Vitest | Server hooks use Goja (ES5-ish JS) or Go — awkward inside a TS Turborepo | Edge Functions (Deno) split runtime from Node/TS |
| **Leaderboards (500 users + Pinned Rank + Teams)** | Single SQL CTE with `DENSE_RANK()`, pagination, pinned user rank, and team averages | Requires raw SQL custom Go/JSVM endpoints anyway | Works via Postgres RPC functions |
| **Rate Limiting & Strava OAuth** | Built-in `@fastify/rate-limit`, zero-log streaming HTTP client, AES-256-GCM token encryption | No built-in rate limiter; custom Go/hook code required | Requires Kong plugin config + Edge Functions |
| **180-Day Purge + `VACUUM`** | `DELETE` + `VACUUM (FULL, ANALYZE) daily_activity` (~50–100 ms for ≤90k rows, physically rewrites table file on disk) | `DELETE` + `VACUUM` + `PRAGMA wal_checkpoint(TRUNCATE)` | Same as Postgres |

**Recommendation:** **Fastify + TypeScript + PostgreSQL 16** via Docker Compose. It is the simplest stack that satisfies *every* requirement natively—especially true PostgreSQL RLS, email-free auth, shared TypeScript scoring tests, rate limiting, and single-volume Unraid deployment. *(If you still strongly prefer PocketBase for single-container minimalism, we can adapt before Milestone 1, noting that RLS becomes API-layer rules rather than DB-level RLS.)*

---

## 3. Proposed Monorepo Folder Structure

```text
stride-challenge/
├── .github/
│   └── workflows/
│       ├── ci.yml                      # Typecheck, lint, Vitest unit & retention tests
│       └── deploy-web.yml              # Build apps/web & deploy to GitHub Pages
├── apps/
│   ├── api/                            # Unraid Fastify + TypeScript backend
│   │   ├── Dockerfile                  # Multi-stage Alpine production image (non-root)
│   │   ├── src/
│   │   │   ├── config/                 # Env validation (Zod), CORS, rate-limit config
│   │   │   ├── db/
│   │   │   │   ├── pool.ts             # Separate app (NOBYPASSRLS) & maintenance pools
│   │   │   │   ├── rls.ts              # withUserContext(userId, fn) -> SET LOCAL
│   │   │   │   └── migrations/         # Versioned SQL migrations (0001_initial.sql, ...)
│   │   │   ├── jobs/
│   │   │   │   ├── retention.ts        # Daily 180-day DELETE + VACUUM FULL job
│   │   │   │   └── finalize.ts         # Locks challenges whose 24-48h grace period ended
│   │   │   ├── routes/
│   │   │   │   ├── auth.ts             # Signup (invite code), login, refresh, logout, admin reset
│   │   │   │   ├── activity.ts         # 14-day backfill UPSERT with strict validation
│   │   │   │   ├── challenges.ts       # CRUD, join, teams, paginated leaderboard + pinned rank
│   │   │   │   ├── me.ts               # Profile, Export My Data (JSON), Delete Account (cascade)
│   │   │   │   ├── invites.ts          # Admin invite-code generation & revocation
│   │   │   │   └── strava.ts           # Optional OAuth v3 connect, sync (in-memory only), disconnect
│   │   │   ├── services/
│   │   │   │   ├── crypto.ts           # Argon2id password hashing + AES-256-GCM token encryption
│   │   │   │   ├── strava-client.ts    # Zero-logging Strava fetch + in-memory distance extractor
│   │   │   │   └── leaderboard.ts      # SQL queries + shared scoring hydration
│   │   │   └── server.ts
│   │   └── test/
│   │       └── retention.test.ts       # 180-day purge & VACUUM integration/unit tests
│   ├── web/                            # Companion SPA (Vite + React + TS + Tailwind -> GitHub Pages)
│   │   ├── public/
│   │   │   └── 404.html                # SPA fallback (or paired with HashRouter)
│   │   ├── src/
│   │   │   ├── api/                    # Typed client reading import.meta.env.VITE_API_URL
│   │   │   ├── components/             # LeaderboardTable, PinnedSelfBar, TeamStandings, ChallengeCard
│   │   │   ├── pages/
│   │   │   │   ├── AuthPage.tsx        # Invite-code + username/password signup & login
│   │   │   │   ├── ChallengesPage.tsx  # Active, upcoming, grace-period, finalized challenges
│   │   │   │   ├── ChallengeDetail.tsx # Paginated leaderboard (25/pg) + Teams + Group Goal bar
│   │   │   │   ├── CreateChallenge.tsx # Mode picker (4 modes), Teams toggle, grace period (24-48h)
│   │   │   │   ├── AdminInvites.tsx    # Invite code generator & password reset code issuer
│   │   │   │   ├── SettingsPage.tsx    # Export JSON, Delete Account, Strava link, Dev Mock trigger
│   │   │   │   └── PrivacyPolicy.tsx   # Public static privacy policy URL for Apple & Google review
│   │   │   └── main.tsx
│   │   └── vite.config.ts
│   └── mobile/                         # React Native + Expo (expo-dev-client / EAS Build)
│       ├── app.config.ts               # Dynamic Expo config w/ HealthKit & Health Connect plugins
│       ├── eas.json                    # development, preview (APK/TestFlight), production profiles
│       ├── app/                        # Expo Router screens
│       │   ├── (auth)/                 # Login & invite-code signup
│       │   ├── (tabs)/
│       │   │   ├── index.tsx           # Home: Sync Now button, today's summary, active challenges
│       │   │   ├── challenges/         # Challenge list & paginated leaderboard w/ pinned self-rank
│       │   │   ├── privacy-log.tsx     # In-App Sync Inspector (last 5 raw outbound JSON payloads)
│       │   │   └── settings.tsx        # Health source config, Strava OAuth, Export, Delete, Dev Mock toggle
│       └── src/
│           ├── health/
│           │   ├── types.ts            # Unified HealthProvider interface
│           │   ├── healthkit.ts        # iOS (@kingstinct/react-native-healthkit)
│           │   ├── health-connect.ts   # Android (react-native-health-connect)
│           │   ├── mock-provider.ts    # Dev-mode fake 14-day step/distance generator
│           │   └── sync-manager.ts     # 14-day local backfill, foreground throttle, local sync log
│           └── storage/
│               ├── auth-storage.ts     # expo-secure-store for tokens
│               └── sync-log-storage.ts # On-device-only ring buffer of last 5 outbound JSON payloads
├── packages/
│   ├── shared/                         # Shared across api, web, and mobile
│   │   ├── src/
│   │   │   ├── schemas/                # Zod validation (sync payload, auth, challenges, limits)
│   │   │   ├── scoring/                # Pure deterministic scoring functions
│   │   │   │   ├── leaderboard.ts      # Cumulative totals, dense ranking, pagination helpers
│   │   │   │   ├── target.ts           # Personal goal progress % & completion date
│   │   │   │   ├── streak.ts           # Daily min streak + today-in-progress rollover rules
│   │   │   │   ├── group-goal.ts       # Collective sum + member contribution share
│   │   │   │   └── teams.ts            # Fair team averages (total / member count)
│   │   │   ├── constants.ts            # MAX_DAILY_STEPS=100_000, MAX_DAILY_DISTANCE_M=150_000, etc.
│   │   │   └── dates.ts                # Local YYYY-MM-DD formatting, grace period state machine
│   │   └── test/
│   │       └── scoring.test.ts         # Comprehensive Vitest suite for all 5 scoring domains
│   └── tsconfig/                       # Shared base TypeScript configs
├── docker-compose.yml                  # Unraid-ready stack (api + postgres, single /data mount)
├── .env.example                        # Documented env vars for Unraid, CORS, Strava, limits
├── turbo.json
├── pnpm-workspace.yaml
├── package.json
├── ARCHITECTURE.md                     # This document
├── schema.sql                          # Proposed PostgreSQL 16 schema + RLS policies
└── README.md                           # Unraid Docker Compose, SWAG/Cloudflare Tunnel & build guide
```

---

## 4. Exact Mobile Health Packages & On-Device Aggregation Design

### Package Selection (Verified for 2026 Expo / React Native New Architecture)

| Platform | Recommended Package(s) | Why This Package | Config Plugin / Native Setup |
| :--- | :--- | :--- | :--- |
| **iOS (HealthKit)** | `@kingstinct/react-native-healthkit@^16.2.0` + `react-native-nitro-modules` | `agencyenterprise/react-native-health` is **officially abandoned** (no releases in 2+ years, broken on React Native New Architecture / bridgeless mode, no official Expo support). `@kingstinct/react-native-healthkit` is actively maintained, built on Nitro Modules for the New Architecture, ships an official Expo config plugin, and supports native `HKWasUserEntered` metadata predicates in statistics queries. | Plugin in `app.config.ts` with `NSHealthShareUsageDescription` set and `NSHealthUpdateUsageDescription: false` (omits write key completely for strict read-only apps) and `background: false` (sync runs on app open & manual tap). |
| **Android (Health Connect)** | `react-native-health-connect@^5` + `expo-build-properties` (devDep) | Official, actively maintained Android Health Connect bridge. **Important version pin:** stay on **`^5.x`** while on Expo SDK 58 (RN 0.88), as `6.x` requires RN 0.89+. Do **not** install the deprecated `expo-health-connect` package—since v4, the Expo config plugin ships directly inside `react-native-health-connect`. | Plugin `"react-native-health-connect"` + `["expo-build-properties", { "android": { "minSdkVersion": 26 } }]`. Manifest requests **only** `READ_STEPS` and `READ_DISTANCE`. |
| **Mobile Core** | `expo` (SDK 58), `expo-dev-client`, `expo-router`, `expo-secure-store`, `@react-native-async-storage/async-storage`, `expo-web-browser` (for Strava OAuth) | Required for native custom dev builds via EAS Build (never Expo Go) and encrypted token storage. | Built via `eas build --profile development` / `preview` / `production`. |

### Strict OS Permissions & On-Device Aggregation Rules

1. **iOS (HealthKit):**
   - Call `requestAuthorization({ toRead: ['HKQuantityTypeIdentifierStepCount', 'HKQuantityTypeIdentifierDistanceWalkingRunning'], toShare: [] })`.
   - Never request heart rate, sleep, weight, location, workouts, or workout routes.
   - Query the last 14 local calendar days using `queryStatisticsCollectionForQuantity` with:
     - `statistics: ['cumulativeSum']`
     - `anchorDate`: local midnight (`00:00:00` in device timezone) 13 days ago
     - `intervalComponents: { day: 1 }`
     - Native predicate excluding manual entries:
       ```ts
       filter: {
         NOT: [
           {
             metadata: {
               key: 'HKWasUserEntered', // serialized form of HKMetadataKeyWasUserEntered
               operator: ComparisonPredicateOperator.equalTo,
               value: true,
             },
           },
         ],
       }
       ```
   - Using `HKStatisticsCollectionQuery` gives us **both** Apple's native multi-device deduplication (iPhone + Apple Watch won't double-count) **and** strict exclusion of manually entered steps/distance, all computed natively inside HealthKit before returning a single integer per day.

2. **Android (Health Connect):**
   - Request strictly `[{ accessType: 'read', recordType: 'Steps' }, { accessType: 'read', recordType: 'Distance' }]`.
   - **Handling Health Connect's Dedup vs. Manual-Entry Limitation:**
     - `aggregateGroupByPeriod` (using local datetime strings like `'2026-12-11T00:00'` with no `Z` offset and `{ period: 'DAYS', length: 1 }`) handles multi-source overlap deduplication across local calendar days, **but** Health Connect's aggregation API does not accept a `recordingMethod` filter.
     - Conversely, `readRecords` exposes `metadata.recordingMethod` (`RecordingMethod.RECORDING_METHOD_MANUAL_ENTRY === 3`), but raw summation of `readRecords` can double-count overlapping phone + watch records.
     - **On-device hybrid approach per local day:**
       1. Run `aggregateGroupByPeriod` for the 14-day window to obtain Health Connect's deduplicated daily total (`aggTotal`).
       2. Read `Steps` and `Distance` records for the same 14-day window strictly in memory to inspect `metadata.recordingMethod`.
       3. For any day where **zero** records have `recordingMethod === RECORDING_METHOD_MANUAL_ENTRY` (the common case), use `aggTotal` directly (100% OS-deduplicated).
       4. For any day containing manual-entry records, subtract the manual-entry contribution cleanly (`Math.max(0, aggTotal - manualSum)`, bounded above by an interval-merged sum of non-manual records). Discard all raw records from memory immediately—never persist or transmit them.
     - *Known upstream caveat:* Some source apps (notably legacy Google Fit writes) leave `recordingMethod = 0 (UNKNOWN)` on all records. We allow `!== RECORDING_METHOD_MANUAL_ENTRY` so legitimate users aren't zeroed out, and rely on server-side sanity caps (`<= 100,000` steps/day) as a secondary guardrail.

3. **Strict Wire Payload (All Sources) & In-App Sync Inspector:**
   - Every sync transmits **only** the last 14 local `YYYY-MM-DD` calendar dates:
     ```json
     {
       "source": "healthkit",
       "entries": [
         { "date": "2026-12-24", "steps": 8412, "distance_meters": 6320 },
         { "date": "2026-12-23", "steps": 10245, "distance_meters": 7890 }
       ]
     }
     ```
   - Zero raw samples, zero timestamps, zero device model strings, zero source app bundle IDs leave the device.
   - Immediately before `POST /api/v1/activity/sync`, `sync-manager.ts` stores the exact serialized JSON string + local timestamp + HTTP response status into an on-device ring buffer (max 5 entries) in `AsyncStorage`. The **"Privacy & Sync Log"** screen renders these last 5 exact payloads so any user can audit what left their phone.

4. **Mock Health Provider (Dev Mode):**
   - `MockHealthProvider` implements the exact same `HealthProvider` interface as `HealthKitProvider` and `HealthConnectProvider`.
   - Enabled only when `EXPO_PUBLIC_ENABLE_MOCK_HEALTH=true` (mobile/web dev builds) and accepted by the API only when `ALLOW_MOCK_SOURCE=true` (default `false` in production `.env`).
   - Supports deterministic scenarios: 14-day realistic walk curve, streak-break & rollover edge cases, low/high team averages, and an intentional invalid spike (`150,000` steps) to verify server-side rejection.

---

## 5. Optional Strava OAuth v3 & Double-Counting Prevention

1. **Minimal Scope & Encrypted Token Storage:**
   - OAuth scope: `activity:read` (read-only access to activities; never requests write permissions or full profile access).
   - Stored in `strava_connections`: `user_id`, `strava_athlete_id`, AES-256-GCM encrypted `access_token_enc` / `refresh_token_enc`, `expires_at`, `scope`, `allow_distance_fallback`, `last_synced_at`. Never stores athlete name, avatar, city, or profile metadata.

2. **Strict In-Memory Extraction (Zero Logging):**
   - Backend fetches `GET https://www.strava.com/api/v3/athlete/activities?after=<14_days_ago>&per_page=200` using a dedicated HTTP client with response-body logging **hard-disabled** (even on errors—only status code and error code are logged).
   - Filters strictly in memory to foot-powered, non-manual activities:
     - `activity.manual !== true`
     - `sport_type` (fallback `type`) in `['Walk', 'Run', 'TrailRun', 'Hike', 'VirtualRun']`
   - Maps immediately in memory to `{ date: activity.start_date_local.slice(0, 10), distance_meters: Math.round(activity.distance) }` and aggregates per `YYYY-MM-DD`.
   - Immediately discards the raw Strava JSON object—GPS polylines, coordinates, heart rate, elevation, cadence, gear, and activity titles are never logged, cached, or stored.

3. **Double-Counting Prevention (Structurally Enforced in SQL):**
   - `daily_activity` has `UNIQUE (user_id, activity_date)`—at most **one** canonical row per user per date exists, making cross-source double-counting impossible in leaderboard `SUM` queries.
   - **Precedence rule on `UPSERT`:**
     - `healthkit` and `health_connect` are authoritative primary sources and **always** overwrite a `strava` row for the same `(user_id, activity_date)`.
     - Incoming `strava` rows **never** overwrite an existing `healthkit` or `health_connect` row (default `allow_distance_fallback = false` skips overlapping dates completely; optional `allow_distance_fallback = true` for users with watch-to-Strava-only setups still never sums—it uses `GREATEST(existing.distance_meters, strava_distance)` while keeping device `steps` untouched).
   - Because Strava does not expose daily step counts, Strava-sourced rows store `steps = 0` and contribute to **Distance** challenges only.

---

## 6. Database Schema & Indexing Strategy

The complete executable PostgreSQL 16 DDL is in [`schema.sql`](./schema.sql). Key architectural invariants:

### Strict 7-Column `daily_activity` Table
```sql
CREATE TABLE daily_activity (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_date   date        NOT NULL,
  steps           integer     NOT NULL CHECK (steps >= 0 AND steps <= 100000),
  distance_meters integer     NOT NULL CHECK (distance_meters >= 0 AND distance_meters <= 150000),
  source          text        NOT NULL CHECK (source IN ('healthkit', 'health_connect', 'strava', 'mock')),
  synced_at       timestamptz NOT NULL DEFAULT now()
);
```
- **Date guard trigger (`trg_daily_activity_date_guard`):** Rejects `activity_date > CURRENT_DATE + 1` (allows +1 day for UTC+14 client timezones) and `activity_date < CURRENT_DATE - 180` (rejects already-expired historical data).
- **Row Level Security (`ENABLE` + `FORCE` RLS under non-superuser role `stride_app`):**
  - `INSERT` / `UPDATE` / `DELETE`: strictly `user_id = app_current_user_id()`.
  - `SELECT`: strictly own rows (`user_id = app_current_user_id()`) **OR** rows of users who share a challenge with the caller **AND** whose `activity_date` falls within that shared challenge's `[start_date, end_date]` window (via a `SECURITY DEFINER` helper `shares_challenge_for_date(...)` to prevent RLS recursion on `challenge_members`).

### Reconciling the `(challenge_id, activity_date)` Index Requirement
Because `daily_activity` strictly forbids any columns beyond the 7 listed above, it intentionally has **no `challenge_id` column** (one day's steps count across all active challenges a user joins). To keep 500-user leaderboards fast without duplicating health data:
1. **Covering unique index on `daily_activity`:** `UNIQUE (user_id, activity_date) INCLUDE (steps, distance_meters, source, synced_at)` — enables PostgreSQL **Index-Only Scans** on `(user_id, activity_date)` range joins.
2. **Date index on `daily_activity`:** `(activity_date)` — makes the daily 180-day purge an instant index scan.
3. **Composite join indexes on `challenge_members`:** PK `(challenge_id, user_id)`, plus `(user_id, challenge_id)` and partial `(challenge_id, team_id) WHERE team_id IS NOT NULL`.
   - At 500 users × 30 days = 15,000 rows, a paginated leaderboard + pinned current-user rank CTE executes in ~2–5 ms.
4. **Post-grace-period snapshot table (`challenge_final_standings`):** Indexed on `(challenge_id, rank)` and `(challenge_id, user_id)`. Freezes final rankings once a challenge's 24–48h grace period closes so late syncs never alter completed podiums; also has `ON DELETE CASCADE` on `user_id` and is purged by the same 180-day retention cron so **zero** metrics older than 180 days remain on disk.

### Automated 180-Day Data Retention & Physical Disk Purge
- Daily cron inside `apps/api` (default `03:15 UTC`, using the dedicated maintenance DB connection because `VACUUM` cannot run inside a transaction block):
  1. `DELETE FROM daily_activity WHERE activity_date < (CURRENT_DATE - INTERVAL '180 days')::date;`
  2. `DELETE FROM challenge_final_standings WHERE expires_at < CURRENT_DATE;`
  3. `VACUUM (FULL, ANALYZE) daily_activity;` and `VACUUM (FULL, ANALYZE) challenge_final_standings;`
  4. Prune expired `refresh_tokens` and `password_reset_tokens`.
- **Why `VACUUM FULL` instead of plain `VACUUM`:** Plain PostgreSQL `VACUUM` marks dead tuples as reusable inside existing heap pages without immediately zeroing or returning disk blocks to the OS. `VACUUM FULL` rewrites the table to a brand-new physical file and unlinks the old one, genuinely purging deleted rows from disk. At 500 users × 180 days (≤90,000 rows, ~10 MB), `VACUUM FULL` completes in <100 ms during off-peak hours.

### One-Tap User Data Control
- **Export My Data (`GET /api/v1/me/export`):** Returns a single downloadable JSON file containing account info (`username`, `display_name`, `created_at`), challenge memberships, Strava connection status (`connected: boolean`, never tokens), and all `daily_activity` rows.
- **Permanently Delete Account & Data (`DELETE /api/v1/me`):** Requires password re-confirmation; best-effort deauthorizes Strava OAuth token if connected, then executes `DELETE FROM users WHERE id = $1`. Foreign keys across `daily_activity`, `challenge_members`, `challenge_final_standings`, `strava_connections`, `refresh_tokens`, and `password_reset_tokens` all enforce `ON DELETE CASCADE` (zero soft deletes).

---

## 7. Challenge Scoring Math & Edge Cases (`packages/shared`)

All scoring logic lives as pure, deterministic TypeScript functions in `packages/shared/src/scoring/` (shared between API validation/responses, Web/Mobile UI formatting, and Vitest unit tests):

1. **Leaderboard (`leaderboard`):**
   - Metric: sum of `steps` or `distance_meters` for `activity_date BETWEEN start_date AND end_date`.
   - Ranking: `DENSE_RANK()` (or standard competition rank `1, 2, 2, 4`) descending by total, deterministic tie-break on `joined_at ASC, user_id ASC` so pagination never duplicates or skips rows across pages.
   - Pagination: default `25` per page; API always returns `currentUserEntry` (rank, total, `lastSyncedAt`) in the same response so UI pins the logged-in user at the top/bottom.

2. **Target (`target`):**
   - Personal cumulative goal (`target_value`, e.g., `100,000` steps or `50,000` meters).
   - Computes `progressPct = Math.min(100, (total / target_value) * 100)`, `completed = total >= target_value`, and `completedOnDate` (earliest `activity_date` where cumulative running sum crossed `target_value`).
   - Ranked by `completed DESC`, then earliest `completedOnDate ASC` (or highest `total DESC` for incomplete participants).

3. **Streak (`streak`):**
   - Daily minimum threshold (`target_value`, e.g., `8,000` steps/day) evaluated across every calendar date from `start_date` through `min(end_date, userLocalToday)`.
   - **Today-in-Progress Rollover Rule:** If the challenge is still active and the user has *not yet* hit `target_value` on `userLocalToday`, their `current_streak` is computed ending on `yesterday` so their active chain does not falsely reset to `0` at 8:00 AM before they finish walking! Once a full calendar day passes without hitting `target_value` (or once the grace period closes), the active chain resets to `0`.
   - Tracks `current_streak`, `longest_streak`, and `qualifying_days`. Ranked by `longest_streak DESC, current_streak DESC, qualifying_days DESC, total DESC`.

4. **Group Goal (`group_goal`):**
   - Sums all participants' `steps` or `distance_meters` within `[start_date, end_date]` toward `target_value` (e.g., `5,000,000` steps).
   - Returns collective `{ groupTotal, targetValue, progressPct, remaining, isAchieved }` plus paginated individual contributor breakdown (`contributionPct = memberTotal / groupTotal`).

5. **Team / Department Mode (`is_team_based = true`):**
   - Compatible with all 4 modes; members join a `challenge_teams` entry (e.g., "Engineering", "Operations").
   - Team score = **`SUM(member_totals) / COUNT(team_members)`** (average per enrolled member, rounded to 1 decimal place; empty teams with 0 members excluded from ranking) so uneven team sizes (e.g., 5 vs. 10 members) stay fair.
   - For Streak mode with teams: team score = average `qualifying_days` (or average `longest_streak`) per member.

6. **Grace Period & Lifecycle State Machine:**
   - States:
     - `upcoming`: `now < start_date 00:00 UTC+14`
     - `active`: `start_date` through `end_date` (allowing UTC-12 end-of-day: `end_date + 1 12:00 UTC`)
     - `grace_period`: from `end_date + 1 12:00 UTC` until `lock_at = (end_date + 1 12:00 UTC) + grace_period_hours` (configurable `24`–`48`h, default `48`h)
     - `finalized`: `now >= lock_at` — final standings frozen into `challenge_final_standings` and banner displays "Final Results Locked".

---

## 8. Auth, CORS, Reverse Proxy & Unraid Deployment

### Cross-Origin Auth Note (GitHub Pages ↔ Unraid API)
Because the static web app runs on `https://<user>.github.io` and the Unraid API runs on `https://api.<yourdomain>.com` (different registrable domains), modern browsers (especially Safari ITP) block third-party cookies by default.
- **Clean Solution:** Use short-lived JWT access tokens (`15m`) sent via `Authorization: Bearer <token>` + rotating opaque refresh tokens (`30d`, SHA-256 hashed in Postgres with token-family reuse detection):
  - **Mobile (`apps/mobile`):** Stores refresh token in hardware-backed `expo-secure-store`, access token in memory.
  - **Web (`apps/web`):** Stores refresh token in `localStorage`/`sessionStorage` (with strict CSP, zero third-party scripts, and rotating single-use refresh tokens with reuse revocation), or optionally supports `HttpOnly; Secure; SameSite=Lax` cookies if you later host the web SPA on a same-site custom domain (e.g., `steps.yourdomain.com` + `api.yourdomain.com`).
- **GitHub Pages Routing:** Use **`HashRouter`** (`react-router-dom`) by default so deep links and page refreshes work with zero 404 edge cases on GitHub Pages project subpaths (`https://<user>.github.io/<repo>/#/challenges/123`), with an optional `404.html` redirect fallback if you prefer clean paths on a custom domain.

### Security & Hardening
- **Rate Limiting (`@fastify/rate-limit`)** with `trustProxy: true` (respects `X-Forwarded-For` / `CF-Connecting-IP` behind SWAG or Cloudflare Tunnel):
  - `POST /api/v1/auth/login` & `/signup`: 10 requests / 15 min per IP + per-username backoff.
  - `POST /api/v1/activity/sync`: 20 requests / 15 min per user.
  - `POST /api/v1/strava/sync`: 4 requests / 15 min per user (protects Strava's global app quota).
  - General read routes: 120 requests / min per IP.
- **Headers & CORS:** `@fastify/helmet`, strict `CORS_ORIGINS` allowlist from `.env`, strict JSON body size limit (`64 KB`).
- **Zero-PII Logging:** Pino logger configured with redaction rules (`req.headers.authorization`, `*.password`, `*.token`, `*.entries`) so health values and credentials never hit container logs.

### Unraid Docker Compose Topology (Single Persistent Volume)
```yaml
# Conceptual preview (to be scaffolded in Milestone 1 after approval)
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: stride
      POSTGRES_USER: stride_owner
      POSTGRES_PASSWORD: ${POSTGRES_OWNER_PASSWORD}
      PGDATA: /data/postgres
    volumes:
      - /mnt/user/appdata/stride-challenge/data:/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U stride_owner -d stride"]

  api:
    build: ./apps/api
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    ports:
      - "${API_PORT:-3001}:3001"
    env_file: .env
```
- **Reverse Proxy Ready:** SWAG (Nginx) or Cloudflare Tunnel terminates HTTPS externally and proxies `https://api.yourdomain.com` → `http://<unraid-lan-ip>:3001`.

---

## 9. Manual Setup Steps Required Outside This Repo

Before building native binaries or enabling optional Strava sync, you will need to handle these external platform setups manually:

### A. Apple Developer / App Store / iOS HealthKit
1. **Paid Apple Developer Program ($99/year):** Required to provision the `com.apple.developer.healthkit` entitlement on physical iPhones (free personal Apple IDs cannot build HealthKit apps).
2. **App ID Capability:** Enable **HealthKit** on your bundle identifier in Apple Developer Portal (EAS Build can sync signing & provisioning automatically once your Apple Developer account is linked via `eas credentials`).
3. **Expo / EAS Account:** Create an Expo account and run `eas login` so EAS Build can compile your iOS `expo-dev-client` and TestFlight builds in the cloud (no Mac required if using EAS Build, though a Mac helps for local simulator debugging).
4. **Distribution to Friends/Coworkers (TestFlight):**
   - **Internal Testers (up to 100):** Instant delivery, requires adding testers to App Store Connect.
   - **External Testers (up to 10,000, up to 500 for your group):** Share a public or private TestFlight invite link. Requires a quick Beta App Review (~24–48h) where Apple verifies your HealthKit usage description (`NSHealthShareUsageDescription`), a live Privacy Policy URL (we'll host one right in `apps/web`), and App Privacy disclosures ("Health & Fitness — Not Linked to Identity / Not Used for Tracking"). TestFlight builds expire every 90 days (simply push a new EAS build to refresh).

### B. Google Play Console / Android Health Connect
1. **Dev / Early Private Testing (No Store Review Needed):** EAS Build (`preview` profile) produces a direct-install `.apk` that works immediately with Health Connect on Android devices (Android 14+ has Health Connect built in; Android 8–13 users install the free Google Health Connect app from the Play Store).
2. **Google Play Closed Testing / Production ($25 one-time Play Console fee):**
   - Complete the **Health Apps Declaration Form** in Google Play Console (`Policy → App content → Health apps`).
   - Declare **only** read access for `Steps` and `Distance`, provide your GitHub Pages Privacy Policy URL, and record a short screen video demonstrating the permission prompt + in-app Sync Inspector (Google often requests this during Health Connect verification; review typically takes 3–7 business days).

### C. Strava API (Optional / Milestone 5)
1. Register an application at `https://www.strava.com/settings/api` to obtain `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`.
2. Set the **Authorization Callback Domain** to your public Unraid API hostname (e.g., `api.yourdomain.com`).
3. **Important Quota & Cap Gotcha:** New Strava API apps are capped at **1 connected athlete** by default and rate-limited to **200 requests / 15 min (2,000 / day)**. To allow 50–500 friends/coworkers to connect Strava, submit Strava's Developer Program athlete-limit increase request (takes ~1–2 weeks) and display the official "Connect with Strava" / "Powered by Strava" brand assets per Strava's API Agreement.

### D. Unraid, Reverse Proxy & GitHub Pages
1. Create `/mnt/user/appdata/stride-challenge/data` on Unraid (with Docker Compose Manager plugin or SSH).
2. Point a SWAG Nginx proxy config or Cloudflare Tunnel public hostname (`https://api.yourdomain.com`) to `http://<unraid-ip>:3001`.
3. In GitHub repo **Settings → Pages**, set Source to **GitHub Actions** and configure repository variable `VITE_API_URL=https://api.yourdomain.com`.

---

## 10. Phased Execution Plan (5 PR-Sized Milestones)

We will build and verify one PR-sized milestone per thread after you approve this architecture:

### Milestone 1 (PR #1): Monorepo Foundation, Database Schema + RLS & Shared Scoring Engine
- Scaffold Turborepo + pnpm workspaces, root TypeScript/ESLint/Vitest configs, `docker-compose.yml` (Unraid single `/data` mount), `.env.example`, and initial `README.md`.
- Wire PostgreSQL 16 migration runner with `schema.sql` (strict 7-column `daily_activity`, RLS roles/policies, triggers, indexes).
- Build `packages/shared`: Zod validation schemas + all challenge scoring math (`Leaderboard`, `Target`, `Streak` rollover, `Group Goal`, `Team Averages`, grace period state machine) with full Vitest unit test coverage.

### Milestone 2 (PR #2): Unraid Backend API (`apps/api`) — Auth, Sync, Challenges, Retention & Hardening
- Build Fastify API with `trustProxy`, Helmet, strict CORS, and endpoint-specific rate limiting.
- Implement pseudonymous invite-code + username/password auth (Argon2id + rotating refresh tokens) and admin invite/reset routes.
- Implement RLS-enforced `POST /api/v1/activity/sync` (14-day backfill UPSERT, anti-spike validation, source precedence), Challenge CRUD + Teams + paginated leaderboard (25/pg) with pinned self-rank, One-Tap Export (JSON), and Cascade Account Deletion.
- Implement daily 180-day purge + `VACUUM FULL` cron job & challenge finalizer job, plus automated unit/integration tests for retention and validation rules.

### Milestone 3 (PR #3): Companion Web App (`apps/web`) & GitHub Pages CI/CD
- Scaffold Vite + React + TypeScript + Tailwind SPA (`HashRouter` + `404.html` fallback) connected to `VITE_API_URL`.
- Build Auth (invite code + username/password), Challenges dashboard & creator (all 4 modes + Teams + 24–48h grace period), Paginated Leaderboard with pinned self-rank and "Last synced X mins ago", Team Standings view, Admin Invite Manager, Settings (Export JSON, Permanent Delete, Dev Mock sync trigger), and static Privacy Policy page.
- Add `.github/workflows/deploy-web.yml` for automated GitHub Pages deployment + CI workflow.

### Milestone 4 (PR #4): Mobile App (`apps/mobile`) — Expo Dev Client, Mock Provider, Sync Inspector & Native Health Modules
- Scaffold Expo SDK 58 app (`expo-dev-client`, `eas.json`, `expo-router`, `expo-secure-store`) with config plugins for `@kingstinct/react-native-healthkit` and `react-native-health-connect@^5` + `expo-build-properties` (`minSdkVersion: 26`).
- Implement pluggable `HealthProvider` layer: `MockHealthProvider` (dev-mode toggle & test presets), `HealthKitProvider` (`HKWasUserEntered` native filter), and `HealthConnectProvider` (`RECORDING_METHOD_MANUAL_ENTRY` filter + dedup hybrid).
- Build Manual "Sync Now" + foreground auto-sync (14-day backfill), "Privacy & Sync Log" screen showing the last 5 raw outbound JSON payloads (stored on-device only), and mobile challenge/leaderboard/settings screens.

### Milestone 5 (PR #5): Optional Strava OAuth v3, End-to-End Hardening & Unraid Production Guide
- Implement optional Strava OAuth v3 connect/disconnect flow (web + mobile deep link), AES-256-GCM encrypted token storage, zero-logging in-memory extractor (`distance` + `start_date_local` only, foot-powered non-manual activities), and SQL double-count prevention tests.
- Complete production `README.md` with step-by-step Unraid Docker Compose setup, SWAG / Cloudflare Tunnel snippets, EAS Build & TestFlight/Play Console checklists, and backup/restore commands.
