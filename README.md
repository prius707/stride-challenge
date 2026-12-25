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

### Domain Topology (`prius.observer` on Cloudflare)
- **Companion Web App (GitHub Pages):** `https://sc.prius.observer` (`apps/web/public/CNAME`)
- **Unraid Backend API (Cloudflare Tunnel / SWAG):** `https://sc-api.prius.observer`
  - *Why `sc-api.prius.observer` instead of `api.sc.prius.observer`?* Cloudflare's free Universal SSL wildcard covers `*.prius.observer` (1 level deep) automatically at `$0/mo`, whereas two-level subdomains (`*.*.prius.observer`) require Advanced Certificate Manager.

### Prerequisites
- Unraid with the **Docker Compose Manager** plugin (or SSH access with `docker compose`).
- A reverse proxy (**Cloudflare Tunnel** or **SWAG**) routing `https://sc-api.prius.observer` to port `3001`.

### Step-by-Step Unraid Deployment

1. **Clone the repo and create the single persistent `/data` directory on Unraid:**
   ```bash
   mkdir -p /mnt/user/appdata/stride-challenge/data
   git clone https://github.com/prius707/stride-challenge.git /mnt/user/appdata/stride-challenge/repo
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
   - `CORS_ORIGINS=https://sc.prius.observer` (comma-separated, no trailing slashes)
   - `TRUST_PROXY=true` (required behind Cloudflare Tunnel / SWAG so rate limiting uses the real client IP)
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

### Reverse Proxy Setup (`sc-api.prius.observer`)

#### Option A: Cloudflare Tunnel (`cloudflared` — Recommended)
In **Zero Trust → Networks → Tunnels → Public Hostname**:
- **Subdomain:** `sc-api` | **Domain:** `prius.observer` (`https://sc-api.prius.observer`)
- **Service:** `http://<UNRAID_LAN_IP>:3001`

#### Option B: SWAG (LinuxServer Nginx)
Create `/mnt/user/appdata/swag/nginx/proxy-confs/sc-api.subdomain.conf`:
```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name sc-api.prius.observer;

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

### Backup & Restore (Single Volume)
Because PostgreSQL stores its data cluster inside `/mnt/user/appdata/stride-challenge/data/postgres`, you can take clean logical backups at any time:
```bash
# Logical backup (safe while live)
docker compose exec -T postgres pg_dump -U stride_owner -d stride -Fc > stride-backup-$(date +%F).dump

# Restore into a fresh stack
docker compose exec -T postgres pg_restore -U stride_owner -d stride --clean --if-exists < stride-backup-YYYY-MM-DD.dump
```

---

## 2. Companion Web App Deployment (`https://sc.prius.observer` on GitHub Pages)

The static Vite + React SPA (`apps/web`) includes [`apps/web/public/CNAME`](./apps/web/public/CNAME) (`sc.prius.observer`) and deploys automatically via [`.github/workflows/deploy-web.yml`](./.github/workflows/deploy-web.yml):

1. Push this repository to GitHub (`prius707/stride-challenge`).
2. In Cloudflare DNS for `prius.observer`, add:
   - **Type:** `CNAME` | **Name:** `sc` | **Target:** `prius707.github.io` | **Proxy status:** DNS only (grey cloud) while GitHub Pages issues its TLS cert (you can keep DNS-only or switch to Proxied + Full Strict SSL afterward).
3. In GitHub **Settings → Pages**:
   - Set **Source** to **GitHub Actions**.
   - Set **Custom domain** to `sc.prius.observer` and enable **Enforce HTTPS**.
4. (Optional override) In GitHub **Settings → Secrets and variables → Actions → Variables**, set `VITE_API_URL=https://sc-api.prius.observer` (the workflow already defaults to `https://sc-api.prius.observer`).
5. Ensure your `.env` on Unraid includes `https://sc.prius.observer` in `CORS_ORIGINS`.
   - Your public Privacy Policy URL for Apple & Google store reviews will be live at:
     `https://sc.prius.observer/#/privacy`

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

# Direct-install Android APK (points at https://sc-api.prius.observer via eas.json)
eas build --profile preview --platform android

