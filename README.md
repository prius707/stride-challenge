# Stride Challenge

Private, self-hosted, Stridekick-style step & distance challenge platform for friends and coworkers (50–500 users), built with strict privacy-first data minimization and zero-PII accounts.

- Full technical design: [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- Canonical PostgreSQL 16 schema & RLS policies: [`schema.sql`](./schema.sql)

---

## Non-Negotiable Privacy & Fairness Guarantees

1. **Strict OS Health Permissions (Read-Only):**
   - **iOS (`@kingstinct/react-native-healthkit`):** Read-only `StepCount` and `DistanceWalkingRunning` (`NSHealthUpdateUsageDescription: false`). Never requests heart rate, sleep, weight, location, or workout routes.
   - **Android (`react-native-health-connect`):** Read-only `Steps` and `Distance` (`minSdkVersion: 26`).
2. **On-Device Aggregation & Anti-Cheat:**
   - Queries the last 14 local calendar days on-device, excludes manually entered records (`HKMetadataKeyWasUserEntered` / `RECORDING_METHOD_MANUAL_ENTRY`), and transmits **only** `{ date, steps, distance_meters }`.
   - In-app **Privacy & Sync Log** inspector retains the last 5 exact outbound JSON payloads locally on-device so any user can audit what left their phone.
3. **Strict 7-Column `daily_activity` Table + Database RLS:**
   - Contains strictly `id`, `user_id`, `activity_date`, `steps`, `distance_meters`, `source`, and `synced_at`.
   - Enforced with PostgreSQL `ENABLE` + `FORCE ROW LEVEL SECURITY` via least-privilege `NOBYPASSRLS` role `stride_app` (users can only write their own rows and only read co-members' totals inside shared challenge date windows).
   - Server-side validation rejects negative values, future dates (`> +1 day` timezone buffer), and impossible single-day spikes (`> 100,000` steps or `> 150,000` meters).
4. **Pseudonymous Zero-PII Accounts:**
   - Private invite-code + username/password (Argon2id + rotating refresh tokens with reuse revocation). Zero email addresses or real names; admin issues one-time out-of-band password reset codes.
5. **Optional Strava OAuth v3 (Zero-Logging In-Memory Extraction):**
   - Extracts only `distance` and `start_date_local` for non-manual Walk/Run/TrailRun/Hike/VirtualRun activities in memory and discards GPS polylines, heart rate, and titles immediately.
   - Tokens encrypted at rest with AES-256-GCM; SQL unique constraint prevents double-counting with Apple Health or Health Connect.
6. **Automated 180-Day Physical Disk Purge & One-Tap User Controls:**
   - Daily UTC cron (`03:15 UTC`) permanently deletes `daily_activity` and expired `challenge_final_standings` older than 180 days and runs `VACUUM (FULL, ANALYZE)` to physically rewrite and purge deleted rows from disk.
   - Users can export all stored data as JSON or permanently cascade-delete their account & data in one tap (no soft deletes).

---

## Monorepo Architecture

```text
stride-challenge/
├── .github/workflows/
│   ├── ci.yml                  # Typecheck, lint, Vitest unit suite & workspace build
│   └── deploy-web.yml          # Static Vite SPA build & deploy to GitHub Pages
├── apps/
│   ├── api/                    # Fastify 5 + PostgreSQL 16 API, RLS store, Strava, retention cron
│   ├── web/                    # Vite + React + Tailwind SPA (GitHub Pages, HashRouter + 404.html)
│   └── mobile/                 # Expo SDK 58 (expo-dev-client, EAS Build, HealthKit/Health Connect)
├── packages/
│   ├── shared/                 # Zod schemas, date/grace-period state machine, 5 scoring engines
│   └── tsconfig/               # Shared strict TypeScript configs
├── docker-compose.yml          # Unraid single-volume (/data) production stack (postgres + api)
├── docker-compose.dev.yml      # Local Postgres development override
├── .env.example                # Documented configuration template
├── ARCHITECTURE.md             # Complete architecture specification
└── schema.sql                  # Canonical PostgreSQL 16 DDL + RLS policies
```

---

## 1. Self-Hosting on Unraid (Docker Compose)

### Prerequisites
- Unraid with the **Docker Compose Manager** plugin (or SSH access with `docker compose`).
- A reverse proxy (**SWAG** or **Cloudflare Tunnel**) handling HTTPS for your API domain (e.g., `https://api.yourdomain.com`).

### Step-by-Step Unraid Deployment

1. **Clone the repo and create the single persistent `/data` directory on Unraid:**
   ```bash
   mkdir -p /mnt/user/appdata/stride-challenge/data
   git clone https://github.com/<your-username>/stride-challenge.git /mnt/user/appdata/stride-challenge/repo
   cd /mnt/user/appdata/stride-challenge/repo
   ```

2. **Create `.env` from `.env.example` and generate strong secrets:**
   ```bash
   cp .env.example .env
   # Generate 4 separate 32-byte hex values:
   openssl rand -hex 32   # -> POSTGRES_OWNER_PASSWORD
   openssl rand -hex 32   # -> POSTGRES_APP_PASSWORD
   openssl rand -hex 32   # -> JWT_SECRET
   openssl rand -hex 32   # -> TOKEN_ENCRYPTION_KEY
   ```
   Edit `.env` and configure:
   - `UNRAID_DATA_DIR=/mnt/user/appdata/stride-challenge/data`
   - `CORS_ORIGINS=https://<your-github-username>.github.io` (comma-separated, no trailing slashes)
   - `TRUST_PROXY=true` (required behind SWAG / Cloudflare Tunnel so rate limiting uses the real client IP)
   - `ALLOW_MOCK_SOURCE=false` (keep `false` in production)
   - First boot only: set `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD`, and `BOOTSTRAP_ADMIN_DISPLAY_NAME` so the server creates your initial admin account on first startup (you can clear `BOOTSTRAP_ADMIN_PASSWORD` afterward).

3. **Build and launch the stack:**
   ```bash
   docker compose up -d --build
   ```
   On startup, the `api` container automatically waits for `postgres` healthcheck, applies `0001_initial.sql`, syncs the least-privilege `stride_app` role password, seeds your admin account (if zero admins exist), and starts the 180-day `VACUUM FULL` cron (`03:15 UTC`) and 15-minute grace-period finalizer.

4. **Verify health locally on Unraid:**
   ```bash
   curl http://127.0.0.1:3001/api/v1/health
   # {"status":"ok","db":"ok","mockSourceEnabled":false,"stravaEnabled":false,...}
   ```

### Reverse Proxy Setup

#### Option A: SWAG (LinuxServer Nginx)
Create `/mnt/user/appdata/swag/nginx/proxy-confs/stride-api.subdomain.conf`:
```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name api.yourdomain.com;

    include /config/nginx/ssl.conf;
    client_max_body_size 128k;

    location / {
        include /config/nginx/proxy.conf;
        set $upstream_app <UNRAID_LAN_IP>;
        set $upstream_port 3001;
        set $upstream_proto http;
        proxy_pass $upstream_proto://$upstream_app:$upstream_port;
    }
}
```
Reload SWAG (`docker restart swag`).

#### Option B: Cloudflare Tunnel (`cloudflared`)
In **Zero Trust → Networks → Tunnels → Public Hostname**:
- **Hostname:** `api.yourdomain.com`
- **Service:** `http://<UNRAID_LAN_IP>:3001`

### Backup & Restore (Single Volume)
Because PostgreSQL stores its data cluster inside `/mnt/user/appdata/stride-challenge/data/postgres`, you can take clean logical backups at any time:
```bash
# Logical backup (safe while live)
docker compose exec -T postgres pg_dump -U stride_owner -d stride -Fc > stride-backup-$(date +%F).dump

# Restore into a fresh stack
docker compose exec -T postgres pg_restore -U stride_owner -d stride --clean --if-exists < stride-backup-YYYY-MM-DD.dump
```

---

## 2. Companion Web App Deployment (GitHub Pages)

The static Vite + React SPA (`apps/web`) deploys automatically via [`.github/workflows/deploy-web.yml`](./.github/workflows/deploy-web.yml):

1. Push this repository to GitHub.
2. In GitHub **Settings → Secrets and variables → Actions → Variables**, create:
   - `VITE_API_URL` = `https://api.yourdomain.com` (your HTTPS Unraid API URL, no trailing slash)
3. In GitHub **Settings → Pages**, set **Source** to **GitHub Actions**.
4. Ensure your `.env` on Unraid includes `https://<your-github-username>.github.io` in `CORS_ORIGINS`.
5. Push to `main` (or trigger the workflow manually under **Actions → Deploy Web App to GitHub Pages**).
   - Your public Privacy Policy URL for Apple & Google store reviews will be live at:
     `https://<your-github-username>.github.io/<repo-name>/#/privacy`

---

## 3. Mobile App Builds (`apps/mobile` — Expo Dev Client / EAS Build)

Native health modules (`@kingstinct/react-native-healthkit` & `react-native-health-connect`) require custom native binaries via **`expo-dev-client` / EAS Build** (they cannot run in Expo Go).

### Local Simulator Testing (Mock Health Provider)
```bash
cd apps/mobile
cp .env.example .env
# Set EXPO_PUBLIC_API_URL=http://<YOUR_LAN_IP>:3001 and EXPO_PUBLIC_ENABLE_MOCK_HEALTH=true
# (Also set ALLOW_MOCK_SOURCE=true on your local dev API)
pnpm start
```

### Building Native Binaries with EAS Build
```bash
npm install -g eas-cli
eas login
cd apps/mobile

# Custom development client (for debugging on physical devices)
eas build --profile development --platform all

# Direct-install Android APK (works with Health Connect immediately, no Play Store review needed)
eas build --profile preview --platform android

# Production builds for TestFlight & Google Play Closed Testing
EXPO_PUBLIC_API_URL=https://api.yourdomain.com eas build --profile production --platform all
```

### Manual Platform Checklists
- **Apple Developer / iOS TestFlight:**
  1. Active **Apple Developer Program ($99/yr)** account (required to sign `com.apple.developer.healthkit`).
  2. Enable the **HealthKit** capability for your bundle ID (`com.stridechallenge.app` or your custom `IOS_BUNDLE_ID`).
  3. In App Store Connect, add your GitHub Pages Privacy Policy URL (`.../#/privacy`), declare App Privacy (*Health & Fitness — Not Linked to Identity / Not Used for Tracking*), and invite friends/coworkers via TestFlight (Internal: up to 100; External: up to 10,000, ~24–48h Beta App Review).
- **Google Play Console / Android Health Connect:**
  1. For small private groups, distribute the `.apk` from `eas build --profile preview --platform android` directly (Android 14+ has Health Connect built in; Android 8–13 installs Google's Health Connect app from the Play Store).
  2. For Google Play Closed Testing / Production ($25 one-time fee), complete **Policy → App content → Health apps**, declare strictly `READ_STEPS` and `READ_DISTANCE`, link your GitHub Pages Privacy Policy URL, and attach a brief screen recording of the permission prompt + Privacy & Sync Log screen.

---

## 4. Optional Strava OAuth v3 Setup

Strava is completely optional and disabled until configured in `.env`:

1. Create an API application at `https://www.strava.com/settings/api`.
2. Set **Authorization Callback Domain** to your Unraid API hostname (e.g., `api.yourdomain.com`).
3. Add to your Unraid `.env` and restart the API container:
   ```env
   STRAVA_CLIENT_ID=<your-client-id>
   STRAVA_CLIENT_SECRET=<your-client-secret>
   STRAVA_REDIRECT_URI=https://api.yourdomain.com/api/v1/strava/callback
   STRAVA_POST_CONNECT_URL=https://<your-github-username>.github.io/<repo-name>/#/settings
   ```
4. **Athlete Cap Note:** New Strava API apps default to **1 connected athlete** (200 req/15 min, 2,000/day). Submit Strava's Developer Program athlete-limit increase request (~1–2 weeks) before inviting 50–500 people to connect Strava. Both the web and mobile Settings pages include the required `"Powered by Strava"` attribution.

---

## 5. Local Development & Testing

```bash
# Install all workspace dependencies
pnpm install

# Start local PostgreSQL 16 (binds 127.0.0.1:5432, stores data in ./.local-data)
cp .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres

# Apply SQL migrations & sync stride_app password
pnpm db:migrate
pnpm db:migrate:status

# Run full verification suite across all 5 workspaces
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

---

## Milestone Status

- [x] **Milestone 1 (PR #1):** Monorepo foundation, Unraid Docker Compose, PostgreSQL 16 schema + RLS migration runner, `packages/shared` schemas & 5 scoring domains with Vitest suite.
- [x] **Milestone 2 (PR #2):** Unraid Fastify API (`apps/api`) — auth, 14-day sync, challenges/teams/paginated leaderboards, export/delete, 180-day `VACUUM FULL` cron.
- [x] **Milestone 3 (PR #3):** Companion Web SPA (`apps/web`) + GitHub Pages Actions workflow.
- [x] **Milestone 4 (PR #4):** Mobile app (`apps/mobile`) — Expo Dev Client, Mock provider, Privacy & Sync Log, HealthKit & Health Connect.
- [x] **Milestone 5 (PR #5):** Optional Strava OAuth v3 (AES-256-GCM encrypted tokens, zero-logging in-memory extractor, double-count prevention) & complete Unraid / SWAG / Cloudflare Tunnel / EAS Build production runbook.