# Production builds for TestFlight & Google Play Closed Testing
eas build --profile production --platform all
```

### Manual Platform Checklists
- **Apple Developer / iOS TestFlight:**
  1. Active **Apple Developer Program ($99/yr)** account (required to sign `com.apple.developer.healthkit`).
  2. Enable the **HealthKit** capability for your bundle ID (`com.stridechallenge.app` or your custom `IOS_BUNDLE_ID`).
  3. In App Store Connect, add your Privacy Policy URL (`https://sc.prius.observer/#/privacy`), declare App Privacy (*Health & Fitness — Not Linked to Identity / Not Used for Tracking*), and invite friends/coworkers via TestFlight (Internal: up to 100; External: up to 10,000, ~24–48h Beta App Review).
- **Google Play Console / Android Health Connect:**
  1. For small private groups, distribute the `.apk` from `eas build --profile preview --platform android` directly (Android 14+ has Health Connect built in; Android 8–13 installs Google's Health Connect app from the Play Store).
  2. For Google Play Closed Testing / Production ($25 one-time fee), complete **Policy → App content → Health apps**, declare strictly `READ_STEPS` and `READ_DISTANCE`, link `https://sc.prius.observer/#/privacy`, and attach a brief screen recording of the permission prompt + Privacy & Sync Log screen.

---

## 4. Cloud Health Integrations (Full Stridekick Parity + Strava)

All cloud integrations extract strictly daily `{ date, steps, distance_meters }` in memory, encrypt tokens/keys with AES-256-GCM under self-only RLS, and never double-count across multiple devices on the same day.

| Provider | Covers | Setup Needed |
| :--- | :--- | :--- |
| **Apple Health (HealthKit)** | iPhone, Apple Watch, iOS wearables | Built into `apps/mobile` (on-device read-only; no web API exists) |
| **Google Health Connect** | Android, Samsung Health / Galaxy Watch, Xiaomi / Mi Fitness, Pixel Watch, WHOOP | Built into `apps/mobile` (on-device read-only; no web API exists) |
| **Garmin Connect** | Forerunner, Fenix, Venu, Instinct, vívoactive, Lily | **Zero server setup!** Users generate a Personal API Key at `https://developer.garmin.com/gc-developer-program/personal/` and paste it in **Settings → Connected Devices** |
| **Google Health API v4** | Fitbit (Charge/Versa/Sense/Inspire/Luxe), Pixel Watch, Google Health Cloud | Create OAuth client in Google Cloud Console with callback `https://sc-api.prius.observer/api/v1/integrations/google_health/callback`; set `GOOGLE_HEALTH_CLIENT_ID` & `GOOGLE_HEALTH_CLIENT_SECRET` |
| **Withings** | ScanWatch, Steel HR, Pulse | Create app at `https://developer.withings.com/dashboard/` with callback `https://sc-api.prius.observer/api/v1/integrations/withings/callback`; set `WITHINGS_CLIENT_ID` & `WITHINGS_CLIENT_SECRET` |
| **Oura Ring** | Oura Ring Gen 3 & 4 | Create app at `https://cloud.ouraring.com/oauth/applications` with callback `https://sc-api.prius.observer/api/v1/integrations/oura/callback`; set `OURA_CLIENT_ID` & `OURA_CLIENT_SECRET` |
| **Polar AccessLink** | Polar Vantage, Pacer, Ignite, Grit X | Create client at `https://admin.polaraccesslink.com` with callback `https://sc-api.prius.observer/api/v1/integrations/polar/callback`; set `POLAR_CLIENT_ID` & `POLAR_CLIENT_SECRET` |
| **Strava** | Walks, runs, trail runs, hikes (distance only) | Create app at `https://www.strava.com/settings/api` (Callback Domain: `sc-api.prius.observer`); set `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_REDIRECT_URI` (note: request Strava's athlete-limit increase past the 1-athlete default) |

Set `API_PUBLIC_URL=https://sc-api.prius.observer` and `WEB_POST_CONNECT_URL=https://sc.prius.observer/#/settings` in your Unraid `.env` along with any OAuth keys you enable, then restart the `api` container.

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
